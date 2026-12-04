import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import fs from 'node:fs';import ts from 'typescript';
import {createHmac} from 'node:crypto';
import http from 'node:http';import https from 'node:https';import net from 'node:net';
const deny=()=>{throw Error('real_network_forbidden');};globalThis.fetch=http.request=http.get=https.request=https.get=net.Socket.prototype.connect=deny;
registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith('@/')) specifier=new URL('../'+specifier.slice(2),import.meta.url).href;
  try{return next(specifier,context);}catch(error){
    if(specifier.startsWith('.')||specifier.startsWith('file:')){
      for(const ext of ['.ts','.tsx']){
        const url=new URL(specifier+ext,context.parentURL);
        if(fs.existsSync(url))return next(url.href,context);
      }
    }
    throw error;
  }},
 load(url,context,next){if(url.endsWith('.module.css'))return{format:'module',source:'export default {}',shortCircuit:true};if(url.startsWith('file:')&&url.endsWith('.json'))return{format:'module',source:'export default '+fs.readFileSync(new URL(url),'utf8'),shortCircuit:true};if(url.startsWith('file:')&&/\.tsx?$/.test(url))return{format:'module',source:ts.transpileModule(fs.readFileSync(new URL(url),'utf8'),{fileName:new URL(url).pathname,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText,shortCircuit:true};return next(url,context);}});
