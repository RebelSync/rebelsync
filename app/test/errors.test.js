// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Synthetic error-path regression tests (0.2.11). No Google calls or real data.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const src=f=>fs.readFileSync(__dirname+'/../src/'+f,'utf8');
function ctx(extra){
  const c=vm.createContext(Object.assign({console,JSON,Object,Math,Date,String,Number,Error,Array},extra||{}));
  ['Config.js','Usage.js','Http.js','Normalize.js','Match.js','Merge.js','Plan.js','Store.js','Auth.js','Engine.js', 'Audit.js','PeopleApi.js'].forEach(f=>vm.runInContext(src(f),c,{filename:f}));
  c.rsLog_=()=>{};c.Utilities={sleep:()=>{},getUuid:()=>'u'};
  c.RS_ENTRY_DEPTH_ = 1;
  return c;
}
const res=(status,body)=>({status,body:body||null,text:'',headers:{}});
const reason=r=>({error:{errors:[{reason:r}]}});

// 1. Classification
let c=ctx();
assert.equal(c.rsAuthFailure_(res(401)),true);
assert.equal(c.rsAuthFailure_(res(403,reason('insufficientPermissions'))),true);
assert.equal(c.rsAuthFailure_(res(403,reason('rateLimitExceeded'))),false);
assert.equal(c.rsRetryable_(res(403,reason('rateLimitExceeded'))),true);
assert.equal(c.rsRetryable_(res(403,{error:{status:'PERMISSION_DENIED',details:[{reason:'SERVICE_DISABLED'}]}})),false);
assert.equal(c.rsAuthFailure_(res(403,{error:{status:'PERMISSION_DENIED',details:[{reason:'SERVICE_DISABLED'}]}})),false);
assert.equal(c.rsRetryable_(res(409)),true);assert.equal(c.rsRetryable_(res(503)),true);assert.equal(c.rsRetryable_(res(400)),false);
assert.equal(c.rsSyncTokenExpired_(res(410)),true);
assert.equal(c.rsSyncTokenExpired_(res(400,{error:{status:'FAILED_PRECONDITION',message:'Sync token is expired. Clear local cache and retry call without the sync token.'}})),true);
assert.equal(c.rsSyncTokenExpired_(res(400,{error:{status:'EXPIRED_SYNC_TOKEN',message:'expired'}})),true);
assert.equal(c.rsSyncTokenExpired_(res(400,{error:{message:'The caller does not have permission'}})),false);
assert.equal(c.rsSyncTokenExpired_(res(500)),false);

// 2. Token refresh: an outage never marks the account; a revoked grant does.
function authCtx(tokenResponses){
  const k=ctx();let accounts=[{accountId:'b',email:'b@example.test',status:'ok'}];
  const cache={};k.CacheService={getUserCache:()=>({get:x=>cache[x]||null,put:(x,v)=>cache[x]=v,remove:x=>delete cache[x]})};
  k.rsLoadAccounts_=()=>accounts;k.rsSaveAccounts_=a=>accounts=a;k.rsEnsurePrimary_=()=>accounts;
  k.rsUserProps_=()=>({getProperty:x=>x==='rs_refresh_b'?'r':null,setProperty:()=>{}});
  k.rsClientCreds_=()=>({ok:true,id:'i',secret:'s'});
  // 0.3.18: every refresh reads tokeninfo (scope and Google ID).
  k.rsFetch_=()=>res(200,{sub:'1',scope:'https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/userinfo.email'});
  let n=0;k.rsFormPost_=()=>tokenResponses[Math.min(n++,tokenResponses.length-1)];
  k.status=()=>accounts[0].status;k.setStatus=s=>accounts[0].status=s;k.calls=()=>n;
  return k;
}
let a=authCtx([res(503),res(503),res(503)]);
assert.throws(()=>a.rsAccessTokenFor_('b'),e=>!e.rsAuth&&/try again/.test(e.message));
assert.equal(a.status(),'ok');assert.equal(a.calls(),3);
a=authCtx([res(400,{error:'invalid_grant'})]);
assert.throws(()=>a.rsAccessTokenFor_('b'),e=>e.rsAuth===true);assert.equal(a.status(),'reconnect');
a=authCtx([res(400,{error:'invalid_client'})]);
assert.throws(()=>a.rsAccessTokenFor_('b'),e=>!e.rsAuth);assert.equal(a.status(),'ok');
// 3. A wrongly marked account recovers when its refresh token still works.
a=authCtx([res(200,{access_token:'t'})]);a.setStatus('reconnect');a.rsRecheckReconnect_();assert.equal(a.status(),'ok');
a=authCtx([res(400,{error:'invalid_grant'})]);a.setStatus('reconnect');a.rsRecheckReconnect_();assert.equal(a.status(),'reconnect');

