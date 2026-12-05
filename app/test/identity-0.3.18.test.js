// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.18: every account is identified by its Google ID (sub, "gid" in the
// account record); the email is a label. Renamed account, reused address,
// the one-time migration, connect duplicates, main-account mismatch, restore.
// Run: node test/identity-0.3.18.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");
const SCOPES = "https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/userinfo.email";

function person(i) {
  return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] };
}
// The real token code (makeEnv stubs it), with a fake token endpoint.
function realAuth(env) {
  const { c, props } = env;
  vm.runInContext(fs.readFileSync(path.join(SRC, "Auth.js"), "utf8"), c, { filename: "Auth.js" });
  c.RS_ENTRY_DEPTH_ = 1;
  props.RS_CLIENT_ID = "id";
  props.RS_CLIENT_SECRET = "secret";
  env.revoked = {};
  env.down = {};
  c.rsFormPost_ = (url, fields) => {
    if (fields.grant_type === "refresh_token") {
      const acc = String(fields.refresh_token).replace(/^rt-/, "");
      if (env.revoked[acc]) return { status: 400, body: { error: "invalid_grant" }, text: "", headers: {} };
      if (env.down[acc]) return { status: 503, body: null, text: "", headers: {} };
      return { status: 200, body: { access_token: "tok-" + acc, expires_in: 3600, scope: SCOPES }, text: "", headers: {} };
    }
    return { status: 200, body: env.codeReply, text: "", headers: {} };
  };
  Object.keys(env.c.rsLoadAccounts_().reduce((m, a) => { if (a.role !== "primary") m[a.accountId] = 1; return m; }, {})).forEach((id) => { props["rs_refresh_" + id] = "rt-" + id; });
  return env;
}
function synced(n, opts) {
  const env = makeEnv(SRC, opts);
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env);
  env.c.rsStartApprove_({}); runUntilSettled(env);
  return env;
}
const accounts = (env) => JSON.parse(env.props.rs_accounts);
// The pre-0.3.18 shape: no IDs on record (a 0.3.11+ main may have one; the
// migration must not depend on it).
function legacy(env) { env.props.rs_accounts = JSON.stringify(accounts(env).map((a) => { delete a.gid; return a; })); delete env.props.rs_schema; delete env.cache.rs_primary_gid; return env; }
const acct = (env, id) => accounts(env).find((a) => a.accountId === id);
const peopleIn = (env, acc) => Object.keys(env.g.account(acc).people).length;
const writes = (env) => env.g.requests.filter((r) => (r.kind === "people" || r.kind === "calendar") && r.method !== "get").length;
const events = (env, name) => env.logs.map((l) => { try { return JSON.parse(l); } catch (e) { return {}; } }).filter((e) => e.event === name);
function sync(env) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); runUntilSettled(env); return env.c.rsLoadState_(); }
function linkMembers(env, id) { const st = env.c.rsLoadState_(); return Object.keys(st.links).filter((k) => st.links[k].members && st.links[k].members[id]).length; }

// ---- 1. Renamed account: same Google ID, new address ----
{
  const env = realAuth(synced(4));
  const before = linkMembers(env, "a_B");
  assert.equal(before, 4);
  env.opts.emails = { a_B: "renamed@example.test" };
  env.g.addPerson("primary", person(9));
  const st = sync(env);
  assert.notEqual(st.job.phase, "error", st.job.lastError);
  assert.equal(acct(env, "a_B").email, "renamed@example.test", "label follows Google");
  assert.equal(acct(env, "a_B").gid, "sub-a_B");
  assert.equal(acct(env, "a_B").status, "ok");
  assert.equal(peopleIn(env, "a_B"), 5, "sync continues: the new contact reached the renamed account");
  assert.equal(linkMembers(env, "a_B"), 5, "links intact under the same accountId");
  assert.equal(accounts(env).filter((a) => a.role !== "primary").length, 1, "no second record");
  console.log("ok - renamed account keeps its accountId and links; label updates; sync continues");
}