const {workerGrantRequest}=await import('../app/lib/pc-worker/handler.ts');
const {issueWorkerGrant}=await import('../app/lib/pc-worker/grants.ts');
const {PcWorkerClient}=await import('../app/lib/pc-worker/client.ts');
const {workerCommand,workerStatus,workerGrantInput,workerCatalogId,workerCatalog,pcWorkerSchema,workerHello}=await import('../app/lib/pc-worker/contracts.ts');
const {AdminAccessError}=await import('../app/lib/auth/admin-policy.ts');
const origin='http://127.0.0.1:3295',key='synthetic-only-credential-aaaaaaaaaaaaaaaaaaaaaaaa';
const actor='00000000-0000-4000-8000-000000000001';
const hello={schema:pcWorkerSchema,instance:'10000000-0000-4000-8000-000000000001',challenge:'20000000-0000-4000-8000-000000000001',project:'a'.repeat(20),catalog:workerCatalogId};
const cmd={source:'all',kind:'ai',limit:1};let serial=2;
const id=()=>`30000000-0000-4000-8000-${String(serial++).padStart(12,'0')}`;
const input=(action='connect')=>({action,hello,requestId:id(),command:action==='connect'?null:cmd});
const req=(body,extra={})=>new Request(origin+'/api/admin/pc-worker',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...extra},body:typeof body==='string'?body:JSON.stringify(body)});
let passed=0;async function test(name,fn){await fn();passed++;console.log('PASS '+name);}
for(const [code,status] of [['signed_out',401],['forbidden',403],['auth_unavailable',503],['configuration_error',503]])await test('authorization before capability: '+code,async()=>{
 let issued=0;const response=await workerGrantRequest(req(input()),{authorize:async()=>{throw new AdminAccessError(code);},issue:()=>{issued++;return'bad';}});
 assert.equal(response.status,status);assert.equal(issued,0);assert.match(response.headers.get('Cache-Control'),/no-store/);
});
const deps={authorize:async()=>({userId:actor}),issue:(v,a,o)=>issueWorkerGrant(v,a,o,{project:hello.project,key},1000000)};
await test('bounded, domain-separated grant never contains the server credential',async()=>{
 const body=input('run'),response=await workerGrantRequest(req(body),deps),data=await response.json();assert.equal(response.status,200);
 const [prefix,payload,mac]=data.ticket.split('.');assert.equal(prefix,'pcw1');const claims=JSON.parse(Buffer.from(payload,'base64url'));assert.equal(claims.exp-claims.iat,60);assert.deepEqual(claims.command,cmd);assert.equal(claims.actor,actor);assert.equal(claims.origin,origin);
 const derived=createHmac('sha256',key).update('machimoa.pc-worker.capability.v1').digest();assert.equal(mac,createHmac('sha256',derived).update(payload).digest('base64url'));assert(!data.ticket.includes(key));assert(!JSON.stringify(claims).includes(key));
});
await test('wrong Origin, oversized or invalid body, extra fields and unsupported commands are rejected',async()=>{
 for(const body of ['{', 'x'.repeat(4200), {...input(),shell:'do-not-run'}, {...input('run'),command:{...cmd,source:'invented'}},{...input('run'),command:{...cmd,limit:26}},{...input('run'),command:{...cmd,kind:'publish'}},{...input('run'),command:{...cmd,kind:'collect',limit:2}}]){
  assert.equal((await workerGrantRequest(req(body),deps)).status,422);
 }
 assert.equal((await workerGrantRequest(req(input(),{Origin:'https://attacker.invalid'}),deps)).status,403);
 assert.equal((await workerGrantRequest(new Request(origin+'/api/admin/pc-worker'),deps)).status,405);
 assert.throws(()=>issueWorkerGrant(workerGrantInput(input()),actor,origin,{project:'b'.repeat(20),key}));
});
function fixture({unknown=false,denied=false,invalid=false,terminalUnknown=false}={}){
 let reported;
 let view,calls=[],run=null,collect=0,ai=0,completed=false;const token='synthetic_local_connection_aaaaaaaaaa';
 const transport=async(url,options={})=>{
  calls.push({url,method:options.method,body:options.body});const body=options.body?JSON.parse(options.body):null;
  if(url.startsWith('/'))return workerGrantRequest(req(body),{...deps,authorize:async()=>{if(denied&&body.action==='run')throw new AdminAccessError('signed_out');return{userId:actor};}});
  if(url.endsWith('/hello'))return Response.json(hello);
  if(url.endsWith('/connect'))return Response.json({token,instance:hello.instance});
  if(options.headers?.Authorization!==`Bearer ${token}`)throw Error('missing_local_auth');
  if(url.endsWith('/run')){
   const c=JSON.parse(Buffer.from(body.ticket.split('.')[1],'base64url'));run={requestId:c.requestId,command:c.command,state:'running',code:'',counts:{}};
   if(run.command.kind==='collect')collect++;else ai++;
   if(unknown)throw Error('response_unknown_with_secret_do_not_echo');
   if(invalid)return Response.json({unverified:true});
  }
  if(run&&reported)return Response.json({busy:reported.state==='running',run:{...run,...reported}});
  return Response.json({busy:!!run&&(!completed||terminalUnknown),run:run?{...run,state:completed?terminalUnknown?'unknown':'completed':'running',counts:completed&&!terminalUnknown?{completed:1}:{}}:null});
 };
 const client=new PcWorkerClient(s=>{view=s;},transport,id);
 return{client,calls,get view(){return view;},get collect(){return collect;},get ai(){return ai;},finish(){completed=true;},report(next){reported=next;}};
}
await test('connect and status do not execute; each source/kind uses one explicit request',async()=>{
 for(const {source,kind} of [...workerCatalog.map(row=>({source:row.id,kind:'collect'})),{source:'all',kind:'collect'},{source:'all',kind:'ai'}]){
  const f=fixture();assert.equal(f.calls.length,0);await f.client.connect();assert.equal(f.collect+f.ai,0);assert.equal(f.view.connection,'ready');
  await f.client.run({source,kind,limit:1});assert.equal(f.collect+f.ai,1);assert.equal(f.view.run.command.source,source);assert.equal(f.view.run.command.kind,kind);assert.equal(f.view.run.state,'running');
  await f.client.run({source,kind,limit:1});assert.equal(f.collect+f.ai,1);f.finish();await f.client.refresh();assert.equal(f.view.run.state,'completed');assert.equal(f.collect+f.ai,1);
 }
});
await test('concurrent clicks start once and a known collection result never starts AI',async()=>{
 const f=fixture();await f.client.connect();await Promise.all([f.client.run({...cmd,kind:'collect'}),f.client.run(cmd)]);assert.equal(f.collect,1);assert.equal(f.ai,0);
 f.finish();await f.client.refresh();assert.equal(f.ai,0);
});
await test('unknown write response blocks another run and is reconciled using reads of the exact request',async()=>{
 const f=fixture({unknown:true});await f.client.connect();await f.client.run(cmd);assert(f.view.unknown);assert(!JSON.stringify(f.view).includes('secret'));await f.client.run(cmd);assert.equal(f.ai,1);
 f.finish();await f.client.refresh();assert.equal(f.view.run.state,'completed');assert.equal(f.view.unknown,false);assert(f.calls.at(-1).url.includes('?requestId='));assert.equal(f.ai,1);
});
await test('invalid success response is not completion and cannot cause automatic retransmission',async()=>{
 const f=fixture({invalid:true});await f.client.connect();await f.client.run(cmd);assert(f.view.unknown);await f.client.run(cmd);assert.equal(f.ai,1);assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,1);
});
await test('a confirmed unknown worker result stays blocked after reads and reconnects',async()=>{
 const f=fixture({terminalUnknown:true});await f.client.connect();await f.client.run(cmd);f.finish();await f.client.refresh();
 assert.equal(f.view.run.state,'unknown');assert.equal(f.view.unknown,true);await f.client.connect();assert.equal(f.view.unknown,true);
 await f.client.run(cmd);assert.equal(f.ai,1);assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,1);
});
await test('expired admin session prevents the local run even with an existing connection',async()=>{
 const f=fixture({denied:true});await f.client.connect();await f.client.run(cmd);assert.equal(f.view.error,'signed_out');assert.equal(f.ai,0);assert.equal(f.view.unknown,false);
});
await test('status projection rejects unsafe values instead of displaying raw data',()=>{
 for(const data of [{busy:true,run:{}},{busy:1,run:null},{busy:false,run:{requestId:id(),command:cmd,state:'completed',code:'',counts:{key:'secret'}}}])assert.throws(()=>workerStatus(data));
 assert.throws(()=>workerCommand({...cmd,filename:'arbitrary.py'}));
 assert.throws(()=>workerCommand({...cmd,source:['seoul_reservation']}));
});
await test('one catalog drives collection selection, all scope and matching PC versions',()=>{
 assert.deepEqual(workerCatalog,JSON.parse(fs.readFileSync(new URL('../app/lib/pc-worker/sources.json',import.meta.url),'utf8')));
 for(const row of workerCatalog){assert.equal(workerCommand({source:row.id,kind:'collect',limit:1}).source,row.id);assert.throws(()=>workerCommand({...cmd,source:row.id}));}
 assert.equal(workerCommand({...cmd,kind:'collect'}).source,'all');assert.throws(()=>workerHello({...hello,catalog:'older_catalog'}));
 assert.throws(()=>workerStatus({busy:false,run:{requestId:id(),command:cmd,state:'completed',code:'',counts:{},sourceResults:[{source:'unregistered',state:'completed',code:'',counts:{}}]}}));
});
await test('collection results render confirmed saves per source and never total an uncertain run',async()=>{
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {createElement}=await import('react');
 const {RunResult}=await import('../app/components/admin/PcWorkerPanel.tsx');
 const rows=workerCatalog.map(({id:source},i)=>({source,state:'completed',code:'completed',counts:{new_saved:[19,1,0][i]}}));
 const run={requestId:id(),command:{...cmd,kind:'collect'},state:'completed',code:'completed',
   counts:{selected_sources:3,completed_sources:3,unprocessed_sources:0,new_saved:20},sourceResults:rows};
 const render=(run)=>renderToStaticMarkup(createElement(RunResult,{run:workerStatus({busy:run.state==='unknown',run}).run}));
 const html=render(run);
 assert.match(html, /<summary[^>]*>수집 완료 · 신규 20건 · 상세 보기<\/summary>/);
 assert.ok(!html.includes('<details open'));
 assert.match(render({...run,state:'partial'}),/수집 실패 포함 · 수집원별 상세 확인/);
 assert.match(render({...run,counts:{...run.counts,unprocessed_sources:1}}),/미처리 항목 있음/);
 assert.match(render({...run,state:'stopped'}),/수집 중단/);
 assert.ok(html.includes('전체 수집원 · 완료'));
 assert.ok(html.includes('신규 저장 20건'));
 for(const [i,{label}] of workerCatalog.entries())assert.ok(html.includes(label+' · 완료</p><ul') &&
   html.slice(html.indexOf(label+' · 완료')).split('</ul>')[0].includes('신규 저장 '+[19,1,0][i]+'건'));
 const unknown=render({...run,state:'unknown',code:'state_unknown',
   counts:{selected_sources:3,completed_sources:1,unprocessed_sources:1,new_saved:19},
   sourceResults:[rows[0],{...rows[1],state:'unknown',code:'state_unknown',counts:{}}]});
 assert.match(unknown, /수집 결과 불명 · 미처리 항목 있음 · 최신 실행 상태 확인/);
 assert.ok(unknown.includes('전체 수집원 · 결과 확인 필요'));
 assert.ok(unknown.includes('My서울+ · 결과 확인 필요'));
 assert.ok(unknown.includes('미처리 수집원 1개'));
 assert.equal(unknown.match(/신규 저장 19건/g)?.length,1);
 assert.ok(!unknown.includes('서울문화포털 · 완료'));
 const older=render({...run,counts:{...run.counts,new_saved:19},
   sourceResults:[rows[0],{...rows[1],counts:{new:3,processed:1}},rows[2]]});
 assert.equal(older.match(/신규 저장 19건/g)?.length,1);
});
await test('default browser fetch is called without the client object as its receiver',async()=>{
 const original=globalThis.fetch;let calls=0,view;
 globalThis.fetch=async function(){assert.equal(this,undefined);calls++;return Response.json(hello);};
 try{const client=new PcWorkerClient(next=>{view=next;});await client.connect();assert(calls>0);assert.equal(view.connection,'off');}
 finally{globalThis.fetch=original;}
});
await test('all AI scope is explicit and signed; numeric bounds and collection bounds remain',async()=>{
 const body={...input('run'),command:{...cmd,limit:'all'}};
 const response=await workerGrantRequest(req(body),deps);assert.equal(response.status,200);
 const ticket=(await response.json()).ticket;assert.equal(JSON.parse(Buffer.from(ticket.split('.')[1],'base64url')).command.limit,'all');
 for(const limit of ['ALL','25','',0,-1,26,true,null])assert.throws(()=>workerCommand({...cmd,limit}));
 assert.throws(()=>workerCommand({source:'all',kind:'collect',limit:'all'}));
 const f=fixture({unknown:true});await f.client.connect();await f.client.run({...cmd,limit:'all'});await f.client.run({...cmd,limit:'all'});
 assert.equal(f.ai,1);assert.equal(f.view.unknown,true);f.finish();await f.client.refresh();assert.equal(f.view.run.command.limit,'all');assert.equal(f.ai,1);
});
await test('confirmed, ambiguous and last-item reports render through the real status parser',async()=>{
 const {renderToStaticMarkup}=await import('react-dom/server'), {createElement}=await import('react');
 const {RunFailures}=await import('../app/components/admin/RunFailures.tsx');
 const detail={stage:'japanese_validation',code:'ai_schema_error',rule:'schedule_times',reason:'missing',
   location:{field:'content_ja'},expected:[[600,690]],actual:[[600,750]]};
 const row={source:'myseoul_program',sourceItemId:id(),sequence:1,detail,terminationConfirmed:true,flow:'continued',stopStage:null};
 const base={requestId:id(),command:{...cmd,limit:'all'},state:'partial',code:'worker_failed',counts:{}};
 function render(run){return renderToStaticMarkup(createElement(RunFailures,{run:workerStatus({busy:false,run}).run}));}
 const normal=render({...base,failures:[row]});
 for(const value of ['일본어 본문 검증','기준값 10:00–11:30 / 검사값 10:00–12:30','정식 실패 저장 확인','다음 항목 처리 진행'])assert.ok(normal.includes(value));
 const stopped=render({...base,code:'state_unknown',state:'unknown',failures:[{...row,flow:'stopped',stopStage:'failure_termination',terminationConfirmed:false}]});
 assert.ok(stopped.includes('정식 실패 저장 결과를 확인할 수 없어'));assert.ok(!stopped.includes('다음 항목 처리 진행'));
 assert.ok(render({...base,failures:[{...row,flow:'last'}]}).includes('마지막 항목'));
 assert.throws(()=>render({...base,failures:[{...row,detail:{...detail,actual:'private content'}}]}));
 assert.equal(render(base),'');
});
await test('AI progress uses confirmed outcomes from status reads and review navigation never sends a command',async()=>{
 const {AiRunProgress}=await import('../app/components/admin/AiRunProgress.tsx');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {Children,isValidElement}=await import('react');
 const f=fixture();
 let navigations=0;
 function panel(disabled=false){return AiRunProgress({run:f.view.run,awaiting:false,uncertain:f.view.unknown,disabled,onReviewCandidates:()=>navigations++});}
 async function report(state,counts){f.report({state,counts});await f.client.refresh();return renderToStaticMarkup(panel());}
 await f.client.connect();
 assert.equal(panel(),null);
 await f.client.run({...cmd,limit:'all'});
 assert.match(renderToStaticMarkup(panel()),/실행 대상 확인 중/);
 let html=await report('running',{selected:21,completed:4,confirmed_failed:1,unavailable_skipped:1,processed_items:7});
 for(const s of ['AI 처리 중','aria-valuenow="6"','aria-valuemax="21"','정식 실패 1건','건너뜀 1건'])assert.ok(html.includes(s));
 assert.doesNotMatch(html,/후보 검토로 이동|처리 중단/);
 html=await report('unknown',{selected:21,completed:4,confirmed_failed:1,unavailable_skipped:1,state_unknown:1,unprocessed:14,processed_items:7});
 for(const s of ['AI 처리 중단 · 결과 확인 필요','aria-valuenow="6"','미처리 14건','결과 불명 1건'])assert.ok(html.includes(s));
 assert.doesNotMatch(html,/ai-run-indeterminate|후보 검토로 이동/);
 assert.match(await report('running',{selected:1,completed:0}),/ai-run-indeterminate/);
 assert.doesNotMatch(renderToStaticMarkup(panel()),/aria-valuenow=/);
 html=await report('completed',{selected:1,completed:1});
 assert.match(html,/aria-valuenow="1"/);assert.match(html,/width:100%/);
 html=await report('partial',{selected:21,completed:20,confirmed_failed:1});
 for(const s of ['AI 처리 완료','aria-valuenow="21"','AI 결과 후보 검토로 이동'])assert.ok(html.includes(s));
 const nav=(disabled)=>Children.toArray(panel(disabled).props.children).find(child=>isValidElement(child)&&child.type==='button');
 assert.equal(nav(true).props.disabled,true);
 nav(false).props.onClick();assert.equal(navigations,1);assert.equal(f.ai,1);
 html=await report('completed',{selected:0,completed:0});assert.match(html,/실행 가능한 항목 없음/);assert.doesNotMatch(html,/progressbar|후보 검토로 이동/);
 html=await report('stopped',{selected:21,completed:5,failed:1,confirmed_failed:0,unprocessed:15});
 assert.match(html,/AI 처리 중단/);assert.match(html,/aria-valuenow="5"/);assert.doesNotMatch(html,/ai-run-indeterminate/);
 const lost=fixture({unknown:true});await lost.client.connect();await lost.client.run(cmd);
 assert.equal(lost.view.awaitingRun.kind,'ai');assert.equal(lost.view.unknown,true);
 html=renderToStaticMarkup(AiRunProgress({awaiting:true,uncertain:true}));
 assert.match(html,/실행 상태 확인 필요/);assert.doesNotMatch(html,/ai-run-indeterminate|후보 검토로 이동/);
});
await test('show held and stopped diagnostics with no resume action',async()=>{
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {createElement}=await import('react');
 const {RunFailures}=await import('../app/components/admin/RunFailures.tsx');
 const f=fixture();await f.client.connect();await f.client.run({...cmd,limit:'all'});
 const row={source:'seoul_reservation',sourceItemId:id(),title:'합성 용산 전시',sequence:4,
  detail:{stage:'summary',code:'unknown',rule:'unknown',reason:'unknown'},stopStage:'summary',terminationConfirmed:false,
  flow:'stopped',response:{code:'stream_missing_completed',completedSeen:false}};
 f.report({state:'unknown',code:'state_unknown',counts:{selected:10,completed:3,state_unknown:1,unprocessed:6},failures:[row]});
 await f.client.refresh();const parent=f.view.run;
 const html=renderToStaticMarkup(createElement(RunFailures,{run:parent}));
 assert.match(html,/합성 용산 전시/);assert.match(html,/한국어 요약 응답/);assert.match(html,/완료 이벤트 없음/);assert.match(html,/미수신/);
 for(const [seen,label] of [[true,'수신'],[null,'미확인']]){
  const result=workerStatus({busy:true,run:{...parent,failures:[{...row,response:{code:'unknown',completedSeen:seen}}]}});
  assert.match(renderToStaticMarkup(createElement(RunFailures,{run:result.run})),new RegExp(label));
 }
 const transportRow={...row,response:{completedSeen:false,code:'plan_transport_unknown',transport:'connection_reset',httpStatus:502}};
 const transport=workerStatus({busy:true,run:{...parent,failures:[transportRow]}});
 const info=renderToStaticMarkup(createElement(RunFailures,{run:transport.run}));
 assert.match(info,/연결 끊김/);assert.match(info,/HTTP 502/);
 assert.throws(()=>workerStatus({busy:true,run:{...parent,failures:[{...row,response:{...row.response,transport:'raw-error'}}]}}));
 const held={...row,held:true,flow:'continued',stopStage:null};
 const confirmed=workerStatus({busy:false,run:{...parent,state:'partial',counts:{selected:10,completed:9,held:1},failures:[held]}});
 const holdHtml=renderToStaticMarkup(createElement(RunFailures,{run:confirmed.run}));
 assert.match(holdHtml,/보류 저장 확인/);assert.match(holdHtml,/다음 항목 처리 진행/);
 assert.doesNotMatch(holdHtml,/이어서 실행/);
 const {AiRunProgress}=await import('../app/components/admin/AiRunProgress.tsx');
 const progress=renderToStaticMarkup(AiRunProgress({run:confirmed.run,awaiting:false,uncertain:false}));
 assert.match(progress,/10 \/ 10건 확정/);assert.match(progress,/응답 보류 1건/);
 const storage=workerStatus({busy:false,run:{...parent,failures:[{...row,stopStage:'hold_storage'}]}});
 assert.match(renderToStaticMarkup(createElement(RunFailures,{run:storage.run})),/보류 저장 결과를 확인할 수 없어/);
 assert.throws(()=>workerCommand({...cmd,limit:'all',resumeOf:parent.requestId}));
 await f.client.run(cmd);assert.equal(f.ai,1);
});
console.log(JSON.stringify({passed,real_auth:0,real_ai:0,db:0,external_network:0}));