// 4. Label membership failures are skipped per contact, never fatal.
c=ctx();let modCalls=[];
c.rsModifyGroupMembers_=(t,g,add,rem)=>{modCalls.push(add.length);if(add.length>1)return res(400);return add[0]==='people/bad'?res(400):res(200);};
// First pass defers the failed slice (fresh contacts may not be visible yet).
let dir={queue:{add:{'contactGroups/x':['people/1','people/bad','people/3']},remove:{}},skipped:1};
assert.equal(c.rsFlushGroups_('t',dir),1);assert.deepEqual(modCalls,[3]);assert.equal(dir.deferred.length,3);
const gst={job:{counts:{}}};c.rsDeferGroups_(gst,'b',dir);assert.equal(gst.job.groupRetry.b.length,3);assert.equal(dir.deferred.length,0);
// End of apply: retried per account; only the bad member is skipped.
c.rsAccessTokenFor_=()=>'t';c.rsSaveState_=()=>{};modCalls=[];
c.rsRetryDeferredGroups_(gst);
assert.deepEqual(modCalls,[3,1,1,1]);assert.equal(gst.job.counts.groupSkipped,1);assert.deepEqual(Object.keys(gst.job.groupRetry),[]);
c.rsModifyGroupMembers_=()=>res(401);
assert.throws(()=>c.rsFlushGroups_('t',{queue:{add:{'contactGroups/x':['people/1']},remove:{}}}),e=>e.rsAuth);

// 5. A rejected create batch falls back to one at a time and skips only the bad contact.
c=ctx();
c.rsSaveState_=()=>{};c.rsAppendSheet_=()=>{};c.rsAccountById_=()=>({email:''});c.rsLoadSettings_=()=>({region:'US'});
c.rsHistoryRow_=(s,acc,op,kind)=>kind;
let batchCalls=[];
c.rsBatchCreatePeople_=(t,people)=>{batchCalls.push(people.length);if(people.length>1)return res(400);
  const bad=JSON.stringify(people[0]).indexOf('rs_bad')>=0;return bad?res(400):res(200,{createdPeople:[{httpStatusCode:200,person:{resourceName:'people/n'+batchCalls.length,metadata:{sources:[]}}}]});};
c.rsModifyGroupMembers_=()=>res(200);
const st={job:{created:{},counts:{}}};
const op=id=>({op:'create',accountId:'b',linkId:id,desired:Object.assign(c.rsEmptySubstance(),{names:{givenName:'X',familyName:id}})});
c.rsApplyCreates_(st,'t',{info:{},ensure:()=>null},[op('rs_ok1'),op('rs_bad'),op('rs_ok2')]);
assert.deepEqual(batchCalls,[3,1,1,1]);assert.equal(st.job.counts.contactSkipped,1);
assert.ok(st.job.failedCreates.rs_bad.b);assert.ok(st.job.created.rs_ok1.b&&st.job.created.rs_ok2.b);
c.rsBatchCreatePeople_=()=>res(503);
assert.throws(()=>c.rsApplyCreates_({job:{created:{},counts:{}}},'t',{info:{}},[op('rs_z')]),/try again/);
// 7. The failed create is dropped from the link at commit.
const dropped=c.rsDropFailedCreates_({rs_bad:{members:{a:{resourceName:'people/1'},b:{resourceName:''}}}},{rs_bad:{b:true}});
assert.ok(dropped.rs_bad.members.a&&!dropped.rs_bad.members.b);

