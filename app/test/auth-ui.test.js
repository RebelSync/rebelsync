// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Synthetic regression tests. No Google calls or real account data.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const auth=fs.readFileSync(__dirname+'/../src/Auth.js','utf8');
const saved={pending:false,account:{accountId:'synthetic',email:'test@example.test'}};
let locks=0,lookups=0;
const c=vm.createContext({console,CacheService:{getUserCache:()=>({get:()=>JSON.stringify(saved)})},LockService:{getUserLock:()=>({waitLock:()=>locks++,releaseLock:()=>locks--})}});
vm.runInContext(auth,c);
c.rsOauthRecord_=()=>{lookups++;throw Error('Completion must be checked before deleted pending record');};
assert.equal(c.rsPollConnect_('test-state').account.accountId,'synthetic');
assert.equal(c.rsExchangeCode_('code','test-state','opener').account.accountId,'synthetic');
assert.equal(locks,0);assert.equal(lookups,0);
// Reproduce an opener exchange finishing just as a poll waits for its lock.
let completed=false;
c.CacheService={getUserCache:()=>({get:()=>completed?JSON.stringify(saved):null})};
c.LockService={getUserLock:()=>({waitLock:()=>{completed=true;locks++;},releaseLock:()=>locks--})};
assert.equal(c.rsPollConnect_('test-state').account.accountId,'synthetic');
assert.equal(lookups,0);assert.equal(locks,0);
// The real expiry path still reports an error and releases its lock.
c.CacheService={getUserCache:()=>({get:()=>null})};c.rsOauthRecord_=()=>null;
assert.match(c.rsPollConnect_('expired-state').error,/expired/);assert.equal(locks,0);

// Full reconciliation must retire missing extra cards, not retain stale ones.
vm.runInContext(fs.readFileSync(__dirname+'/../src/Usage.js','utf8'),c);vm.runInContext(fs.readFileSync(__dirname+'/../src/Engine.js','utf8'),c);
const reconciled=c.rsChangesFromFetch_({job:{cursor:{accountIds:['a'],fullReconcile:{a:true}}},links:{link:{members:{a:{resourceName:'people/representative'}},duplicates:{a:[{resourceName:'people/extra'}]}}}},{a:[]});
assert.equal(reconciled.length,2);
assert.deepEqual(Array.from(reconciled,x=>x.resourceName).sort(),['people/extra','people/representative']);

// Regression (0.2.8): a saved preview from an older build must not be approved or shown as current.
c.RS_BUILD='0.2.8';c.RS_BUSY_PHASES=c.RS_BUSY_PHASES||{};
c.rsOkAccounts_=()=>[{accountId:'a'},{accountId:'b'}];
c.rsEnsureFolder_=()=>{throw Error('approve must stop before any Drive or contact work');};
c.rsLoadState_=()=>({job:{phase:'preview_ready'},preview:{at:new Date().toISOString(),counts:{create:1},accountIds:['a','b']}});
assert.throws(()=>c.rsStartApprove_(),/updated since that preview/);
c.rsLoadState_=()=>({job:{phase:'preview_ready'},preview:{at:new Date().toISOString(),build:'0.2.7',accountIds:['a','b']}});
assert.throws(()=>c.rsStartApprove_(),/updated since that preview/);

// Regression (0.2.9): a preview never starts a scheduled sync.
let deltaStarts=0;
const runState={job:{phase:'preview_ready',counts:{}},approvedAt:'x'};
Object.assign(c,{RS_BUSY_PHASES:{preview_fetch:1,preview_plan:1},rsLoadState_:()=>runState,
 rsBeginDelta_:()=>deltaStarts++,rsBaselinedIds_:()=>['a','b'],
 rsLog_:()=>{},rsPublishProgress_:()=>{},rsTouchTriggers_:()=>{},rsSaveState_:()=>{},rsRefreshSecondaryGrants_:()=>[],rsUserProps_:()=>({setProperty:()=>{}})});
