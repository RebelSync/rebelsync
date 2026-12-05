// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Normalizing emails, phones and names for matching (pure functions).

var RS_CALLING_CODES = {
  US: "1",
  CA: "1",
  GB: "44",
  AU: "61",
  NZ: "64",
  IE: "353",
  DE: "49",
  FR: "33",
  ES: "34",
  IT: "39",
  NL: "31",
  SE: "46",
  NO: "47",
  DK: "45",
  FI: "358",
  CH: "41",
  AT: "43",
  BE: "32",
  PT: "351",
  BR: "55",
  MX: "52",
  IN: "91",
  JP: "81",
  KR: "82",
  SG: "65",
  PH: "63",
  ZA: "27",
};

var RS_ADDRESS_WORDS = {
  st: "street",
  str: "street",
  ave: "avenue",
  av: "avenue",
  rd: "road",
  blvd: "boulevard",
  dr: "drive",
  ln: "lane",
  ct: "court",
  pl: "place",
  hwy: "highway",
  pkwy: "parkway",
  n: "north",
  s: "south",
  e: "east",
  w: "west",
  ne: "northeast",
  nw: "northwest",
  se: "southeast",
  sw: "southwest",
  apt: "apartment",
  ste: "suite",
};

var RS_NAME_SUFFIX = { jr: 1, sr: 1, ii: 1, iii: 1, iv: 1, v: 1 };

function rsFold_(value) {
  var text = String(value == null ? "" : value).replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
  if (text.normalize) text = text.normalize("NFKC");
  return text;
}

function rsClone_(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function rsCallingCode_(region) {
  return RS_CALLING_CODES[String(region || "US").toUpperCase()] || "1";
}

function rsRegionCodes_() {
  return Object.keys(RS_CALLING_CODES);
}

function rsNormalizeEmail(raw) {
  var value = rsFold_(raw);
  if (!value || value.indexOf("@") < 1) return null;
  var lower = value.toLowerCase();
  var at = lower.lastIndexOf("@");
  var local = lower.slice(0, at);
  var domain = lower.slice(at + 1);
  if (!domain || domain.indexOf(".") < 1) return null;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.split("+")[0].replace(/\./g, "");
  if (!local) return null;
  return { key: local + "@" + domain, value: value };
}

function rsNormalizePhone(raw, region) {
  var value = rsFold_(raw);
  if (!value) return null;
  var hasPlus = value.charAt(0) === "+";
  var digits = value.replace(/\D/g, "");
  if (value.indexOf("00") === 0) {
    digits = digits.replace(/^00/, "");
    hasPlus = true;
  }
  if (!digits) return null;
  if (digits.length < 7) return { key: "raw:" + digits, value: value, weak: true };
  var key = digits;
  if (!hasPlus) {
    var cc = rsCallingCode_(region);
    if (digits.charAt(0) === "0") digits = digits.substring(1);
    if (digits.indexOf(cc) === 0 && digits.length >= cc.length + 7) key = digits;
    else key = cc + digits;
  }
  return { key: key, value: value, weak: false };
}

function rsAddressKey(address) {
  if (!address) return "";
  var parts = [
    address.streetAddress,
    address.extendedAddress,
    address.poBox,
    address.city,
    address.region,
    address.postalCode,
    address.country,
    address.formattedValue,
  ];
  var text = rsFold_(parts.filter(Boolean).join(" ")).toLowerCase();
  text = text.replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text
    .split(" ")
    .map(function (token) {
      return RS_ADDRESS_WORDS[token] || token;
    })
    .join(" ");
}

function rsNameSig(name) {
  if (!name) return "";
  return [name.honorificPrefix, name.givenName, name.middleName, name.familyName, name.honorificSuffix]
    .map(function (part) {
      return rsFold_(part).toLowerCase().replace(/\./g, "");
    })
    .join("|")
    .replace(/\|+$/g, "");
}

function rsNameKey(name) {
  if (!name) return "";
  var given = rsFold_(name.givenName).toLowerCase().replace(/[^a-z\s'-]/g, "").trim();
  var family = rsFold_(name.familyName).toLowerCase().replace(/[^a-z\s'-]/g, "").trim();
  if ((!given || !family) && name.displayName) {
    var tokens = rsFold_(name.displayName)
      .toLowerCase()
      .replace(/[.,]/g, " ")
      .split(/\s+/)
      .filter(function (token) {
        return token && !RS_NAME_SUFFIX[token];
      });
    if (!given && tokens.length) given = tokens[0];
    if (!family && tokens.length > 1) family = tokens[tokens.length - 1];
  }
  family = family.replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").replace(/\s+/g, " ").trim();
  given = given.replace(/\s+/g, " ").trim();
  if (!given || !family) return "";
  return family + "|" + given;
}

function rsUrlKey(raw) {
  var value = rsFold_(raw).toLowerCase();
  if (!value) return "";
  value = value.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return value;
}

function rsHash_(text) {
  var hash = 5381;
  var input = String(text || "");
  for (var i = 0; i < input.length; i++) hash = ((hash * 33) ^ input.charCodeAt(i)) >>> 0;
  return hash.toString(16);
}

function rsSheetCell_(value) {
  var text = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(text)) return "'" + text;
  return text;
}

function rsRedactEmail_(email) {
  var parts = String(email || "").split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return "hidden";
  return parts[0].charAt(0) + "***@" + parts[1];
}

function rsLabelSig_(type, formattedType) {
  return rsFold_(type).toLowerCase() + "|" + rsFold_(formattedType).toLowerCase();
}