// 6. Run errors: non-sign-in errors back off and resume; sign-in errors wait.
c=ctx();let saved=null,armed=[];
const run={job:{phase:'apply',failures:0,counts:{}}};
c.rsLoadState_=()=>run;c.rsSaveState_=x=>saved=x;c.rsPublishProgress_=()=>{};c.rsProgressSet_=()=>{};
c.rsEnsureResumeTrigger_=d=>armed.push(d||60000);
for(let i=0;i<3;i++)c.rsRecordRunError_(new Error('boom'),'resume');
assert.equal(run.job.phase,'error');assert.equal(run.job.resumePhase,'apply');assert.equal(run.job.authError,false);
assert.deepEqual(armed.slice(0,2),[60000,60000]);assert.ok(armed[2]>=15*60*1000-1000);
assert.equal(c.rsMaybeAutoResume_(run),false);
run.job.erroredAt=new Date(Date.now()-16*60*1000).toISOString();
assert.equal(c.rsMaybeAutoResume_(run),true);assert.equal(run.job.phase,'apply');assert.equal(run.job.autoResumes,1);
run.job={phase:'error',resumePhase:'apply',autoResumes:4,erroredAt:new Date(0).toISOString()};
assert.equal(c.rsAutoResumeDelay_(run.job),-1);
const authRun={job:{phase:'apply',failures:0,counts:{}}};c.rsLoadState_=()=>authRun;armed=[];
c.rsRecordRunError_(c.rsAuthError_('Reconnect'),'resume');
assert.equal(authRun.job.phase,'error');assert.equal(authRun.job.authError,true);assert.equal(authRun.job.resumePhase,'apply');assert.deepEqual(armed,[]);
c.rsResumeAfterError_(authRun);assert.equal(authRun.job.phase,'apply');assert.equal(authRun.job.authError,false);

// 8. A failed label list fails the slice instead of looking like labels were removed.
c=ctx();c.rsFetch_=()=>res(500);c.rsAccessTokenFor_=()=>'t';
assert.throws(()=>c.rsLoadGroupInfo_(['a']),/labels/);

// 9. Contact reads: 401 retries with a fresh token, then marks; other errors throw without marking.
function fetchCtx(responses){
  const k=ctx();let marks=[],drops=0,n=0;
  k.rsAccountById_=()=>({email:'b@example.test'});k.rsAccessTokenFor_=()=>'t';k.rsDropAccessToken_=()=>drops++;
  k.rsListConnectionPage_=()=>responses[Math.min(n++,responses.length-1)];k.rsMarkStatus_=(id,s)=>marks.push(s);
  k.rsSaveState_=()=>{};k.rsDriveCreateJson_=()=>'f';
  k.out=()=>({marks,drops,n});return k;
}
const fstate=()=>({syncTokens:{},baselined:{},job:{phase:'backup_fetch',counts:{},pendingTokens:{},cursor:{accountIndex:0,accountIds:['b'],pages:{},counts:{},fullReconcile:{}}}});
let f=fetchCtx([res(401),res(401)]);let fs1=fstate();
assert.equal(f.rsFetchSlice_(fs1,Date.now(),60000),'pause');
assert.deepEqual(f.out().marks,['reconnect']);assert.equal(f.out().drops,1);assert.equal(fs1.job.resumePhase,'backup_fetch');assert.equal(fs1.job.phase,'error');
f=fetchCtx([res(401),res(200,{connections:[]})]);fs1=fstate();
assert.equal(f.rsFetchSlice_(fs1,Date.now(),60000),'continue');assert.deepEqual(f.out().marks,[]);
f=fetchCtx([res(500)]);fs1=fstate();
assert.throws(()=>f.rsFetchSlice_(fs1,Date.now(),60000),/try again/);assert.deepEqual(f.out().marks,[]);assert.equal(fs1.job.phase,'backup_fetch');

// 10. (0.3.22: calendar sync removed.)

