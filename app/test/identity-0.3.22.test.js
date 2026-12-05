// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.22: the Google ID behind a secondary's token is read (tokeninfo) on the
// first refresh of a stored token, after a rotation, and then at most once per
// 24 hours (rs_idv_<id>). A mismatch still drops the token, marks the account
// and saves nothing. Every place that deletes rs_refresh_<id> deletes
// rs_idv_<id>. The grant must include contacts. No calendar scope.
// Run: node test/identity-0.3.22.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");
const SCOPES = "https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/userinfo.email";
const ok = (name) => console.log("ok - " + name);

function person(i) { return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] }; }
function realAuth(env) {
  const { c, props } = env;
  vm.runInContext(fs.readFileSync(path.join(SRC, "Auth.js"), "utf8"), c, { filename: "Auth.js" });
  c.RS_ENTRY_DEPTH_ = 1;
  props.RS_CLIENT_ID = "id"; props.RS_CLIENT_SECRET = "secret";
  env.posts = 0; env.rotate = {}; env.scope = SCOPES; env.revoked = [];
  c.rsFormPost_ = (url, fields) => {
    if (/revoke/.test(url)) { env.revoked.push(fields.token); return { status: 200, body: {}, text: "", headers: {} }; }
    if (fields.grant_type === "refresh_token") {
      env.posts++;
      const acc = String(fields.refresh_token).replace(/^rt2?-/, "");
      const body = { access_token: "tok-" + acc, expires_in: 3600, scope: env.scope };
      if (env.rotate[acc]) body.refresh_token = env.rotate[acc];
      return { status: 200, body, text: "", headers: {} };
    }
    return { status: 200, body: env.codeReply, text: "", headers: {} };
  };
  c.rsAccounts = () => JSON.parse(props.rs_accounts);
  c.rsLoadAccounts_().filter((a) => a.role !== "primary").forEach((a) => { props["rs_refresh_" + a.accountId] = "rt-" + a.accountId; });
  return env;
}
function synced(n, opts) {
  const env = makeEnv(SRC, opts);
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env);
  env.c.rsStartApprove_({}); runUntilSettled(env);
  return env;
}
const tokeninfos = (env) => env.g.requests.filter((r) => /tokeninfo/.test(r.url)).length;
const fresh = (env) => { delete env.cache.rs_at_a_B; delete env.cache.rs_at_t_a_B; env.c.rsResetCallMemory_(); env.c.rsPropsFresh_(); };
const acct = (env, id) => JSON.parse(env.props.rs_accounts).find((a) => a.accountId === id);

// ---- 1. First refresh checks and records; later refreshes within 24h do not ----
{
  const env = realAuth(synced(2));
  env.g.requests = [];
  assert.equal(env.c.rsAccessTokenFor_("a_B", true), "tok-a_B");
  assert.equal(tokeninfos(env), 1, "first refresh of a stored token reads tokeninfo");
  const mark = env.props.rs_idv_a_B;
  assert(/^\d{13}:[A-Za-z0-9_-]{16}$/.test(mark), "rs_idv_ is <ms>:<16-char fingerprint>: " + mark);
  assert(mark.indexOf("rt-a_B") < 0, "the token itself is not stored again");
  fresh(env); env.g.requests = [];
  env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 0, "within 24h: no tokeninfo");
  // 25 hours later: checked again.
  env.props.rs_idv_a_B = (Date.now() - 25 * 3600e3) + ":" + mark.split(":")[1];
  fresh(env); env.g.requests = [];
  env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 1, "after 24h: checked again");
  assert(Number(env.props.rs_idv_a_B.split(":")[0]) > Date.now() - 60000, "mark renewed");
  // A mark from the future (clock skew) or a garbage mark: checked.
  env.props.rs_idv_a_B = (Date.now() + 3600e3) + ":" + mark.split(":")[1];
  fresh(env); env.g.requests = []; env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 1, "future mark: checked");
  env.props.rs_idv_a_B = "garbage";
  fresh(env); env.g.requests = []; env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 1, "garbage mark: checked");
  // A different stored token (another build or a reconnect wrote it): checked.
  env.props.rs_refresh_a_B = "rt2-a_B";
  fresh(env); env.g.requests = []; env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 1, "token not the one last checked: checked");
  // No Google ID on record: always checked.
  const list = JSON.parse(env.props.rs_accounts); delete list.find((a) => a.accountId === "a_B").gid; env.props.rs_accounts = JSON.stringify(list);
  fresh(env); env.g.requests = []; env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 1, "no gid: checked");
  ok("tokeninfo on first refresh, rotation, stale/odd mark, other token, no gid; skipped within 24h");
}

// ---- 2. Rotation: checked, new token and fingerprint saved ----
{
  const env = realAuth(synced(2));
  env.c.rsAccessTokenFor_("a_B", true);
  const before = env.props.rs_idv_a_B;
  env.rotate.a_B = "rt-a_B-rotated";
  fresh(env); env.g.requests = [];
  env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 1, "rotation: checked");
  assert.equal(env.props.rs_refresh_a_B, "rt-a_B-rotated");
  assert.notEqual(env.props.rs_idv_a_B.split(":")[1], before.split(":")[1], "fingerprint follows the new token");
  delete env.rotate.a_B;
  fresh(env); env.g.requests = []; env.c.rsAccessTokenFor_("a_B", true);
  assert.equal(tokeninfos(env), 0, "rotated token checked once, then skipped");
  ok("rotation re-checks and records the new token");
}

