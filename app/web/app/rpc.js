// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Browser-only calls from this page straight to the Apps Script Execution API.

var RS_EXECUTION_SCOPES = [
  "https://www.googleapis.com/auth/contacts",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/script.scriptapp",
  "https://www.googleapis.com/auth/script.external_request",
];

function rsScriptRunRequest_(name, args) {
  var parameters = [];
  var list = args || [];
  for (var i = 0; i < list.length; i++) parameters.push(list[i]);
  return { function: name, parameters: parameters, devMode: false };
}

function rsParseScriptRun_(status, body) {
  var error = body && body.error;
  var message = (error && error.message) || "";
  if (status === 0 || status === 429 || status >= 500) {
    return { ok: false, outage: true, message: "Google did not answer. RebelSync will try again." };
  }
  if (status === 401) {
    return { ok: false, auth: true, message: "Choose the Google account that owns this sync again." };
  }
  if (status === 403) {
    var apiDisabled = /not enabled the Apps Script API/i.test(message);
    var cloudOff = /accessNotConfigured|has not been used|it is disabled/i.test(message);
    var mismatch = /caller does not have permission/i.test(message);
    var text = "Google refused to run RebelSync for this account.";
    if (apiDisabled) text = "Turn on the Apps Script API for this Google account at script.google.com/home/usersettings, then choose the account again.";
    else if (cloudOff) text = "The Apps Script API is not enabled for this Cloud project yet.";
    else if (mismatch) text = "This sign-in is not allowed to run the script. The script and the sign-in must use the same Google Cloud project.";
    return { ok: false, permission: true, apiDisabled: apiDisabled, message: text };
  }
  if (body && body.done && body.error) {
    var details = (body.error.details && body.error.details[0]) || {};
    var scriptMessage = details.errorMessage || body.error.message || "The request failed.";
    return {
      ok: false,
      scriptError: true,
      timeout: body.error.code === 10,
      message: body.error.code === 10 ? "This step is still running. Keep this page open." : scriptMessage,
    };
  }
  if (body && body.response && Object.prototype.hasOwnProperty.call(body.response, "result")) {
    return { ok: true, result: body.response.result };
  }
  if (status && status !== 200) return { ok: false, message: message || "The request failed." };
  return { ok: false, message: "Google did not return a result." };
}

function rsScriptRun_(deploymentId, accessToken, name, args) {
  return fetch("https://script.googleapis.com/v1/scripts/" + encodeURIComponent(deploymentId) + ":run", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(rsScriptRunRequest_(name, args)),
  }).then(function (response) {
    return response.text().then(function (text) {
      var body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch (err) {
        body = null;
      }
      return rsParseScriptRun_(response.status, body);
    });
  }).catch(function () {
    return { ok: false, outage: true, message: "Google did not answer. RebelSync will try again." };
  });
}

if (typeof module === "object" && module.exports) {
  module.exports = {
    scopes: RS_EXECUTION_SCOPES,
    request: rsScriptRunRequest_,
    parse: rsParseScriptRun_,
    run: rsScriptRun_,
  };
}