// 11. Expired tokens are a full re-read. The Runs kind must say so, and the read must not send the token.
c=ctx();
const readLog=[];
c.rsLog_=(event,fields)=>readLog.push({event:event,fields:fields||{}});
c.rsOkAccounts_=()=>[{accountId:'a',status:'ok'},{accountId:'b',status:'ok'}];
const delta={syncTokens:{},baselined:{a:true,b:true},job:{phase:'ready'}};
c.rsBeginDelta_(delta);
assert.equal(delta.job.mode,'full re-read');
assert.equal(delta.job.phase,'delta_fetch');
let sent='unset';
c.rsAccountById_=()=>({email:'b@example.test'});
c.rsAccessTokenFor_=()=>'t';
c.rsListConnectionPage_=(token,page,sync)=>{sent=sync;return res(200,{connections:[{resourceName:'people/1'}],nextSyncToken:'fresh'});};
c.rsSaveState_=()=>{};c.rsDriveCreateJson_=()=>'file';
const readState={syncTokens:{},baselined:{b:true},links:{},job:{phase:'delta_fetch',mode:'incremental',pendingTokens:{},counts:{},cursor:{accountIndex:0,accountIds:['b'],pageToken:'',pages:{},counts:{},fullReconcile:{}}}};
assert.equal(c.rsFetchSlice_(readState,Date.now(),60000),'continue');
assert.equal(sent,'');
assert.equal(readState.job.mode,'full re-read');
assert.ok(readLog.some(entry=>entry.event==='read-mode'&&entry.fields.full===1));
sent='unset';readLog.length=0;
readState.syncTokens={b:{token:'tok'}};
readState.job.mode='incremental';
readState.job.cursor={accountIndex:0,accountIds:['b'],pageToken:'',pages:{},counts:{},fullReconcile:{}};
assert.equal(c.rsFetchSlice_(readState,Date.now(),60000),'continue');
assert.equal(sent,'tok');
assert.equal(readState.job.mode,'incremental');
assert.ok(readLog.some(entry=>entry.event==='read-mode'&&entry.fields.full===0));
const expired=res(400,{error:{status:'EXPIRED_SYNC_TOKEN',message:'expired'}});
c.rsListConnectionPage_=()=>expired;
readState.job.cursor.accountIndex=0;
readState.job.cursor.pageToken='';
readState.job.cursor.pages={};
readState.job.cursor.fullReconcile={};
assert.equal(c.rsFetchSlice_(readState,Date.now(),60000),'continue');
assert.equal(readState.job.mode,'full re-read');
assert.equal(readState.syncTokens.b,undefined);
const after={job:{mode:'full re-read',phase:'apply',linksFileId:'',pendingDeletesFileId:''},links:{}};
assert.equal(c.rsAfterApply_(after),'continue');
assert.equal(after.job.phase,'commit_token');
const first={job:{mode:'first',phase:'apply',linksFileId:'',pendingDeletesFileId:''},links:{}};
c.rsAfterApply_(first);
assert.equal(first.job.phase,'mint_token');
const doneLog=[];
c.rsLog_=(event,fields)=>doneLog.push({event:event,fields:fields||{}});
c.rsSheetId_=()=>'';
const finished={job:{runId:'run',startedAt:'t',mode:'full re-read',counts:{create:1,fill:2,update:3,trash:4},cursor:{fullReconcile:{a:true,b:true}},lastError:''}};
c.rsFinishRun_(finished,'done');
assert.ok(doneLog.some(entry=>entry.event==='run-complete'&&entry.fields.kind==='full re-read'&&entry.fields.create===1&&entry.fields.trash===4&&entry.fields.full===2));

// 12. Progress follows saved state. A calendar key left by 0.3.21 is ignored.
const minting=c.rsProgressSnapshot_({calendar:{enabled:true,job:{phase:'c_mint',message:'Finishing calendar sync.',counts:{done:2,total:2}}},job:{phase:'ready',counts:{}}});
assert.equal(minting.status,'idle');
assert.equal(minting.phase,'ready');
const settled=c.rsClientProgress_({calendar:{enabled:true,job:{phase:'idle',message:'',counts:{}}},job:{phase:'ready',counts:{}}});
assert.equal(settled.status,'idle');
assert.equal(settled.calendarBusy,undefined);
assert.equal(settled.phase,'ready');

