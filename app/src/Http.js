// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// UrlFetchApp wrapper: retries with backoff for rate limits and outages,
// and the error classifiers (auth, rate, expired sync token, too large,
// contact limit).

function rsReadResponse_(response) {
  var text = response.getContentText() || "";
  var body = null;
  if (text && (text.charAt(0) === "{" || text.charAt(0) === "[")) {
    try {
      body = JSON.parse(text);
    } catch (err) {
      body = null;
    }
  }
  return {
    status: response.getResponseCode(),
    body: body,
    text: text,
    headers: response.getHeaders() || {},
  };
}

function rsSleepBackoff_(attempt, headers) {
  var retryAfter = Number(headers["Retry-After"] || headers["retry-after"] || 0);
  var wait = retryAfter ? retryAfter * 1000 : Math.min(8000, 400 * Math.pow(2, attempt));
  Utilities.sleep(wait);
}

// Error classification. Only a real sign-in problem may mark an account for
// reconnect. Rate limits, Google outages and conflicts are retried; anything
// else is a plain failure for that request.
var RS_RATE_REASONS = {
  rateLimitExceeded: 1,
  userRateLimitExceeded: 1,
  quotaExceeded: 1,
  RATE_LIMIT_EXCEEDED: 1,
  RESOURCE_EXHAUSTED: 1,
};
var RS_SCOPE_REASONS = {
  insufficientPermissions: 1,
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: 1,
  authError: 1,
};

function rsErrorReasons_(body) {
  var out = [];
  var error = body && body.error;
  if (!error || typeof error !== "object") return out;
  if (error.status) out.push(String(error.status));
  (error.errors || []).forEach(function (item) { if (item && item.reason) out.push(String(item.reason)); });
  (error.details || []).forEach(function (item) { if (item && item.reason) out.push(String(item.reason)); });
  return out;
}

function rsHasReason_(response, table) {
  return rsErrorReasons_(response && response.body).some(function (reason) { return !!table[reason]; });
}

// 0.3.13e: Google returns "contact too large" as 429 RESOURCE_EXHAUSTED with
// a QuotaFailure (DATA_TOO_LARGE). Sending it again can never work.
function rsDataTooLarge_(response) {
  if (!response || response.status !== 429) return false;
  var reasons = rsErrorReasons_(response.body);
  if (reasons.indexOf("DATA_TOO_LARGE") >= 0) return true;
  var error = response.body && response.body.error;
  var text = String((error && error.message) || response.text || "");
  (error && error.details || []).forEach(function (detail) {
    (detail && detail.violations || []).forEach(function (violation) {
      text += " " + String((violation && (violation.description || violation.subject)) || "");
    });
  });
  return /DATA_TOO_LARGE|too large to write/i.test(text);
}

// 0.3.13h: an account at Google's contact limit (25,000, Google Contacts trash
// included) gets 429 RESOURCE_EXHAUSTED with a QuotaFailure "FBS quota limit
// exceeded." (subject QUOTA_EXCEEDED). Sending it again cannot work until the
// account has room. A real rate limit carries ErrorInfo RATE_LIMIT_EXCEEDED
// ("Quota exceeded for quota metric ...") and stays retryable; anything that
// does not clearly match stays retryable too.
function rsContactLimit_(response) {
  if (!response || response.status !== 429) return false;
  if (rsErrorReasons_(response.body).indexOf("RATE_LIMIT_EXCEEDED") >= 0) return false;
  var error = response.body && response.body.error;
  var text = "";
  (error && error.details || []).forEach(function (detail) {
    (detail && detail.violations || []).forEach(function (violation) {
      text += " " + String((violation && violation.description) || "");
    });
  });
  if (!text) text = String((error && error.message) || response.text || "");
  if (/quota metric/i.test(text)) return false;
  return /FBS quota limit exceeded/i.test(text);
}

function rsRetryable_(response) {
  if (!response) return true;
  if (rsDataTooLarge_(response)) return false;
  if (rsContactLimit_(response)) return false;
  var status = response.status;
  if (status === 0 || status === 429 || status === 409 || status >= 500) return true;
  return status === 403 && rsHasReason_(response, RS_RATE_REASONS);
}