c.rsRunLocked_(60000,{previewOnly:true});
assert.equal(deltaStarts,0);
runState.job.phase='preview_fetch';assert.equal(c.rsPreviewRun_(runState),true);
runState.job.phase='preview_ready';assert.equal(c.rsPreviewRun_(runState),false);
// Server side: a second preview start while one is reading returns the same run.
c.rsOkAccounts_=()=>[{accountId:'a'},{accountId:'b'}];
const running={job:{phase:'preview_fetch',runId:'first'}};c.rsLoadState_=()=>running;
assert.equal(c.rsStartPreview_().job.runId,'first');

// Regression (0.2.10): starting contacts over clears contacts state only.
{
 const r=vm.createContext({console,JSON,Object,String,Error});
 const store=fs.readFileSync(__dirname+'/../src/Store.js','utf8');
 vm.runInContext(store,r);vm.runInContext(fs.readFileSync(__dirname+'/../src/Usage.js','utf8'),r);vm.runInContext(fs.readFileSync(__dirname+'/../src/Engine.js','utf8'),r);
 let saved=null,deleted=[],cleared=0,progress=null;
 const before={approvedAt:'2026-11-06T00:00:00Z',baselined:{a:true,b:true},syncTokens:{a:{token:'t'}},links:{l1:{members:{a:{resourceName:'people/1',etag:'e'}}}},
  preview:{at:'x',counts:{}},bornOnMigrated:true,job:{phase:'preview_ready',opsFileId:'ops',cursor:{opIndex:7,pages:{a:['p1'],backup_a:['keep']}}}};
 Object.assign(r,{rsLoadState_:()=>before,rsSaveState_:x=>saved=JSON.parse(JSON.stringify(x)),rsDeleteDriveFile_:id=>deleted.push(id),
  rsClearResumeTriggers_:()=>cleared++,rsPublishProgress_:x=>progress=x,rsLog_:()=>{}});
 const out=r.rsResetContactsSync_();
 assert.equal(out.links,1);assert.equal(out.approved,true);
 assert.equal(saved.approvedAt,'');assert.deepEqual(saved.baselined,{});assert.deepEqual(saved.links,{});assert.deepEqual(saved.syncTokens,{});
 assert.equal(saved.preview,null);assert.equal(saved.job.phase,'idle');assert.equal(saved.job.cursor.opIndex,undefined);assert(!saved.bornOnMigrated);
 assert.equal(saved.calendar,undefined);assert.equal(cleared,1);assert.deepEqual(deleted.sort(),['ops','p1']);
 // A running contacts write refuses.
 before.job={phase:'apply'};assert.throws(()=>r.rsResetContactsSync_(),/running/);
}
assert(/function apiResetContacts\(confirmText\)[\s\S]{0,120}confirmText !== "RESET"[\s\S]{0,80}rsWebCall_|rsWebCall_\(function \(\) \{\s*if \(confirmText !== "RESET"\)/.test(fs.readFileSync(__dirname+'/../src/Web.js','utf8')));

const html=fs.readFileSync(__dirname+'/../src/Ui.html','utf8');
function node(tag,text){return {tag,textContent:text,children:[],attrs:{},value:'',appendChild(n){this.children.push(n);},setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,fn){this[k]=fn;}};}
let pending,rendered=0,error;
const ui=vm.createContext({state:{},document:{createElement:t=>node(t)},el:node,render:()=>rendered++,call:()=>new Promise(resolve=>pending=resolve),showError:e=>error=e,applyBoot:()=>{},setTimeout:()=>{},retireProgressNotice:()=>{},formatWhen:x=>x});
vm.runInContext(html.slice(html.indexOf('      function intervalChoices('),html.indexOf('      function renderDeleted(')),ui);
(async()=>{
 const boot={settings:{intervalMinutes:60,region:'US'}};
 const wrap=ui.intervalSelect(boot),select=wrap.children[1];
 select.value='0';select.change();
 assert.equal(ui.state.intervalSaving,true);assert.equal(ui.state.intervalStatus,'Saving…');
 let during=ui.intervalSelect(boot);assert.equal(during.children[1].disabled,true);assert.equal(during.children[1].value,'0');
 pending({settings:{intervalMinutes:0}});await new Promise(r=>setImmediate(r));
 assert.equal(ui.state.intervalSaving,false);assert.equal(ui.state.intervalStatus,'Saved');assert.equal(error,undefined);
 select.value='60';select.change();pending({busy:true});await new Promise(r=>setImmediate(r));
 assert.equal(ui.state.intervalSaving,false);assert.equal(ui.state.intervalStatus,'Not saved');assert(error);
 // Parse the whole inline script, including the changed OAuth handlers.
 const scripts=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
 scripts.forEach(m=>new vm.Script(m[1]));
 // About shows the build.
 const about=vm.createContext({el:node,call:()=>Promise.resolve({}),showError:()=>{},navigator:{}});
 vm.runInContext(html.slice(html.indexOf('      function renderAbout('),html.indexOf('\n      function ',html.indexOf('      function renderAbout(')+30)),about);
 const root=node('div');about.renderAbout(root,{build:'0.2.8'});
 assert(root.children[0].children.some(n=>n.textContent==='Version 0.2.8'));
 // A fresh preview card always offers Preview again next to Approve.
 // 0.3.5: the decision panel has Approve and sync, Don't sync, and Preview again in one action row.
 const panelSrc=html.slice(html.indexOf('      function livePhase('),html.indexOf('      function renderSync('));
 // 0.3.11 UI: Disconnect lives in the account rows, not the decision action row.
 assert(/"Approve and sync"/.test(panelSrc)&&/"Don't sync"/.test(panelSrc)&&/"Preview again"/.test(panelSrc));
 assert(panelSrc.indexOf('"Approve and sync"')<panelSrc.indexOf('section("fill"'));
 assert(!/preview to add to sync|joins when you approve/.test(html));
 assert(/not syncing yet/.test(html)&&/Nothing is written until you approve\./.test(html));
 assert(!/fills empty fields/.test(html));
 // 0.2.9 UI helpers.
 const helpers=vm.createContext({state:{busy:false},el:node,render:()=>helpers.renders=(helpers.renders||0)+1,clearError:()=>{},applyBoot:()=>{},showError:()=>{},calls:0,document:{createElement:t=>node(t)}});
 helpers.call=()=>{helpers.calls++;return new Promise(()=>{});};
 // 0.3.11 UI: the setup card uses the account rows and the What to sync fields, so load through renderDeleted.
 vm.runInContext(html.slice(html.indexOf('      function accountLine('),html.indexOf('      function renderDeleted(')),helpers);
 const accts=[{accountId:'p',role:'primary',status:'ok',baselined:true},{accountId:'b',status:'ok',baselined:true}];
 assert.equal(helpers.previewButtonLabel({approved:true,accounts:accts},'preview_ready'),'Preview again');
 assert.equal(helpers.previewButtonLabel({approved:true,accounts:accts},'ready'),'Preview sync');
 assert.equal(helpers.previewButtonLabel({approved:true,accounts:accts.concat([{accountId:'n',status:'ok',baselined:false}])},'ready'),'Preview the new account');
 assert.equal(helpers.startPreview(),true);assert.equal(helpers.state.previewStarting,true);assert.equal(helpers.state.busy,true);assert(helpers.renders>=1);
 assert.equal(helpers.startPreview(),false);assert.equal(helpers.calls,1);
 // 0.3.5 decision panel: summary first, then actions, then full lists; Dismiss feeds Approve.
 const flat=function(n,out){out=out||[];out.push(n);(n.children||[]).forEach(function(k){flat(k,out);});return out;};
 const pboot={accounts:[{accountId:'a',email:'main@example.test',role:'primary',baselined:false},{accountId:'b',email:'new@example.test',role:'secondary',baselined:false}],preview:{at:'t1',note:'First sync adds contacts that are missing.',counts:{create:2,fill:1,ambiguous:1},byAccount:{b:{create:2,fill:0,unlinked:0},a:{create:0,fill:1,unlinked:1}},accountIds:['a','b']}};
 helpers.state.lists={fill:[{accountId:'a',resourceName:'people/1',name:'Pat',email:'',from:['b'],details:[{id:'a|people/1|phones|1',title:'Phone',text:'512 (mobile)'}]}],create:[{name:'X',accountId:'b',from:'a'},{name:'Y',accountId:'b',from:'a'}],unlinked:[{name:'Q',accountId:'a',reason:'could match more than one contact',outcome:'Left as is in this account. Not linked and not copied.'}],separate:[]};
 helpers.state.listsAt='t1';helpers.state.dismissed={};helpers.state.busy=false;helpers.state.previewStarting=false;
 const proot=node('div');helpers.renderDecisionPanel(proot,pboot);
 const pall=flat(proot[ 'children' ][0]).map(function(n){return n.textContent||'';});
 const ia=pall.indexOf('Approve and sync'),iw=pall.findIndex(function(t){return /^Details to add to existing contacts \(1\)$/.test(t);});
 assert(ia>0&&iw>ia,'Approve and sync comes before the lists');
 assert(pall.indexOf("Don't sync")>0&&!pall.some(function(t){return /^Disconnect/.test(t);}));
 // 0.3.6: every state before approval puts the decision at the top.
 assert.equal(helpers.livePhase({phase:'preview_ready',previewFresh:false,approved:false}),'idle');
 assert.equal(helpers.livePhase({phase:'preview_ready',previewFresh:false,approved:true}),'ready');
 assert.equal(helpers.livePhase({phase:'preview_ready',previewFresh:true}),'preview_ready');
 const sboot={needsPreview:true,configured:true,accounts:pboot.accounts.map(function(a){return Object.assign({status:'ok'},a);})};
 assert.equal(helpers.setupNeeded(sboot,'idle',false),true);
 assert.equal(helpers.setupNeeded(sboot,'preview_fetch',false),true);
 assert.equal(helpers.setupNeeded(sboot,'apply',false),false);
 assert.equal(helpers.setupNeeded(Object.assign({preview:{}},sboot),'preview_ready',false),false);
 assert.equal(helpers.setupNeeded(sboot,'idle',true),false);
 assert.equal(helpers.setupNeeded({needsPreview:false,accounts:pboot.accounts},'ready',false),false);
 helpers.state.busy=false;helpers.state.previewStarting=false;
 const sroot=node('div');helpers.renderSetupPanel(sroot,sboot,'idle',{});
 const sall=flat(sroot.children[0]).map(function(n){return n.textContent||'';});
 assert(sall.indexOf('Preview sync')>0&&sall.indexOf('Disconnect')>0&&sall.indexOf('Add your other Google accounts')>0&&sall.indexOf('Choose what to sync')<0&&sall.indexOf('Preview the first sync')>0);
 assert(sall.indexOf('Nothing is written until you approve.')>0);
 // 0.3.12 UI: Disconnect is an inline link that opens a confirm step; only the confirm calls the API.
 const dropLink=flat(sroot.children[0]).filter(function(n){return n.textContent==='Disconnect'&&n.attrs&&n.attrs['aria-label']==='Disconnect new@example.test';})[0];
 assert(dropLink&&dropLink.attrs['aria-label']==='Disconnect new@example.test');
 const callsBefore=helpers.calls;dropLink.click();
 assert.equal(helpers.calls,callsBefore);assert.equal(helpers.state.confirmDisconnect,'b');
 const croot=node('div');helpers.renderSetupPanel(croot,sboot,'idle',{});
 const call2=flat(croot.children[0]);
 assert(call2.some(function(n){return /^Disconnect new@example\.test\? RebelSync stops syncing it/.test(n.textContent||'');}));
 const yes=call2.filter(function(n){return n.attrs&&n.attrs['aria-label']==='Yes, disconnect new@example.test';})[0];
 let dropped=null;const oldCall=helpers.call;helpers.call=function(name,arg){dropped=[name,arg];return new Promise(function(){});};
 helpers.state.busy=false;yes.click();helpers.call=oldCall;
 assert.deepEqual(dropped,['apiDisconnect','b']);helpers.state.busy=false;helpers.state.confirmDisconnect='';
 assert(!sall.some(function(t){return /out of date/.test(t);}));
 const rroot=node('div');helpers.renderSetupPanel(rroot,sboot,'preview_fetch',{status:'running'});
 const rall=flat(rroot.children[0]).map(function(n){return n.textContent||'';});
 assert(rall.indexOf('Previewing…')>0&&rall.indexOf('Disconnect')<0);
 // Never refer to a preview the page does not show.
 assert(!/out of date/.test(html));
 // How often and Sync now only after approval; the tip only after a completed first sync.
 // 0.3.11 UI: How often is on the Settings tab, shown only after the first approval.
 assert(/if \(firstSyncApproved\(boot\)\) \{[\s\S]{0,400}intervalSelect\(boot\)/.test(html)&&/function firstSyncApproved\(boot\)/.test(html));
 assert(/>Leave a tip</.test(html)&&!/Support RebelSync|Expire sync tokens|directly between them/.test(html));
 assert(/checked && boot\.everSynced && /.test(html));
 assert(/el\("button", "Hide", "tip-dismiss"\)/.test(html)&&/"Hide tip message"/.test(html)&&/button\.tip-dismiss \{ background: none; border: 0;/.test(html));
 assert(/RebelSync is free\. If it saved you time, you can /.test(html)&&/buy\.stripe\.com\/fZu8wR1AwcIcf9N00M3Je00/.test(html));
 // The hosted page uses the same styles as the Apps Script page.
 const webIndex=fs.readFileSync(__dirname+'/../web/app/index.html','utf8');
 // 0.3.6: no "no server" or "runs in your account" claims in the app or site copy.
 const copyFiles=[__dirname+'/../src/Ui.html',__dirname+'/../web/app/index.html',__dirname+'/../README.md'].concat(['index.html','faq.html','privacy.html','terms.html'].map(function(f){return __dirname+'/../../site/public/'+f;})).filter(function(f){return fs.existsSync(f);});
 copyFiles.forEach(function(f){const t=fs.readFileSync(f,'utf8');assert(!/no RebelSync server|RebelSync server|runs in your account|runs inside your own|under <em>your<\/em> Google account|database|stay within Google|never stores/i.test(t),f);});
 assert.equal(webIndex.match(/<style>[\s\S]*?<\/style>/)[0],html.match(/<style>[\s\S]*?<\/style>/)[0]);
 assert(pall.indexOf('Contacts to add (2)')>0&&pall.indexOf('Not linked (1)')>0);
 assert(pall.some(function(t){return /^Contact to modify: Pat in main@example\.test$/.test(t);})&&pall.indexOf('Details to add (from new@example.test)')>0);
 assert(pall.some(function(t){return /could match more than one contact\. Left as is/.test(t);}));
 const dismissBtn=flat(proot.children[0]).filter(function(n){return n.textContent==='Dismiss';})[0];
 dismissBtn.click();
 assert.deepEqual(helpers.dismissedIds(),['a|people/1|phones|1']);
 const approveBtn=flat(proot.children[0]).filter(function(n){return n.textContent==='Approve and sync';})[0];
 let sent=null;helpers.call=function(name,arg){sent=[name,arg];helpers.calls++;return new Promise(function(){});};
 helpers.state.busy=false;approveBtn.click();
 assert.deepEqual(sent,['apiApprove',{dismissed:['a|people/1|phones|1']}]);
 helpers.state.busy=false;helpers.state.dismissed={};
 const nl=helpers.notLinkedRows({samples:{ambiguous:[{name:'A'}],held:[{name:'B'}]}});
 assert.equal(nl.length,2);assert(nl.every(r=>r.why));
 const block=helpers.sampleList('Not linked, left alone',nl,163);assert.match(block.children[0].textContent,/showing 2 of 163/);
 // A finishing contacts slice can publish idle before the idle job is saved.
 assert.equal(helpers.syncStillRunning({status:'idle'}, {phase:'commit_token'}), true);
 assert.equal(helpers.syncStillRunning({status:'running', phase:'delta_fetch'}, {phase:'ready'}), true);
 assert.equal(helpers.syncStillRunning({status:'idle', phase:'ready'}, {phase:'ready'}), false);
 // 0.3.22: no calendar controls or copy are left on the page.
 assert(!/calendar|Busy block|electionFields|What to sync/i.test(html), 'no calendar on the page');
 assert.equal(helpers.accountNeedsReconnect({accounts:[{status:'ok'}]}), false);
 assert.equal(helpers.visibleProgressMessage({accounts:[{status:'ok',email:'a@example.test'}], progress:{status:'error', message:'Reconnect a@example.test.'}}), '');
 assert.equal(helpers.visibleProgressMessage({accounts:[{status:'reconnect',email:'a@example.test'}], progress:{status:'error', message:'Reconnect a@example.test.'}}), 'Reconnect a@example.test.');
 assert(/popup\.location = result\.authUrl/.test(html));
 assert(/window\.open\("about:blank", "rsauth"/.test(html));
 assert(!/Sign in on your phone/.test(html));
 assert(!/private window/.test(html));
 assert(!/Share this script as Anyone/.test(html));
 const lastLocal = helpers.formatWhen("2026-11-08T03:34:52.000Z");
 const nextLocal = helpers.formatWhen("2026-11-08T04:34:52.000Z");
 const statusLine = helpers.autoSyncStatusLine({
  settings: { intervalMinutes: 60 },
  autoSync: { on: true, lastRun: "2026-11-08T03:34:52.000Z", nextRun: "2026-11-08T04:34:52.000Z", error: "" },
 });
 assert.equal(statusLine, "Syncs every hour. Next: about " + nextLocal + ".");
 assert.ok(helpers.zoneLabel(new Date("2026-11-08T15:33:00Z")));
 assert.equal(helpers.lastCheckLine({ lastSync: "2026-11-08T15:33:00.000Z" }).indexOf("Synced "), 0);
 helpers.state.suppressProgress = false;
 assert.equal(helpers.progressNotice({ progress: { status: "running", phase: "delta_fetch", message: "Reading contacts." }, phase: "delta_fetch" }), "Reading contacts.");
 helpers.state.suppressProgress = true;
 assert.equal(helpers.progressNotice({ progress: { status: "running", phase: "delta_fetch", message: "Reading contacts." }, phase: "delta_fetch" }), "");
 helpers.state.suppressProgress = false;
 assert.equal(helpers.progressNotice({ progress: { status: "idle", phase: "ready", message: "Reading contacts." }, phase: "ready" }), "");
 const finished = { progress: { status: "idle", phase: "ready", message: "Reading contacts." }, phase: "ready" };
 helpers.settleProgress(finished);
 assert.equal(finished.progress.message, "");
 assert(/visibilitychange/.test(html));
 assert(/apiSyncStatus/.test(html));
 assert(/refreshAutoSyncStatus/.test(html));
 assert(/60000/.test(html));
 assert(!/formatUtc/.test(html));
 assert.equal(helpers.autoSyncStatusLine({ settings: { intervalMinutes: 0 }, autoSync: {} }), "Syncs only when you click Sync now.");
 assert.equal(helpers.autoSyncStatusLine({ settings: { intervalMinutes: 60 }, autoSync: {} }), "Syncs every hour.");
 assert.equal(helpers.autoSyncStatusLine({ settings: { intervalMinutes: 5 }, autoSync: {} }), "Syncs every hour.");
 assert.equal(helpers.autoSyncStatusLine({ settings: { intervalMinutes: 1440 }, autoSync: {} }), "Syncs every day.");
 assert.equal(helpers.autoSyncStatusLine({ settings: { intervalMinutes: 10020 }, autoSync: {} }), "Syncs about once a week.");
 assert(/boot\.autoSync && boot\.autoSync\.error/.test(html));
 // No preview copy says sync is finishing.
 assert(!/Preview is ready"/.test(html));
 console.log('ok');
})().catch(e=>{console.error(e);process.exit(1);});