// 13. An incremental batch that only contains the survivor still learns the identical card is gone.
c=ctx();
c.rsAccessTokenFor_=()=>'t';
c.rsBatchGetPresence_=()=>({'people/drop':'deleted'});
c.rsLog_=()=>{};
const probeLinks={
 rs_keep:{members:{a:{resourceName:'people/keep',snapshot:{emails:[{key:'pat@example.com',value:'pat@example.com'}],phones:[{key:'13015550140',value:'301-555-0140'}]}}}},
 rs_drop:{members:{a:{resourceName:'people/drop',snapshot:{emails:[{key:'pat@example.com',value:'pat@example.com'}],phones:[{key:'13015550140',value:'301-555-0140'}]}},b:{resourceName:'people/drop-b',snapshot:{}}}},
};
const survivorPerson={resourceName:'people/keep',emailAddresses:[{value:'pat@example.com'}],phoneNumbers:[{value:'301-555-0140'}],names:[{givenName:'Pat',familyName:'Example'}],metadata:{sources:[{type:'CONTACT',etag:'e',updateTime:'2026-08-01T00:00:00Z'}]}};
const confirmed=c.rsConfirmMergeAbsences_(probeLinks,[{accountId:'a',person:survivorPerson}],'US');
assert.equal(confirmed.length,2);
assert.equal(confirmed[1].deleted,true);
assert.equal(confirmed[1].resourceName,'people/drop');
c.rsBatchGetPresence_=()=>({'people/drop':'live'});
const stillThere=c.rsConfirmMergeAbsences_(probeLinks,[{accountId:'a',person:survivorPerson}],'US');
assert.equal(stillThere.length,1);
const presence=ctx();
presence.rsFetch_=()=>res(200,{responses:[{httpStatusCode:404},{httpStatusCode:200,person:{resourceName:'people/live'}}]});
assert.deepEqual(presence.rsBatchGetPresence_('t',['people/gone','people/live']),{'people/gone':'deleted','people/live':'live'});
presence.rsFetch_=()=>res(200,{responses:[]});
assert.equal(presence.rsBatchGetPresence_('t',['people/x'])['people/x'],'unknown');