function rsSyncTokenExpired_(response) {
  if (!response) return false;
  if (response.status === 410) return true;
  var error = response.body && response.body.error;
  var message = error && error.message ? String(error.message) : String(response.text || "");
  var reasons = rsErrorReasons_(response.body);
  if (reasons.indexOf("EXPIRED_SYNC_TOKEN") >= 0) return true;
  if (error && String(error.status || "") === "EXPIRED_SYNC_TOKEN") return true;
  return /EXPIRED_SYNC_TOKEN|sync token is expired|sync token is no longer valid/i.test(message);
}

function rsAuthFailure_(response) {
  if (!response) return false;
  if (response.status === 401) return true;
  return response.status === 403 && rsHasReason_(response, RS_SCOPE_REASONS);
}

function rsAuthError_(message) {
  var err = new Error(message);
  err.rsAuth = true;
  return err;
}

function rsFetch_(url, options) {
  var opts = options || {};
  var last = { status: 0, body: null, text: "", headers: {} };
  for (var attempt = 0; attempt < 5; attempt++) {
    var params = {
      method: opts.method || "get",
      muteHttpExceptions: true,
      headers: {},
    };
    if (opts.token) params.headers.Authorization = "Bearer " + opts.token;
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (key) {
        params.headers[key] = opts.headers[key];
      });
    }
    if (opts.payload != null) {
      params.payload = opts.payload;
      if (opts.contentType) params.contentType = opts.contentType;
    }
    try {
      rsNoteFetch_();
      last = rsReadResponse_(UrlFetchApp.fetch(url, params));
    } catch (err) {
      // Network errors and timeouts: retry like a 503.
      last = { status: 0, body: null, text: "", headers: {} };
    }
    if (!rsRetryable_(last)) return last;
    // 0.3.9: a create that may have been applied (timeout, 5xx, conflict) is
    // not sent again here; the next run checks for it (rsRecoverCreates_).
    if (opts.onlyRateRetry && !(last.status === 429 || (last.status === 403 && rsHasReason_(last, RS_RATE_REASONS)))) return last;
    rsLog_("retry", { status: last.status, attempt: attempt, reason: rsErrorReasons_(last.body).join(",") });
    rsSleepBackoff_(attempt, last.headers);
  }
  return last;
}

function rsFormPost_(url, fields) {
  rsNoteFetch_();
  var response = UrlFetchApp.fetch(url, {
    method: "post",
    payload: fields,
    muteHttpExceptions: true,
  });
  return rsReadResponse_(response);
}

// Parses a multipart/mixed batch reply (Drive batch delete). Moved here from
// Calendar.js in 0.3.22.
function rsParseBatchResponse_(response, count) {
  var out = [];
  var text = String(response.text || "");
  var ctype = "";
  Object.keys(response.headers || {}).forEach(function (h) { if (h.toLowerCase() === "content-type") ctype = String(response.headers[h]); });
  var match = ctype.match(/boundary=("?)([^";]+)\1/i);
  var boundary = match ? match[2] : (text.match(/^--([^\r\n]+)/) || [])[1];
  if (!boundary) return out;
  text.split("--" + boundary).forEach(function (part) {
    if (!part || /^--/.test(part) || !/HTTP\/1\.1 /.test(part)) return;
    var idMatch = part.match(/Content-ID:\s*<response-item(\d+)>/i);
    var statusMatch = part.match(/HTTP\/1\.1 (\d{3})/);
    var afterStatus = part.slice(part.indexOf(statusMatch[0]));
    var split = afterStatus.search(/\r?\n\r?\n/);
    var headText = split >= 0 ? afterStatus.slice(0, split) : afterStatus;
    var bodyText = split >= 0 ? afterStatus.slice(split).replace(/^\s+/, "").replace(/\s+$/, "") : "";
    var headers = {};
    headText.split(/\r?\n/).slice(1).forEach(function (line) {
      var c = line.indexOf(":");
      if (c > 0) headers[line.slice(0, c).trim()] = line.slice(c + 1).trim();
    });
    var body = null;
    if (bodyText && (bodyText.charAt(0) === "{" || bodyText.charAt(0) === "[")) {
      try { body = JSON.parse(bodyText); } catch (err) { body = null; }
    }
    var idx = idMatch ? Number(idMatch[1]) : out.length;
    out[idx] = { status: Number(statusMatch[1]), body: body, text: bodyText, headers: headers };
  });
  for (var i = 0; i < count; i++) if (!out[i]) out[i] = { status: 0, body: null, text: "", headers: {} };
  return out;
}