// ---- 2. Reused address: same refresh slot, different Google ID ----
{
  const env = realAuth(synced(3));
  env.opts.subs = { a_B: "someone-else" };
  env.g.addPerson("primary", person(8));
  const w0 = writes(env);
  const peopleB = peopleIn(env, "a_B");
  const st = sync(env);
  assert.equal(writes(env), w0, "no contact or calendar write anywhere");
  assert.equal(peopleIn(env, "a_B"), peopleB);
  assert.equal(st.job.phase, "error");
  assert.equal(st.job.authError, true);
  assert.equal(st.job.lastError, "second@example.test is a different Google account now. Reconnect it.");
  assert.equal(acct(env, "a_B").status, "reconnect");
  assert.equal(acct(env, "a_B").gid, "sub-a_B", "the ID on record never changes");
  assert.equal(env.props.rs_refresh_a_B, undefined, "the other account's token is dropped");
  const boot = env.c.apiBootstrap();
  assert.equal(boot.accounts.find((a) => a.accountId === "a_B").status, "reconnect", "Reconnect shown");
  assert.equal(events(env, "account-identity-mismatch").length, 1);
  console.log("ok - reused address: hard stop, nothing written, Reconnect shown");
}

// ---- 3. Migration ----
{
  const env = legacy(realAuth(synced(3, { legacyAccounts: true, accounts: ["a_B", "a_C"] })));
  env.revoked.a_C = 1;
  const raw = env.props.rs_accounts;
  assert.equal(env.props.rs_schema, undefined);
  assert(!accounts(env).some((a) => a.gid));
  delete env.cache.rs_primary_gid;
  const r = env.c.rsWithEntry_(() => env.c.rsMigrateIdentityLocked_());
  assert.equal(r.done, true);
  assert.equal(env.props.rs_accounts_v1, raw, "backup is the exact pre-0.3.18 list");
  assert.equal(env.props.rs_schema, "2");
  assert.equal(acct(env, "primary").gid, "sub-primary");
  assert.equal(acct(env, "a_B").gid, "sub-a_B");
  assert.equal(acct(env, "a_B").status, "ok");
  assert.equal(acct(env, "a_C").gid, undefined, "a refused token gets its ID on reconnect");
  assert.equal(acct(env, "a_C").status, "reconnect");
  assert.deepEqual(events(env, "identity-migrated").map((e) => [e.filled, e.reconnect]), [[1, 1]]);
  const runs = Object.values(env.g.sheets).map((s) => JSON.stringify(s)).join("");
  assert(/identified by Google account ID/.test(runs), "noted on the Runs tab");
  // Idempotent: a second entry does nothing, the backup is never replaced.
  env.props.rs_accounts = JSON.stringify(accounts(env));
  const again = env.c.rsWithEntry_(() => env.c.rsMigrateIdentityLocked_());
  assert.equal(again.ran, false);
  assert.equal(env.props.rs_accounts_v1, raw);
  // Reconnect of the ID-less record: matched by address once, gets its ID.
  env.c.rsOauthRecord_ = () => ({ redirect: "r", verifier: "v" });
  env.codeReply = { refresh_token: "rt-a_C", access_token: "at-c", scope: SCOPES };
  env.opts.userinfo = { "at-c": { email: "a_c@example.test", id: "sub-a_C" } };
  const res = env.c.rsExchangeCode_("code", "s-migr", "");
  assert(!res.error, res.error);
  assert.equal(res.account.accountId, "a_C");
  assert.equal(acct(env, "a_C").gid, "sub-a_C");
  assert.equal(acct(env, "a_C").status, "ok");
  console.log("ok - migration: backup, IDs filled, schema set, idempotent, refused token -> Reconnect");
}
{
  // An outage leaves the migration for the next entry and marks nothing.
  const env = legacy(realAuth(synced(2, { legacyAccounts: true })));
  env.opts.tokeninfoDown = true;
  delete env.cache.rs_primary_gid;
  const r = env.c.rsWithEntry_(() => env.c.rsMigrateIdentityLocked_());
  assert.equal(r.done, false);
  assert.equal(env.props.rs_schema, undefined);
  assert.equal(acct(env, "a_B").status, "ok");
  assert(env.props.rs_accounts_v1, "backup made before any change");
  env.opts.tokeninfoDown = false;
  const r2 = env.c.rsWithEntry_(() => env.c.rsMigrateIdentityLocked_());
  assert.equal(r2.done, true);
  assert.equal(acct(env, "a_B").gid, "sub-a_B");
  // Bootstrap runs it too.
  const env2 = legacy(realAuth(synced(2, { legacyAccounts: true })));
  delete env2.cache.rs_primary_gid;
  env2.c.apiBootstrap();
  assert.equal(env2.props.rs_schema, "2");
  assert.equal(acct(env2, "a_B").gid, "sub-a_B");
  console.log("ok - migration waits out an outage; bootstrap runs it");
}