// 14. Revoke is invisible while a cached access token still works. A run refreshes first.
{
  const k=ctx();
  const accounts=[
    {accountId:'b',email:'b@example.test',role:'secondary',status:'ok'},
    {accountId:'c',email:'c@example.test',role:'secondary',status:'ok'},
    {accountId:'primary',email:'owner@example.test',role:'primary',status:'ok'},
  ];
  const cache={rs_at_b:'cached-b',rs_at_c:'cached-c'};
  const props={rs_refresh_b:'rb',rs_refresh_c:'rc'};
  let posts=0;
  k.CacheService={getUserCache:()=>({get:x=>cache[x]||null,put:(x,v)=>{cache[x]=v;},remove:x=>{delete cache[x];}})};
  k.rsLoadAccounts_=()=>accounts;
  k.rsSaveAccounts_=list=>{const copy=list.slice();accounts.splice(0,accounts.length);copy.forEach(item=>accounts.push(item));};
  k.rsUserProps_=()=>({getProperty:x=>props[x]||null,setProperty:(x,v)=>{props[x]=v;}});
  k.rsClientCreds_=()=>({ok:true,id:'i',secret:'s'});
  k.rsFetch_=()=>res(200,{sub:'2',scope:'https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/userinfo.email'});
  k.rsFormPost_=()=>{posts++;return posts===1?res(400,{error:'invalid_grant'}):res(200,{access_token:'fresh-c'});};
  assert.equal(k.rsAccessTokenFor_('b'),'cached-b');
  assert.equal(posts,0);
  assert.deepEqual(k.rsRefreshSecondaryGrants_(),['b@example.test']);
  assert.equal(accounts.find(item=>item.accountId==='b').status,'reconnect');
  assert.equal(accounts.find(item=>item.accountId==='c').status,'ok');
  assert.equal(posts,2);
  assert.equal(cache.rs_at_b,undefined);
  assert.equal(cache.rs_at_c,'fresh-c');
  posts=0;
  k.rsFormPost_=()=>{posts++;return res(503);};
  const outage={accountId:'b',email:'b@example.test',role:'secondary',status:'ok'};
  k.rsLoadAccounts_=()=>[outage];
  assert.throws(()=>k.rsRefreshSecondaryGrants_(),/try again/);
  assert.equal(outage.status,'ok');
  assert.equal(posts,3);
}
{
  const run=ctx();
  const state={job:{phase:'ready',counts:{}},approvedAt:'x'};
  let deltas=0;
  run.rsLoadState_=()=>state;
  run.rsRefreshSecondaryGrants_=()=>['a@example.test'];
  run.rsBeginDelta_=()=>{deltas++;};
  run.rsSaveState_=()=>{};
  run.rsPublishProgress_=()=>{};
  run.rsNotifyFailureOnce_=()=>{};
  const stopped=run.rsRunLocked_(60000);
  assert.equal(deltas,0);
  assert.equal(stopped.job.phase,'error');
  assert.equal(stopped.job.authError,true);
  assert.match(stopped.job.lastError,/a@example.test/);
  const view=run.rsProgressSnapshot_(state);
  assert.equal(view.status,'error');
  assert.equal(view.message,'Reconnect a@example.test.');
}

// 15. A successful reconnect or a later good read clears the stored reconnect notice.
{
  const k=ctx();
  const healed={approvedAt:'2026-11-06T00:00:00Z',job:{phase:'error',authError:true,lastError:'Reconnect a@example.test.',resumePhase:'',failures:2,erroredAt:'t',autoResumes:1}};
  k.rsLoadAccounts_=()=>[{accountId:'b',role:'secondary',status:'ok',email:'a@example.test'}];
  assert.equal(k.rsClearAuthStopIfHealed_(healed),true);
  assert.equal(healed.job.phase,'ready');
  assert.equal(healed.job.authError,false);
  assert.equal(healed.job.lastError,'');
  const mid={approvedAt:'2026-11-06T00:00:00Z',job:{phase:'error',authError:true,lastError:'Reconnect a@example.test.',resumePhase:'delta_fetch',failures:1}};
  assert.equal(k.rsClearAuthStopIfHealed_(mid),true);
  assert.equal(mid.job.phase,'delta_fetch');
  assert.equal(mid.job.lastError,'');
  const blocked={approvedAt:'x',job:{phase:'error',authError:true,lastError:'Reconnect a@example.test.',resumePhase:'delta_fetch'}};
  k.rsLoadAccounts_=()=>[{status:'reconnect',role:'secondary'}];
  assert.equal(k.rsClearAuthStopIfHealed_(blocked),false);
  assert.equal(blocked.job.phase,'error');
  assert.equal(blocked.job.lastError,'Reconnect a@example.test.');
  const plain={job:{phase:'error',authError:false,lastError:'Google did not answer.'}};
  k.rsLoadAccounts_=()=>[{status:'ok'}];
  assert.equal(k.rsClearAuthStopIfHealed_(plain),false);
  assert.equal(plain.job.lastError,'Google did not answer.');
  assert(/rsClearAuthStopIfHealed_\(syncState\)/.test(fs.readFileSync(__dirname+'/../src/Auth.js','utf8')));
  c.RS_ENTRY_DEPTH_ = 0;
  c.PropertiesService = { getScriptProperties: () => ({ getProperty: (key) => key === "RS_CLIENT_SECRET" ? "super-secret" : "client" }) };
  assert.equal(c.rsClientCreds_().secret, "");
  c.RS_ENTRY_DEPTH_ = 1;
  assert.equal(c.rsClientCreds_().secret, "super-secret");
}
console.log('ok');