// ---- 3. Mismatch: token and mark dropped, account marked, nothing saved ----
{
  const env = realAuth(synced(3));
  env.c.rsAccessTokenFor_("a_B", true);
  env.props.rs_idv_a_B = (Date.now() - 25 * 3600e3) + ":" + env.props.rs_idv_a_B.split(":")[1];
  env.opts.subs = { a_B: "someone-else" };
  env.g.addPerson("primary", person(8));
  delete env.cache.rs_at_a_B;
  const stateBefore = Object.values(env.g.drive).find((f) => f.name === "rebelsync-state.json").content;
  env.g.requests = [];
  env.c.rsResetCallMemory_(); env.c.rsPropsFresh_();
  env.c.rsRunLocked_(270000, {}); runUntilSettled(env);
  assert.equal(env.props.rs_refresh_a_B, undefined, "refresh token dropped");
  assert.equal(env.props.rs_idv_a_B, undefined, "identity mark dropped with it");
  assert.equal(acct(env, "a_B").status, "reconnect");
  assert.equal(acct(env, "a_B").gid, "sub-a_B", "record keeps its Google ID");
  assert.equal(env.g.requests.filter((r) => r.kind === "people" && r.method !== "get" && /a_B/.test(JSON.stringify(r))).length, 0);
  assert.equal(Object.keys(env.g.account("a_B").people).length, 3, "nothing written to the other account");
  assert(env.logs.some((l) => /account-identity-mismatch/.test(l)), "mismatch logged");
  assert(stateBefore.length > 0);
  ok("mismatch on the daily check: token + rs_idv_ deleted, reconnect, nothing written");
}

// ---- 4. Contacts scope missing: reconnect, clear message ----
{
  const env = realAuth(synced(2));
  env.scope = "https://www.googleapis.com/auth/userinfo.email";
  env.opts.tokeninfoScope = env.scope;
  delete env.cache.rs_at_a_B;
  assert.throws(() => env.c.rsAccessTokenFor_("a_B", true), (e) => e.rsAuth && /allow access to contacts/.test(e.message));
  assert.equal(acct(env, "a_B").status, "reconnect");
  assert(env.logs.some((l) => /contacts-scope-missing/.test(l)));
  // A calendar-only grant is not enough either; contacts + email is.
  env.scope = SCOPES; env.opts.tokeninfoScope = SCOPES;
  fresh(env);
  assert.equal(env.c.rsAccessTokenFor_("a_B", true), "tok-a_B");
  assert.equal(acct(env, "a_B").status, "ok");
  ok("a grant without contacts asks to reconnect; contacts + email is enough (no calendar scope)");
}

// ---- 5. Connect writes rs_idv_; every delete site removes it ----
{
  const env = realAuth(synced(2, { accounts: ["a_B"] }));
  env.c.rsOauthRecord_ = () => ({ redirect: "r", verifier: "v" });
  env.codeReply = { refresh_token: "rt-a_C", access_token: "at-c", scope: SCOPES };
  env.opts.userinfo = { "at-c": { email: "c@example.test", id: "sub-a_C" } };
  const res = env.c.rsExchangeCode_("code", "s-x", "");
  const added = JSON.parse(env.props.rs_accounts).find((a) => a.gid === "sub-a_C");
  assert(added, "connected: " + JSON.stringify(res));
  assert(/^\d{13}:/.test(env.props["rs_idv_" + added.accountId] || ""), "connect records the check (userinfo read the Google ID)");
  env.g.requests = [];
  delete env.cache["rs_at_" + added.accountId];
  env.c.rsResetCallMemory_(); env.c.rsPropsFresh_();
  env.c.rsAccessTokenFor_(added.accountId, true);
  assert.equal(tokeninfos(env), 0, "first refresh after connect: no extra tokeninfo");
  // Disconnect.
  env.c.rsDisconnectAccount_(added.accountId, true);
  assert.equal(env.props["rs_refresh_" + added.accountId], undefined);
  assert.equal(env.props["rs_idv_" + added.accountId], undefined, "disconnect drops rs_idv_");
  // Revoke secondaries (Delete all / reset path).
  env.c.rsAccessTokenFor_("a_B", true);
  assert(env.props.rs_idv_a_B);
  env.c.rsRevokeSecondaries_();
  assert.equal(env.props.rs_refresh_a_B, undefined);
  assert.equal(env.props.rs_idv_a_B, undefined, "revoke drops rs_idv_");
  // Stand down (change main).
  env.props.rs_refresh_a_B = "rt-a_B"; env.c.rsPropsFresh_();
  env.c.rsAccessTokenFor_("a_B", true);
  assert(env.props.rs_idv_a_B);
  env.c.rsStandDown_("");
  assert.equal(env.props.rs_refresh_a_B, undefined);
  assert.equal(env.props.rs_idv_a_B, undefined, "stand down drops rs_idv_");
  ok("connect writes rs_idv_; disconnect, revoke, stand down and mismatch delete it with rs_refresh_");
}

// ---- 6. Static: no rs_refresh_ delete without rs_idv_ ----
{
  const src = fs.readdirSync(SRC).filter((f) => /\.js$/.test(f)).map((f) => fs.readFileSync(path.join(SRC, f), "utf8")).join("\n");
  const deletes = src.match(/deleteProperty\("rs_refresh_"[^)]*\)/g) || [];
  assert.equal(deletes.length, 1, "one rs_refresh_ delete site (rsForgetToken_)");
  assert(/function rsForgetToken_[\s\S]{0,200}rs_idv_/.test(src));
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, "appsscript.json"), "utf8"));
  assert(!manifest.oauthScopes.some((s) => /calendar/.test(s)), "no calendar scope in the manifest");
  assert(!/calendar/i.test(src.match(/RS_SECONDARY_SCOPES\s*=\s*\[[^\]]*\]/)[0]), "no calendar scope asked of secondaries");
  ok("single delete site; no calendar scope anywhere");
}
console.log("ok (0.3.22 identity)");
