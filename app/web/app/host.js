// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Signs the owner in with Google (OAuth 2.0 token redirect, no pop-up) and
// calls scripts.run. This page never loads script.google.com.
//
// 2026-11-11 (web only): Google's pop-up sign-in lost the token on a first
// consent in multi-account Chrome (Cross-Origin-Opener-Policy cut the window
// off). The main sign-in is now a full-page redirect:
//   1. "Choose Google account" goes to Google with a random state saved in
//      sessionStorage (the only thing stored; the token stays in memory).
//   2. Google sends the browser back to https://rebelsync.com/app/#access_token=…
//   3. This page checks the state, any error and the granted permissions,
//      removes the reply from the address bar, and opens the app.
// When the token expires (about an hour), the next call goes back to Google
// without a prompt for the same account (prompt=none, login_hint).
//
// 0.3.19 (returning users): after a main account opens, the browser keeps its
// Google account ID and email in localStorage (rs_main; never a token). The
// next visit shows "Welcome back" with "Continue as <email>", which goes to
// Google with prompt=none and login_hint. If Google needs the user (or a
// quiet renewal fails), the page lands on Welcome back again, never on the
// new-user card. Switch account and "Use a different account" clear it.

(function () {
  var accessToken = "";
  var ownerEmail = "";
  var booted = false;
  var leaving = false;
  var ownerGid = "";
  var PENDING_KEY = "rs_oauth_pending";
  var HINT_KEY = "rs_main";
  // Google documents login_hint as an email or a Google account ID (sub), but
  // an ID has been reported not to select the account. The email is sent
  // until a live check shows the ID works; the ID is always what is compared.
  var HINT_BY_SUB = false;
  var AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
  var RS_BOOT_RETRY_MS = [700, 1500, 3000, 6000];
  var RS_TICK_ALL = "Google did not get every permission. Choose the account again and tick every box on Google's screen (Select all), then Continue.";
  var SILENT_ERRORS = { interaction_required: 1, login_required: 1, consent_required: 1, account_selection_required: 1 };

  function config() {
    return window.RS_CONFIG || {};
  }

  function placeholder(value) {
    return !value || String(value).indexOf("PUT_") === 0;
  }

  function scopes() {
    return window.RS_EXECUTION_SCOPES || RS_EXECUTION_SCOPES;
  }

  function note(text) {
    try { console.info("[rebelsync] " + text); } catch (err) {}
  }

  function redirectUri() {
    return config().redirectUri || "https://rebelsync.com/app/";
  }

  function card(title) {
    var main = document.getElementById("main");
    if (!main) return null;
    main.textContent = "";
    var section = document.createElement("section");
    section.className = "card";
    var heading = document.createElement("h2");
    heading.textContent = title;
    section.appendChild(heading);
    main.appendChild(section);
    return section;
  }

  function line(section, text, className) {
    var p = document.createElement("p");
    if (className) p.className = className;
    p.textContent = text;
    section.appendChild(p);
  }

  var RS_WORK_ACCOUNT_FAQ = "https://rebelsync.com/faq#work-account";

  function workAccountLine(section) {
    var p = document.createElement("p");
    var lead = document.createElement("span");
    lead.textContent = "Work or school account? ";
    var a = document.createElement("a");
    a.href = RS_WORK_ACCOUNT_FAQ;
    a.textContent = "See what to do";
    a.target = "_blank";
    a.rel = "noopener";
    var tail = document.createElement("span");
    tail.textContent = ".";
    p.appendChild(lead);
    p.appendChild(a);
    p.appendChild(tail);
    section.appendChild(p);
  }

  function gate(message, opts) {
    var section = card("Choose the account that owns this sync");
    if (!section) return;
    line(section, "Pick the Google account that should own this sync. Your contacts stay in your Google accounts.", "muted");
    if (message) line(section, message);
    if (opts && opts.workAccountHelp) workAccountLine(section);
    var button = document.createElement("button");
    button.type = "button";
    button.className = "primary";
    button.textContent = "Choose Google account";
    button.addEventListener("click", function () { signIn({}); });
    section.appendChild(button);
  }

  function readHint() {
    try {
      var h = JSON.parse(window.localStorage.getItem(HINT_KEY) || "null");
      return h && h.sub && h.email ? { sub: String(h.sub), email: String(h.email) } : null;
    } catch (err) {
      return null;
    }
  }

  function saveHint(who) {
    if (!who || !who.sub || !who.email) return;
    try { window.localStorage.setItem(HINT_KEY, JSON.stringify({ sub: who.sub, email: who.email })); } catch (err) {}
  }

  function clearHint() {
    try { window.localStorage.removeItem(HINT_KEY); } catch (err) {}
  }

  function hintValue(who) {
    return who ? (HINT_BY_SUB ? who.sub : who.email) : "";
  }

  function button(section, label, className, onClick) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = label;
    b.addEventListener("click", onClick);
    section.appendChild(b);
    return b;
  }

  // A returning main account. After a failed quiet sign-in (message), Continue
  // lets Google show whatever it needs, for the same account.
  function welcome(who, message, opts) {
    var section = card("Welcome back");
    if (!section) return;
    if (message) line(section, message);
    if (opts && opts.workAccountHelp) workAccountLine(section);
    button(section, "Continue as " + who.email, "primary", function () {
      signIn(message ? { loginHint: hintValue(who), hint: who, interactive: true } : { silent: true, loginHint: hintValue(who), hint: who });
    });
    button(section, "Use a different account", "ghost", function () { clearHint(); signIn({}); });
  }

  // Where a sign-in that did not finish lands.
  function restart(message, opts) {
    var who = readHint();
    if (who) welcome(who, message, opts);
    else gate(message, opts);
  }

  function waiting(text) {
    var section = card("Signing in");
    if (section) line(section, text, "muted");
  }

  function nonce() {
    var bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += ("0" + bytes[i].toString(16)).slice(-2);
    return out;
  }

  // opts.silent: prompt=none for the same account (token refresh, Continue).
  // opts.interactive: no prompt; Google asks only what it needs.
  // opts.hint: the account to welcome back if Google needs the user.
  function signIn(opts) {
    var cfg = config();
    if (placeholder(cfg.clientId) || placeholder(cfg.apiDeploymentId)) {
      gate("This page is not configured yet.");
      return;
    }
    var state = nonce();
    try {
      window.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: state, silent: !!opts.silent, hint: opts.hint || null }));
    } catch (err) {
      gate("This browser blocked the storage RebelSync needs for sign-in. Allow site data for rebelsync.com, then try again.");
      return;
    }
    var params = [
      ["client_id", cfg.clientId],
      ["redirect_uri", redirectUri()],
      ["response_type", "token"],
      ["scope", scopes().join(" ")],
      ["include_granted_scopes", "true"],
      ["state", state],
    ];
    if (!opts.interactive) params.push(["prompt", opts.silent ? "none" : "select_account"]);
    if (opts.loginHint) params.push(["login_hint", opts.loginHint]);
    var query = params.map(function (pair) { return pair[0] + "=" + encodeURIComponent(pair[1]); }).join("&");
    leaving = true;
    waiting("Opening Google sign-in…");
    window.location.assign(AUTH_URL + "?" + query);
  }

  function parseHash(hash) {
    var out = {};
    String(hash || "").replace(/^#/, "").split("&").forEach(function (part) {
      if (!part) return;
      var eq = part.indexOf("=");
      var key = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, " "));
      var value = eq < 0 ? "" : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "));
      out[key] = value;
    });
    return out;
  }

  function missingScopes(granted) {
    var have = {};
    String(granted || "").split(/\s+/).forEach(function (s) { if (s) have[s] = 1; });
    if (have.email) have["https://www.googleapis.com/auth/userinfo.email"] = 1;
    return scopes().filter(function (s) { return !have[s]; });
  }

  function takePending() {
    var pending = null;
    try {
      pending = JSON.parse(window.sessionStorage.getItem(PENDING_KEY) || "null");
      window.sessionStorage.removeItem(PENDING_KEY);
    } catch (err) {
      pending = null;
    }
    return pending;
  }

  function stripHash() {
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch (err) {
      try { window.location.hash = ""; } catch (err2) {}
    }
  }

  // Returns true when the address carried a Google reply (handled here).
  function handleReply() {
    var hash = window.location.hash || "";
    if (!/(^#|&)(access_token|error|state)=/.test(hash)) return false;
    var reply = parseHash(hash);
    stripHash();
    var pending = takePending();
    if (!pending || !pending.state || reply.state !== pending.state) {
      restart("That sign-in reply did not come from this page. Choose the account again.");
      return true;
    }
    if (reply.error) {
      if (pending.silent && SILENT_ERRORS[reply.error]) {
        var who = pending.hint && pending.hint.email ? pending.hint : readHint();
        if (who) welcome(who, "Google needs you to sign in again.");
        else gate("Google needs you to sign in again.");
        return true;
      }
      restart(reply.error === "access_denied" ? "Google sign-in was cancelled." : "Google sign-in did not finish. Choose the account again.", reply.error === "access_denied" ? { workAccountHelp: true } : undefined);
      return true;
    }
    if (!reply.access_token) {
      restart("Google sign-in did not finish. Choose the account again.");
      return true;
    }
    if (missingScopes(reply.scope).length) {
      gate(RS_TICK_ALL);
      return true;
    }
    accessToken = reply.access_token;
    signedIn();
    return true;
  }

  function explain(parsed) {
    return (parsed && parsed.message) || "The request failed.";
  }

  window.RS_RPC = function (name, a, b) {
    var args = [];
    if (a !== undefined) args.push(a);
    if (b !== undefined) args.push(b);
    var started = Date.now();
    return rsScriptRun_(config().apiDeploymentId, accessToken, name, args).then(function (parsed) {
      if (name === "apiBootstrap") note(name + " " + (parsed.ok ? "ok" : "failed") + " in " + (Date.now() - started) + " ms");
      if (!parsed.ok) {
        // The token expired during a session: get a new one for the same account.
        if (parsed.auth && booted && !leaving) {
          var me = ownerGid ? { sub: ownerGid, email: ownerEmail } : null;
          signIn({ silent: true, loginHint: (me && hintValue(me)) || ownerEmail, hint: me });
        }
        var err = new Error(explain(parsed));
        err.rsAuth = !!parsed.auth;
        err.rsPermission = !!parsed.permission;
        err.rsOutage = !!parsed.outage;
        throw err;
      }
      return parsed.result;
    });
  };

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // Right after a first consent Google can refuse the brand-new token for a
  // few seconds; try the first call again before giving up.
  function bootWithRetry(step) {
    return window.RS_RPC("apiBootstrap").catch(function (err) {
      var again = err && (err.rsAuth || err.rsPermission || err.rsOutage) && step < RS_BOOT_RETRY_MS.length;
      if (!again) throw err;
      return wait(RS_BOOT_RETRY_MS[step]).then(function () { return bootWithRetry(step + 1); });
    });
  }

  function signedIn() {
    waiting("Opening RebelSync…");
    var started = Date.now();
    bootWithRetry(0).then(function (boot) {
      note("app open " + (Date.now() - started) + " ms after Google's reply");
      booted = true;
      ownerEmail = (boot && (boot.ownerEmail || boot.email)) || "";
      ownerGid = (boot && boot.ownerGid) || "";
      route(boot);
    }).catch(function (err) {
      restart((err && err.message) || "The request failed.");
    });
  }

  function openApp(boot) {
    var sw = document.getElementById("switch-account");
    if (sw) sw.hidden = false;
    applyBoot(boot);
  }

  // Which card follows a sign-in. A sync here (approved, or other accounts
  // added) is remembered. With no sync here: the remembered main account is
  // offered, or, with nothing remembered, the account is confirmed first.
  function route(boot) {
    var me = { sub: ownerGid, email: ownerEmail };
    var hint = readHint();
    var hasSync = !!(boot && (boot.approved || (boot.accounts || []).length > 1));
    if (!me.sub) return openApp(boot); // an older API build: no ID to compare
    if (hasSync) {
      saveHint(me);
      return openApp(boot);
    }
    if (hint && hint.sub === me.sub) return openApp(boot);
    if (hint) return offerMain(boot, hint, me);
    confirmAccount(boot, me);
  }

  function confirmAccount(boot, me) {
    var section = card("Is this the account that should run RebelSync?");
    if (!section) return;
    line(section, me.email);
    line(section, "It owns the sync. You add your other accounts next.", "muted");
    button(section, "Yes", "primary", function () { saveHint(me); openApp(boot); });
    button(section, "No, choose another", "ghost", function () { signIn({}); });
  }

  function offerMain(boot, hint, me) {
    var section = card("Your sync runs in " + hint.email);
    if (!section) return;
    line(section, me.email + " has no RebelSync sync.", "muted");
    button(section, "Switch to " + hint.email, "primary", function () {
      signIn({ silent: true, loginHint: hintValue(hint), hint: hint });
    });
    button(section, "Set up RebelSync in " + me.email, "ghost", function () { saveHint(me); openApp(boot); });
  }

  window.RS_BOOT = function () {
    if (handleReply()) return;
    var who = readHint();
    if (who) welcome(who, "");
    else gate("");
  };

  document.addEventListener("DOMContentLoaded", function () {
    var sw = document.getElementById("switch-account");
    if (!sw) return;
    sw.addEventListener("click", function () { clearHint(); signIn({}); });
  });
})();