// ---- 4. Connect: matched by Google ID only ----
{
  const env = realAuth(synced(2));
  const { c } = env;
  c.rsOauthRecord_ = () => ({ redirect: "r", verifier: "v" });
  env.opts.userinfo = {};
  let n = 0;
  const connect = (email, id) => {
    n++;
    env.codeReply = { refresh_token: "rt-x" + n, access_token: "at" + n, scope: SCOPES };
    env.opts.userinfo["at" + n] = id ? { email, id } : { email };
    return c.rsExchangeCode_("code", "s" + n, "");
  };
  const list0 = env.props.rs_accounts;
  assert.equal(connect("second@example.test", "sub-a_B").error, "That account is already connected.");
  assert.equal(connect("whatever@example.test", "sub-a_B").error, "That account is already connected.", "matched by ID, not address");
  assert.match(connect("main@example.test", "sub-primary").error, /already the account you are signed in with/);
  assert.match(connect("main-alias@example.test", "sub-primary").error, /already the account you are signed in with/);
  assert.match(connect("x@example.test", "").error, /Google ID/);
  assert.equal(env.props.rs_accounts, list0, "nothing saved by a refused connect");
  // Reused address: a new Google account with an old address is a new record.
  const reused = connect("second@example.test", "new-person");
  assert(!reused.error, reused.error);
  assert.equal(reused.account.accountId, c.rsAccountIdForGid_("new-person"));
  assert.notEqual(reused.account.accountId, "a_B");
  assert.equal(acct(env, "a_B").gid, "sub-a_B", "old record untouched");
  // Reconnect after a stop: same ID keeps the accountId; label updates.
  const list = accounts(env); list.find((a) => a.accountId === "a_B").status = "reconnect"; env.props.rs_accounts = JSON.stringify(list);
  const back = connect("second-new@example.test", "sub-a_B");
  assert.equal(back.account.accountId, "a_B");
  assert.equal(acct(env, "a_B").email, "second-new@example.test");
  assert.equal(acct(env, "a_B").status, "ok");
  console.log("ok - connect: duplicates refused by ID, main refused, reused address is new, reconnect keeps accountId");
}

// ---- 5. Main account ----
{
  const env = realAuth(synced(2));
  const raw = env.props.rs_accounts;
  env.opts.primaryGid = "other-main";
  delete env.cache.rs_primary_gid;
  delete env.cache.rs_primary_email;
  assert.throws(() => env.c.apiBootstrap(), /saved data here belongs to a different Google account\. Nothing was changed\./);
  assert.equal(env.props.rs_accounts, raw, "nothing rewritten");
  env.g.addPerson("primary", person(7));
  const w0 = writes(env);
  env.c.rsEnter_("poll", 270000, 0);
  assert.equal(writes(env), w0, "a run writes nothing");
  assert.equal(env.props.rs_accounts, raw);
  assert(events(env, "main-identity-mismatch").length >= 2);
  // Same ID, new address: the label updates.
  env.opts.primaryGid = "sub-primary";
  env.opts.primaryEmail = "main-renamed@example.test";
  delete env.cache.rs_primary_gid;
  delete env.cache.rs_primary_email;
  const boot = env.c.apiBootstrap();
  assert.equal(acct(env, "primary").email, "main-renamed@example.test");
  assert.equal(acct(env, "primary").gid, "sub-primary");
  assert.equal(boot.ownerEmail, "main-renamed@example.test");
  console.log("ok - main: different ID stops before any write; same ID relabels");
}

// ---- 6. Restore copies name their account by accountId ----
{
  const env = makeEnv(SRC);
  const { c } = env;
  const old = { accountId: "a_B", email: "second@example.test", addedAt: "2026-01-01T00:00:00Z" };
  const reused = { accountId: "a_N", email: "second@example.test", addedAt: "2026-06-01T00:00:00Z" };
  const byId = { a_B: old }, byEmail = { "second@example.test": old };
  assert.equal(c.rsRestoreAccount_({ accountId: "a_B" }, "renamed@example.test", "2026-05-01T00:00:00Z", byId, byEmail), old, "renamed: found by accountId");
  assert.equal(c.rsRestoreAccount_({ accountId: "a_gone" }, "second@example.test", "2026-05-01T00:00:00Z", byId, byEmail), null, "accountId decides, never the address");
  assert.equal(c.rsRestoreAccount_({}, "second@example.test", "2026-05-01T00:00:00Z", byId, byEmail), old, "pre-0.3.18 row: address");
  assert.equal(c.rsRestoreAccount_({}, "second@example.test", "2026-05-01T00:00:00Z", { a_N: reused }, { "second@example.test": reused }), null, "pre-0.3.18 row never goes to an account connected after the delete");
  console.log("ok - restore: accountId first; old rows never reach a reused address");
}
console.log("identity-0.3.18: ok");
