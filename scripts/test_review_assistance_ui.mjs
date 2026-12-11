// Real admin workspace and review API handlers, synthetic records, isolated PC transport.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {checkManualRetry,checkMixedRetry,mixedRetryFixture} from './fixtures/manual-translation-retry-ui.mjs';
import {bundle,require,root} from './fixtures/review-workspace-bundle.mjs';
import {sculptureFixture} from './fixtures/culture_portal/sculpture.mjs';
import {portalExamples, checkPortalExamples} from './fixtures/portal-event-examples.mjs';
import {reviewExample,checkReviewExample} from './fixtures/quality-reading.mjs';
const {assistanceRequest}=await import('../app/lib/review/assistance-handler.ts');
const {DatabaseReviewStore}=await import('../app/lib/review/database-store.ts');
const {reviewDetail,listReviews}=await import('../app/lib/review/handlers.ts');
const {focusCandidates}=await import('./fixtures/candidate-review-focus.ts');
const festival=sculptureFixture(JSON.parse(await readFile(new URL('./fixtures/culture_portal/admin-synthetic.json',import.meta.url))));
const cls={id:festival.id,version:festival.version,revision:festival.revision,classificationVersion:0,category:'',facts:festival.facts,
 active:false,editable:true,ready:false,note:'',filters:null,reasons:[],sourceReasons:festival.reasons};
const target={id:festival.id,title:festival.source.title,source:festival.source.name};
const raw={source:target.source,classification:cls,body:festival.source.body,portal:festival.collectionReview,version:'d'.repeat(64)};
const workshop=focusCandidates()[1];workshop.version='a'.repeat(64);
Object.assign(workshop.content,{titleKo:'[합성] 크리스마스 힐링 워크숍',summaryKo:'트리를 만듭니다.',summaryJa:'ツリーを作ります。',contentKo:'## 대상\n정원 20명. 모집 인원 20명.'});
workshop.source.body='심리·정서 전문가 세미나와 트리 만들기. 정원 20명.';
const quality=[
 {kind:'fact',field:'summaryKo',section:'요약',before:workshop.content.summaryKo,after:'전문가 세미나에 참여하고 트리를 만듭니다.',quote:'심리·정서 전문가 세미나',reason:'세미나가 빠졌습니다.'},
 {kind:'fact',field:'summaryJa',section:'要約',before:workshop.content.summaryJa,after:'専門家によるセミナーに参加し、ツリーを作ります。',quote:'심리·정서 전문가 세미나',reason:'세미나가 빠졌습니다.'},
 {kind:'style',field:'contentKo',section:'대상',before:'정원 20명. 모집 인원 20명.',after:'정원 20명.',quote:'정원 20명',reason:'정원이 두 번 나옵니다.'}
];
let review=null,prepared=null,grant=null,run=null,started=0;
const json=Response.json;
const rpc={async rpc(name,args){
 let data;
 switch(name){
 case 'assistance_targets':data=[target];break;
 case 'assistance_fact_input':data=args.p_id===target.id?raw:null;break;
 case 'assistance_read':data=args.p_kind==='quality'?{started:true,result:quality}:review;break;
 case 'assistance_prepare':prepared=args;data=true;break;
 case 'admin_review_list':{
 const row=args.p_kind==='facts'?festival:workshop;
 data=args.p_offset?[]:[{id:row.id,title:row.content?.titleKo||row.source.title,sourceName:row.source.name,status:row.status,reasons:row.reasons||[]}];break;}
 case 'admin_review_detail':data=args.p_kind==='facts'?festival:workshop;break;
 case 'admin_myseoul_candidate_notice_input':return {data:null,error:{message:'unavailable'}};
 default:throw Error('UNEXPECTED WRITE OR READ '+name);
 }
 return {data,error:null};
}};
const deps={authorize:async()=>({userId:'synthetic-admin'}),client:()=>rpc,store:()=>new DatabaseReviewStore(rpc)};
const catalog=JSON.parse(await readFile(path.join(root,'app/lib/pc-worker/sources.json')));
const instance='22000000-0000-4000-8000-000000000002';
const css=(await require('postcss')([require('@tailwindcss/postcss')({base:root})]).process(await readFile(path.join(root,'app/globals.css'),'utf8'),{from:path.join(root,'app/globals.css')})).css;
const schedulePreview=process.argv.includes('--schedule-preview');
const retryPreview=process.argv.includes('--retry-preview');
const batchPreview=process.argv.includes('--candidate-batch-preview');
const patchPreview=process.argv.includes('--quality-patch-preview');
const qualityPreview=patchPreview||process.argv.includes('--quality-preview');
const safetyPreview=process.argv.includes('--safety-preview');
const readingPreview=process.argv.includes('--reading-preview');
const eventPreview=process.argv.includes('--portal-event-preview');
const eventFixture=(price=false)=>portalExamples(batchFixture(),JSON.parse(execFileSync('python',['-B',path.join(root,'scripts/test_portal_event_editorial.py'),'--preview',...(price?['--price']:[])],{encoding:'utf8'})));
const partialPreview=eventPreview||safetyPreview||readingPreview||process.argv.includes('--partial-preview');
const recheckPreview=partialPreview||process.argv.includes('--recheck-preview');
const editorialPreview=recheckPreview||process.argv.includes('--editorial-preview');
const previewPort=Number(process.env.EDITORIAL_PREVIEW_PORT||4563);
const origin=partialPreview?`http://127.0.0.1:${previewPort}`:recheckPreview?'http://127.0.0.1:4559':editorialPreview?'http://127.0.0.1:4556':batchPreview?'http://127.0.0.1:4551':patchPreview?'http://127.0.0.1:4541':qualityPreview?'http://127.0.0.1:4539':retryPreview?'http://127.0.0.1:4526':schedulePreview?'http://127.0.0.1:4512':'http://127.0.0.1:4432';
async function respond(u,method,body){
 const url=new URL(u,origin),p=url.pathname;
 const req=new Request(url,{method,headers:{origin,'Content-Type':'application/json'},...(method==='POST'?{body}:{})});
 if(p==='/')return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link href="/app.css" rel="stylesheet"><title>검토 보조 · 로컬 합성 자료</title><body><main class="mx-auto max-w-7xl p-4"><p>로컬 합성 자료 · 가짜 PC 연결</p><div id="root"></div></main><script src="/fixture.js"></script><script src="/bundle.js"></script></body></html>',{headers:{'content-type':'text/html; charset=utf-8'}});
 if(p==='/fixture.js')return new Response("const originalFetch=window.fetch.bind(window);window.fetch=(u,init)=>originalFetch(typeof u==='string'?u.replace(/^http:\\/\\/127\\.0\\.0\\.1:14621\\//,'/fixture-pc/'):u,init);",{headers:{'content-type':'text/javascript'}});
 if(p==='/bundle.js')return new Response(bundle,{headers:{'content-type':'text/javascript'}});
 if(p==='/app.css')return new Response(css,{headers:{'content-type':'text/css'}});
 if(p==='/api/admin/review-assistance'&&url.searchParams.get('kind')==='translation_retry')return json([]);
 if(p==='/api/admin/review-assistance')return assistanceRequest(req,deps);
 if(p==='/api/admin/review-classification/'+festival.id)return json({item:cls});
 if(p==='/api/admin/review')return listReviews(req,deps);
 if(p==='/api/admin/review/facts/'+festival.id)return reviewDetail(req,'facts',festival.id,deps);
 if(p==='/api/admin/review/candidates/'+workshop.id)return reviewDetail(req,'candidates',workshop.id,deps);
 if(p==='/api/admin/suitability')return json({report:null});
 if(p==='/api/admin/pc-worker'){grant=await req.json();return json({ticket:'local'});}
 if(p==='/fixture-pc/hello')return json({instance,challenge:instance,schema:'machimoa-pc-worker-v3',project:'a'.repeat(20),catalog:catalog.map(r=>[r.id,r.collector,r.ai].join(':')).join('|')});
 if(p==='/fixture-pc/connect')return json({instance,token:'x'.repeat(40)});
 if(p==='/fixture-pc/status')return json({busy:false,run});
 if(p==='/fixture-pc/run'){
 assert.equal(grant.command.kind,'fact_advice');assert.equal(grant.requestId,prepared.p_run);
 const input=prepared.p_items[0].input;assert.equal(input.category,'event');
 const field=input.fields.find(f=>f.key==='filter:topic');assert.ok(field.choices.includes('culture_arts'));
 const quote='초청 작가가 참여한 야외전시',where=Object.keys(input.sources).find(k=>input.sources[k].includes(quote));
 assert.ok(where);
 review={started:true,result:[{field:field.key,value:'culture_arts',where,quote,question:''}]};
 started++;run={requestId:grant.requestId,command:grant.command,state:'completed',code:'completed',counts:{completed:1},sourceResults:[]};
 return json({busy:false,run});}
 return json({code:'not_found'},{status:404});
}
// Fake PC and private save transport. Evidence comes from the worker validator.
function manualQualityFixture(){
 const candidate=structuredClone(workshop);
 candidate.source.name='seoul_culture_portal';
 candidate.content.titleKo='[합성] 서울광장 스케이트장';
 candidate.content.titleJa='ソウル広場スケートリンク';
 candidate.source.body='스케이트장 운영: 10:00~21:30 (금,토 ~24:30)';
 Object.assign(candidate.content,{summaryKo:'스케이트장을 운영합니다.',summaryJa:'スケートリンクを営業します。',
   contentKo:'[한 줄 요약]\n스케이트장을 운영합니다.\n[주요 내용]\n- '+candidate.source.body+'\n- 공연 A: 16:00~20:30 (일 ~24:45)',
   contentJa:'[要約]\nスケートリンクを営業します。\n[主な内容]\n- スケートリンク営業：10:00～21:30（金・土は24:45まで）\n- 公演 B：16:00～20:30（日は24:45まで）'});
 let state={startAllowed:true,started:false,result:null},authorized=null,latest=null,checks=0,saves=0;
 const fixtureRpc={async rpc(name,args){
   let data=null;
   if(name==='assistance_read')data=state;
   else if(name==='assistance_quality_prepare'){
     data=args.p_id===candidate.id&&args.p_version===candidate.version&&(state.startAllowed||state.retryAllowed);
     if(data)authorized=args.p_run;
   }else if(name==='admin_review_detail')data=candidate;
   else if(name==='admin_review_save_candidate'||name==='admin_review_save_candidate_image'){
     assert.equal(args.p_id,candidate.id);assert.equal(args.p_revision,candidate.revision);assert.equal(args.p_version,candidate.version);
     candidate.content=structuredClone(args.p_content);candidate.version='d'.repeat(64);saves++;
     state={started:false,startAllowed:true,result:null};data=candidate;
   }else if(name==='admin_review_list')data=args.p_offset?[]:[{id:candidate.id,title:candidate.content.titleKo,sourceName:candidate.source.name,status:candidate.status,reasons:[]}];
   else return rpc.rpc(name,args);
   return {data,error:null};
 }};
 const dependencies={...deps,client:()=>fixtureRpc,store:()=>new DatabaseReviewStore(fixtureRpc)};
 return {candidate,get saves(){return saves;},get checks(){return checks;},async reply(url,method,body){
   const req=new Request(url,{method,headers:{origin,'Content-Type':'application/json'},...(method==='POST'?{body}:{})});
   if(url.pathname==='/api/admin/review-assistance'&&(url.searchParams.get('kind')==='quality'||method==='POST'&&JSON.parse(body).kind==='quality_retry'))return assistanceRequest(req,dependencies);
   if(url.pathname==='/api/admin/review'&&url.searchParams.get('kind')==='candidates')return listReviews(req,dependencies);
   if(url.pathname==='/api/admin/review/candidates/'+candidate.id)return reviewDetail(req,'candidates',candidate.id,dependencies);
   if(url.pathname==='/fixture-pc/status')return json({busy:false,run:latest});
   if(url.pathname==='/fixture-pc/run'){
     assert.equal(grant.command.kind,'quality_retry');
     assert.ok(authorized&&authorized===grant.requestId);authorized=null;checks++;
     const failFirst=checks===1&&!patchPreview;
     state=failFirst?{started:true,result:null,retryAllowed:true,qualityFailure:'invalid_review'}:
       {started:true,result:JSON.parse(execFileSync('python',['-B',path.join(root,'scripts/test_candidate_schedule_advice.py'),'--findings'],{
         input:JSON.stringify({content:candidate.content,source:candidate.source.body}),encoding:'utf8',env:{...process.env,PYTHONUTF8:'1'}}))};
     latest={requestId:grant.requestId,command:grant.command,state:failFirst?'stopped':'completed',
       code:failFirst?'quality_item':'completed',counts:{completed:failFirst?0:1}};
     return json({busy:false,run:latest});
   }
   return null;
 }};
}

function batchFixture(editorial=null,rechecks=false,partial=false){
 const items=Array.from({length:27},(_,i)=>{
   const detail=structuredClone(workshop);
   detail.id='b0000000-0000-4000-8000-'+String(i+1).padStart(12,'0');
   detail.content.titleKo='[합성] 후보 '+String(i+1).padStart(2,'0');
   detail.source.name='seoul_culture_portal';
   const row={id:detail.id,title:detail.content.titleKo,version:detail.version,sourceName:detail.source.name,status:'pending',reasons:[],
     quality:[0,1,25,26].includes(i)?'ready':i===2?'incomplete':i===3?'unknown':'complete',fact:false,manual:false,style:false};
   return {row,detail,result:[]};
 });
 if(editorial){
   const item=items[4];
   item.detail.content={...editorial.content,titleKo:'[합성] 단체 해설 예약 조건'};
   item.detail.source.body=editorial.source;
   item.row.title=item.detail.content.titleKo;
   item.row.fact=true;
   item.result=editorial.result;
 }
 if(rechecks){
   items.length=20;
   items.forEach(({row},i)=>Object.assign(row,i>=15?{quality:'ready'}:
     {quality:'complete',retained:true,retryAllowed:true,lastRun:crypto.randomUUID()}));
   const item=items[4];
   item.detail.content.titleKo=item.row.title='[합성] 딜쿠샤 전시해설 사전예약 (12월)';
   item.row.style=true;
   item.result=editorial.prior;
 }
 if(partial){
   items.forEach((item,i)=>{
     const {row,detail}=item;
     row.sourceName=detail.source.name=['seoul_reservation','myseoul_program','seoul_culture_portal'][i%3];
     if(i<11)return;
     detail.content={...editorial.content,titleKo:row.title};
     detail.source.body=editorial.source;
     Object.assign(row,{quality:i===19?'unknown':'incomplete',retryAllowed:i!==19,retained:false,lastRun:crypto.randomUUID()});
     item.result=null;
     item.failure=i===19?null:'unanchored_quality_review';
   });
 }
 let selection=[],steps=[],latest=null,individual=null,prepares=0,checks=0;
 const simulation={fail:false};
 const db={async rpc(name,args){
   let data;
   const item=items.find(it=>it.row.id===args.p_id);
   if(name==='quality_batch_catalog')data=items.map(it=>it.row);
   else if(name==='quality_batch_prepare'){
     prepares++;selection=args.p_items;steps=selection.map(r=>{
       assert.equal(r.lastRun,items.find(it=>it.row.id===r.id).row.lastRun);
       return {...r,recheck:!!r.lastRun,state:'waiting'};
     });data=true;
   }else if(name==='assistance_quality_prepare'){
     data=(item?.row.quality==='ready'||(item?.row.retryAllowed&&args.p_previous===item.row.lastRun))&&item.row.version===args.p_version;
     if(data)individual={run:args.p_run,item};
   }else if(name==='quality_batch_status')data=steps;
   else if(name==='admin_review_list')data=items.slice(args.p_offset,args.p_offset+25).map(it=>it.row);
   else if(name==='admin_review_detail')data=item.detail;
   else if(name==='assistance_read')data=item.row.quality==='ready'?{startAllowed:true,started:false,result:null}:{started:true,result:item.result,lastRun:item.row.lastRun,retryAllowed:item.row.retryAllowed,qualityFailure:item.failure};
   else return rpc.rpc(name,args);
   return {data,error:null};
 }};
 const dependencies={...deps,client:()=>db,store:()=>new DatabaseReviewStore(db)};
 return {items,simulation,get selection(){return selection;},get checks(){return checks;},get prepares(){return prepares;},async reply(url,method,body){
   const req=new Request(url,{method,headers:{origin,'Content-Type':'application/json'},...(method==='POST'?{body}:{})});
   if(url.pathname==='/api/admin/review-assistance'&&(['quality','quality_batch'].includes(url.searchParams.get('kind'))||method==='POST'&&['quality_batch','quality_retry'].includes(JSON.parse(body).kind)))return assistanceRequest(req,dependencies);
   if(url.pathname==='/api/admin/review'&&url.searchParams.get('kind')==='candidates')return listReviews(req,dependencies);
   if(url.pathname.startsWith('/api/admin/review/candidates/'))return reviewDetail(req,'candidates',url.pathname.split('/').pop(),dependencies);
   if(url.pathname==='/fixture-pc/run'){
     if(grant.command.kind==='quality_retry'){
       assert.equal(grant.requestId,individual?.run);
       const {item}=individual;
       individual=null;checks++;
       if(rechecks){
         item.row.lastRun=grant.requestId;
         item.failure=simulation.fail?'invalid_review':null;
         item.row.quality=simulation.fail?'incomplete':'complete';
         if(simulation.fail){
           latest={requestId:grant.requestId,command:grant.command,state:'stopped',code:'quality_item',counts:{completed:0}};
           return json({busy:false,run:latest});
         }
         item.row.style=false;item.row.fact=true;item.result=editorial.result;
       }else{item.row.quality='complete';item.result=[];}
       latest={requestId:grant.requestId,command:grant.command,state:'completed',code:'completed',counts:{completed:1}};
       return json({busy:false,run:latest});
     }
     assert.equal(grant.command.kind,'quality_batch');
     latest={requestId:grant.requestId,command:grant.command,state:'running',code:'running',counts:{}};
     steps[0].state='checking';
     return json({busy:true,run:latest});
   }
   if(url.pathname==='/fixture-pc/status'){
     if(latest?.state==='running'){
       for(const s of steps){
         const item=items.find(i=>i.row.id===s.id);checks++;
         if(partial){
           item.result=item===items[11]?editorial.partial:item===items[12]?editorial.onlyEvidence:[];
           Object.assign(item.row,{quality:'complete',lastRun:crypto.randomUUID(),retained:true,retryAllowed:true,
             fact:item.result.some(r=>r.kind==='fact'),manual:item.result.some(r=>r.kind==='evidence'),style:item.result.some(r=>r.kind==='style')});
           item.failure=null;s.state='completed';continue;
         }
         if(rechecks){
           Object.assign(item.row,{quality:'complete',lastRun:crypto.randomUUID(),retained:true,retryAllowed:true,
             fact:item===items[4],style:false});
           item.failure=null;item.result=item.row.fact?editorial.result:[];s.state='completed';continue;
         }
         const fact=item===items[26];s.state='completed';item.row.quality='complete';item.row.fact=fact;
         item.row.style=!fact;item.result=quality.filter(f=>f.kind===(fact?'fact':'style'));
       }
       latest={...latest,state:'completed',code:'completed',counts:{completed:steps.length}};
     }
     return json({busy:false,run:latest});
   }
   return null;
 }};
}

async function editorialReceipt(){
 return JSON.parse(await readFile(path.join(root,'.next/cache/editorial-test-receipt.json'),'utf8'));
}

function safetyFixture(receipt){
 const fixture=batchFixture(receipt);
 for(const [i,caseName,title] of [[0,'capacity','개인·단체 정원'],[1,'empty','자개 원데이클래스 · 빈 수정안'],[2,'move','자개 원데이클래스 · 안내 이동'],[3,'scope','자개 원데이클래스 · 조건 범위'],[4,'craft','자개 원데이클래스 · 재료와 촬영'],[5,'exhibit','전시해설 · 관람 활동'],[6,'limits','전시해설 · 수정안 보호'],[7,'split','자개 원데이클래스 · 분리된 입금 근거'],[8,'workshop','자개 원데이클래스 · 검토 부담'],[9,'museum','인사도시유적전시관 · 검토 부담']]){
   const item=fixture.items[i],data=receipt.safety[caseName];
   item.detail.content={...data.content,titleKo:'[합성] '+title};
   item.detail.source.body=data.source;
   Object.assign(item.row,{title:item.detail.content.titleKo,quality:'complete',fact:data.fact,style:data.result.some(r=>r.kind==='style')});
   item.result=data.result;
 }
 return fixture;
}

async function checkSafety(browser,width){
 const fixture=safetyFixture(await editorialReceipt());
 let writes=0;
 const page=await browser.newPage({viewport:{width,height:820}});
 page.setDefaultTimeout(6000);
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url());
     if(req.method()!=='GET'&&url.pathname.startsWith('/api/'))writes++;
     if(url.origin!==origin)return route.abort();
     const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
     return route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
   });
   await page.goto(origin);
   await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
   await page.getByRole('checkbox',{name:'사실 차이 있는 글부터 보기'}).check();
   const titles=page.getByRole('complementary').getByRole('button',{name:/^\[합성\]/});
   await titles.first().click();
   assert.match(await titles.first().innerText(),/빈 수정안/);
   const facts=page.getByRole('region',{name:'사실 수정 필요 1건',exact:true});
   await facts.getByText('직접 편집 필요',{exact:true}).first().waitFor();
   const apply=facts.getByRole('button',{name:'수정안 초안에 적용'});
   assert.equal(await apply.count(),0);
   await facts.getByText('자동 적용할 수 없는 이유',{exact:true}).first().click();
   await facts.getByText('적용할 문구가 반환되지 않았습니다.',{exact:true}).first().waitFor();
   await facts.getByRole('button',{name:'해당 문장 편집'}).first().click();
   assert.match(await page.evaluate(()=>document.activeElement.value??document.activeElement.textContent),/제외해드립니다/);
   await facts.getByRole('button',{name:'해당 문장 편집'}).nth(1).click();
   assert.ok(await page.evaluate(()=>!!document.activeElement.closest('#contentKo')));
   await titles.filter({hasText:'개인·단체 정원'}).click();
   await page.getByText('선택적 표현 개선 1건',{exact:true}).click();
   assert.equal(await facts.count(),0);
   await titles.filter({hasText:'안내 이동'}).click();
   await apply.first().waitFor();
   assert.equal(await apply.count(),2);
   const ko=page.locator('#contentKo'),ja=page.locator('#contentJa');
   const text=el=>el.value??el.textContent;
   const original=await ja.evaluate(text);
   const version=fixture.items[2].detail.version;
   fixture.items[2].detail.version='c'.repeat(64);
   await apply.first().click();
   await facts.getByText(/후보 버전 또는 편집값이 달라졌습니다/).waitFor();
   assert.match(await ko.evaluate(text),/참가 조건/);
   fixture.items[2].detail.version=version;
   await apply.first().click();
   await facts.getByText('초안에 적용했습니다.').waitFor();
   assert.match(await ko.evaluate(text),/사진 촬영 대상에서 제외해 드립니다/);
   assert.doesNotMatch(await ko.evaluate(text),/참가 조건/);
   assert.match(await ko.evaluate(text),/성인/);
   assert.equal(await ja.evaluate(text),original);
   assert.equal(await apply.first().isDisabled(),true);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(fixture.checks,0);
   console.log('PASS '+width+'px empty blocked, direct edit, style sorting, atomic Korean draft only');
   await page.reload();
   await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
   await titles.filter({hasText:'조건 범위'}).click();
   const issues=page.getByRole('region',{name:'후보 품질 검수',exact:true});
   await issues.getByText('선택적 표현 개선 1건',{exact:true}).click();
   const buttons=issues.getByRole('button',{name:'수정안 초안에 적용'});
   await buttons.first().waitFor();
   assert.equal(await buttons.count(),8);
   assert.equal(await issues.getByText(/함께 정리할 행/).count(),6);
   const intact=await ko.evaluate(text);
   const press=async i=>{
     await buttons.nth(i).click();
     await page.waitForFunction(index=>Array.from(document.querySelectorAll('button')).filter(b=>b.textContent==='수정안 초안에 적용')[index]?.disabled,i,{timeout:3000});
   };
   await issues.locator('article').filter({hasText:'촬영 제외'}).getByRole('heading',{name:/^일본어/}).first().scrollIntoViewIfNeeded();
   await page.screenshot({path:path.join(root,'.next/cache/scope-'+width+'.png')});
   // Each article has Korean then Japanese. Apply in opposite order per language.
   await page.locator('#titleJa').fill('手入力を保持');
   await press(5);
   await press(1);
   assert.equal(await ko.evaluate(text),intact);
   assert.match(await ja.evaluate(text),/撮影対象から除外します/);
   assert.match(await ja.evaluate(text),/合成体験館/);
   for(const i of [0,6,2,3,4,7])await press(i);
   const left=await ko.evaluate(text),right=await ja.evaluate(text);
   assert.match(left,/이용자 이름으로/);assert.match(left,/합성 체험관/);
   assert.equal(left.match(/잔여 재료/g)?.length,1);
   assert.equal(right.match(/余った材料/g)?.length,1);
   assert.match(right,/利用者名で/);
   assert.doesNotMatch(left,/남은 자개|참가 조건/);
   assert.doesNotMatch(right,/余った貝片|参加条件/);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(await page.locator('#titleJa').inputValue(),'手入力を保持');
   assert.equal(fixture.checks,0);assert.equal(writes,0);
   console.log('PASS '+width+'px 4 issues, 8 independent drafts, both orders, no save or AI');
   await page.reload();
   await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
   await titles.filter({hasText:'관람 활동'}).click();
   const panel=page.getByRole('region',{name:'후보 품질 검수'});
   await panel.getByText('선택적 표현 개선 1건',{exact:true}).click();
   assert.equal(await panel.getByText(/직접 편집/).count(),0);
   await titles.filter({hasText:'수정안 보호'}).click();
   await panel.getByText('점검 완료 · 지적 없음',{exact:true}).waitFor();
   assert.equal(await panel.locator('article').count(),0);
   assert.equal(await panel.getByText(/선택적 표현 개선/).count(),0);
   // Replay a stored receipt predating the new worker, without rewriting it.
   const past=fixture.items[6];
   past.result=[{...fixture.items[0].result[0],operation:'manual',after:'',guard:{code:'scope'}}];
   await panel.getByText('검수 결과 다시 확인').click();
   await panel.getByText('점검 완료 · 지적 없음',{exact:true}).waitFor();
   await titles.filter({hasText:'자개 원데이클래스 · 검토 부담'}).click();
   const four=panel.getByRole('region',{name:'사실 수정 필요 4건'});
   await four.getByText(/촬영 제외/).first().waitFor();
   assert.equal(await four.locator('article').count(),4);
   assert.equal(await four.getByText('수정안 초안에 적용').count(),7);
   assert.equal(await panel.getByText(/선택적 표현 개선|직접 편집해/).count(),0);
   await titles.filter({hasText:'인사도시유적전시관 · 검토 부담'}).click();
   const style=panel.getByText('선택적 표현 개선 2건',{exact:true});
   await style.waitFor();
   assert.equal(await style.evaluate(el=>el.closest('details').open),false);
   await style.click();
   assert.equal(await panel.getByText('수정안 초안에 적용').count(),2);
   assert.equal(await panel.getByText(/해당 .*편집|직접 편집해|사실 수정 필요|원문 근거 확인 필요/).count(),0);
   assert.equal(fixture.checks,0);assert.equal(writes,0);
   console.log('PASS '+width+'px workshop 4 facts, museum 2 optional, zero cosmetic manual edits and no calls');
   await titles.filter({hasText:'분리된 입금 근거'}).click();
   const important=page.getByRole('region',{name:'사실 수정 필요 3건',exact:true});
   const actions=important.getByRole('button',{name:'수정안 초안에 적용'});
   await actions.first().waitFor();
   assert.equal(await actions.count(),6);
   assert.equal(await important.locator('article').count(),3);
   await page.getByText('선택적 표현 개선 1건',{exact:true}).click();
   const all=page.getByRole('button',{name:'수정안 초안에 적용'});
   assert.equal(await all.count(),8);
   assert.equal(await panel.getByText(/옮길 위치가 확인되지 않아/).count(),0);
   assert.equal(await panel.locator('blockquote').filter({hasText:/입금시에는 이용자명으로/}).count(),1);
   await panel.getByText(/입금시에는 이용자명으로/).first().evaluate(el=>el.scrollIntoView({block:'center'}));
   await page.screenshot({path:path.join(root,'.next/cache/split-'+width+'.png')});
   await important.locator('article').filter({hasText:'소장·반출 제한'}).getByRole('heading',{name:/^한국어/}).first().evaluate(el=>el.scrollIntoView({block:'start'}));
   await page.screenshot({path:path.join(root,'.next/cache/assembly-'+width+'.png')});
   const base=await ko.evaluate(text);
   await page.locator('#titleJa').fill('別の編集を維持');
   for(const i of [1,3,7,5,0,6,2,4]){
     if(i===0)assert.equal(await ko.evaluate(text),base);
     await all.nth(i).click();
     await page.getByText('초안에 적용했습니다.',{exact:true}).nth([1,3,7,5,0,6,2,4].indexOf(i)).waitFor();
   }
   const korean=await ko.evaluate(text),japanese=await ja.evaluate(text);
   assert.equal(korean.match(/잔여 재료/g)?.length,1);
   assert.equal(japanese.match(/余った材料/g)?.length,1);
   assert.doesNotMatch(japanese,/参加条件|余った貝片/);
   assert.doesNotMatch(korean,/참가 조건|남은 자개/);
   assert.match(japanese,/SNS.*撮影対象から除外/);
   assert.match(korean,/SNS.*촬영 대상에서 제외/);
   assert.match(japanese,/利用者名義で.*予約が確定/);
   assert.match(korean,/이용자 이름으로.*예약이 확정/);
   assert.equal(await page.locator('#titleJa').inputValue(),'別の編集を維持');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(writes,0);assert.equal(fixture.checks,0);
   console.log('PASS '+width+'px grounded assembly, one materials issue, 8 bilingual drafts, no writes');
 }finally{await page.close();}
}

async function checkEditorial(browser,width){
 const receipt=await editorialReceipt(),fixture=batchFixture(receipt);
 const page=await browser.newPage({viewport:{width,height:820}});
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url()); if(url.origin!==origin)return route.abort();
     const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
     return route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
   });
   await page.goto(origin);
   await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
   await page.getByRole('checkbox',{name:'사실 차이 있는 글부터 보기'}).check();
   const first=page.getByRole('complementary').getByRole('button',{name:/^\[합성\]/}).first();
   assert.ok((await first.innerText()).includes('단체 해설 예약 조건')); await first.click();
   const group=page.getByRole('region',{name:'사실 수정 필요 1건',exact:true});
   await group.getByText('발생 단계 · 한국어 요약에서 누락').waitFor();
   await group.getByText('한·일 공통 문제',{exact:true}).waitFor();
   const apply=group.getByRole('button',{name:'수정안 초안에 적용'});
   assert.equal(await apply.count(),2);
   assert.equal(await group.locator('blockquote').filter({hasText:receipt.result[0].quote}).count(),1);
   await apply.first().click();
   await group.getByText('초안에 적용했습니다.').waitFor();
   const ko=page.locator('#contentKo'),ja=page.locator('#contentJa');
   const editorText=el=>el.value??el.textContent;
   assert.ok((await ko.evaluate(editorText)).includes(receipt.result[0].after));
   assert.ok((await ko.evaluate(editorText)).includes('10인 이상'));
   assert.ok((await ja.evaluate(editorText)).includes(receipt.result[1].before));
   assert.equal(fixture.checks,0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   console.log('PASS '+width+'px persisted receipt, one issue, two fixes, Korean draft only, untouched inquiry condition and Japanese, zero AI calls');
 }finally{await page.close();}
}

async function checkPartial(browser,width,failedOnly){
 const receipt=await editorialReceipt(),fixture=batchFixture(receipt,true,true);
 const page=await browser.newPage({viewport:{width,height:820}});
 page.setDefaultTimeout(12000);
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
     const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
     await route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
   });
   const btn=name=>page.getByRole('button',{name,exact:true});
   await page.goto(origin);await btn('AI 결과 후보 검토').click();
   await page.getByText('전체 20건 · 점검 가능 19건 · 상태 확인 필요 1건').waitFor();
   await page.getByText('점검 전 0건 · 점검 완료 11건 · 점검 실패 8건').waitFor();
   assert.equal(await page.getByRole('checkbox',{name:/점검 대상으로 선택/}).count(),19);
   await btn('점검 가능한 후보 전체 선택').click();
   assert.ok(await btn('선택한 19건 AI 점검').isDisabled());
   for(const n of ['01','02'])await page.getByRole('checkbox',{name:'[합성] 후보 '+n+' 점검 대상으로 선택',exact:true}).press('Space');
   await btn('선택한 17건 AI 점검').waitFor();
   if(failedOnly)await btn('실패한 8건만 선택').click();
   await btn('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
   assert.equal(fixture.checks,0);
   const n=failedOnly?8:17;
   const untouched=structuredClone(fixture.items[19]);
   await btn('선택한 '+n+'건 AI 점검').evaluate(el=>{el.click();el.click();});
   await page.getByText(/후보 12 · 재점검 완료 · 사실 차이/).waitFor();
   assert.equal(fixture.checks,n);assert.equal(fixture.prepares,1);
   assert.deepEqual(fixture.selection.map(r=>r.id),fixture.items.slice(failedOnly?11:2,19).map(it=>it.row.id));
   assert.deepEqual(fixture.items[19],untouched);
   await page.getByRole('checkbox',{name:'사실 차이 있는 글부터 보기'}).check();
   const list=page.getByRole('complementary').getByRole('button',{name:/^\[합성\]/});
   const ordered=await list.allTextContents({timeoutMs:3000});
   assert.equal(ordered.findIndex(t=>t.includes('후보 12')),failedOnly?1:0);
   assert.ok(ordered.findIndex(t=>t.includes('후보 13'))>ordered.findIndex(t=>t.includes('후보 12')));
   const panel=page.getByRole('region',{name:'후보 품질 검수'});
   await page.getByRole('button',{name:/^\[합성\] 후보 13 근거 확인 필요/}).click();
   await panel.getByText('원문 근거 확인 필요 1건').waitFor();
   await panel.getByText('적용 가능한 수정안 0건 · 원문 근거를 확인해 주세요.').waitFor();
   assert.equal(await panel.getByText('점검 완료 · 지적 없음').count(),0);
   assert.equal(await panel.getByRole('button',{name:'수정안 초안에 적용'}).count(),0);
   await page.getByRole('button',{name:/^\[합성\] 후보 12 사실 차이/}).click();
   await panel.getByText('사실 수정 필요 1건').waitFor();
   await panel.getByText('선택적 표현 개선 3건').click();
   const manual=panel.getByRole('region',{name:'원문 근거 확인 필요 1건'});
   await manual.getByText(/원문에서 인용 근거를 확인할 수 없습니다/).waitFor();
   assert.equal(await manual.getByRole('button',{name:'수정안 초안에 적용'}).count(),0);
   // The synthetic list renames titleKo. Its old suggestion has no target.
   assert.equal(await panel.getByRole('button',{name:'수정안 초안에 적용'}).count(),4);
   assert.equal(await panel.getByText(/자동 적용할 수 있는 수정안이 없습니다/).count(),0);
   assert.ok(!(await panel.innerText({timeoutMs:2000})).includes('가짜 원문 인용'));
   await manual.getByRole('button',{name:'해당 문장 편집'}).press('Enter');
   assert.ok(await page.locator('#contentJa').evaluate(el=>el.contains(document.activeElement)));
   await panel.getByRole('region',{name:'사실 수정 필요 1건'}).getByRole('button',{name:'수정안 초안에 적용'}).click();
   await panel.getByText('초안에 적용했습니다.').waitFor();
   assert.ok(await page.locator('#contentJa').evaluate((el,v)=>(el.value??el.textContent).includes(v),receipt.result[1].before));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(fixture.checks,n);
   console.log('PASS '+width+'px 19 eligible, '+n+' selected, verified draft only, unresolved Japanese edit focus, unknown untouched');
 }finally{await page.close();}
}

async function checkRecheck(browser,width){
 const fixture=batchFixture(await editorialReceipt(),true);
 const page=await browser.newPage({viewport:{width,height:820}});
 page.setDefaultTimeout(8000);
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
     const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
     await route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
   });
   const btn=name=>page.getByRole('button',{name,exact:true});
   await page.goto(origin);await btn('AI 결과 후보 검토').click();
   const panel=page.getByRole('region',{name:'후보 품질 검수'});
   const target=fixture.items[4],saved=structuredClone(target.detail);
   await page.getByRole('button',{name:/^\[합성\] 딜쿠샤/}).click();
   await panel.getByText('사실 수정 필요 4건').waitFor();
   await panel.getByText('선택적 표현 개선 11건').waitFor();
   assert.equal(fixture.checks,0);
   await btn('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
   const check=btn('이 후보 AI 다시 점검');
   fixture.simulation.fail=true;
   await check.evaluate(el=>{el.click();el.click();});
   await panel.getByText('재점검 실패 · 기존 결과 유지',{exact:true}).waitFor();
   await panel.getByText('사실 수정 필요 4건').waitFor();
   await panel.getByText('선택적 표현 개선 11건').waitFor();
   await btn('검수 결과 다시 확인').click();assert.equal(fixture.checks,1);
   fixture.simulation.fail=false;
   await check.click();await panel.getByText('사실 수정 필요 1건').waitFor();
   assert.equal(fixture.checks,2);assert.deepEqual(target.detail,saved);
   await page.getByRole('checkbox',{name:'모든 페이지의 점검 전 후보 전체 선택'}).check();
   await btn('선택한 5건 AI 점검').waitFor();
   await btn('점검 가능한 후보 전체 선택').click();await btn('선택한 20건 AI 점검').waitFor();
   for(const n of ['01','02'])await page.getByRole('checkbox',{name:'[합성] 후보 '+n+' 점검 대상으로 선택',exact:true}).uncheck();
   const unreviewed=page.getByRole('checkbox',{name:'모든 페이지의 점검 전 후보 전체 선택'});
   await unreviewed.uncheck();
   await btn('선택한 13건 AI 점검').waitFor();
   await unreviewed.check();
   await page.getByText('모든 페이지 · 처음 점검 5건 · 재점검 13건').waitFor();
   assert.equal(fixture.checks,2);
   await btn('선택한 18건 AI 점검').click();
   await page.getByText(/딜쿠샤.*재점검 완료/).first().waitFor();
   assert.equal(fixture.checks,20);assert.equal(fixture.prepares,1);
   assert.deepEqual(target.detail,saved);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   console.log('PASS '+width+'px Dilkusha failed recheck retains 4+11, successful recheck 1 issue, 5 first + 13 rechecks');
 }finally{await page.close();}
}

async function checkBatch(browser,width){
 const fixture=batchFixture(),page=await browser.newPage({viewport:{width,height:820}});
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
     const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
     await route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
   });
   const btn=name=>page.getByRole('button',{name,exact:true});
   await page.goto(origin);await btn('AI 결과 후보 검토').click();
   const master=page.getByRole('checkbox',{name:'모든 페이지의 점검 전 후보 전체 선택'});
   await master.check();assert.ok(await btn('선택한 4건 AI 점검').isDisabled());
   await btn('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
   await btn('다음 목록').click();
   await page.getByRole('checkbox',{name:'[합성] 후보 26 점검 대상으로 선택',exact:true}).uncheck();
   assert.equal(fixture.checks,0);assert.equal(fixture.prepares,0);
   assert.ok(await master.evaluate(el=>el.indeterminate));
   await btn('선택한 3건 AI 점검').evaluate(el=>{el.click();el.click();});
   await page.getByText('후보 AI 점검 중',{exact:true}).waitFor();
   await page.getByText(/후보 27 · 점검 완료 · 사실 차이/).waitFor();
   assert.equal(fixture.checks,3);assert.equal(fixture.prepares,1);
   assert.equal(fixture.items[25].row.quality,'ready');
   await page.getByRole('checkbox',{name:'사실 차이 있는 글부터 보기'}).check();
   const first=page.getByRole('complementary').getByRole('button',{name:/^\[합성\] 후보/}).first();
   assert.ok((await first.innerText()).includes('후보 27'));await first.click();
   const panel=page.getByRole('region',{name:'후보 품질 검수'});
   await panel.getByText(/세미나가 빠졌습니다/).first().waitFor();
   assert.ok(await panel.evaluate(el=>el.contains(document.activeElement)));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await btn('점검 상태 다시 확인').click();assert.equal(fixture.checks,3);
   console.log('PASS '+width+'px batch across 27 rows, disconnected selection, 4 selected minus one, one dispatch, 3 quality checks, per-item progress, factual candidate first');
 }finally{await page.close();}
}

async function checkManualQuality(browser,width){
 const fixture=manualQualityFixture(),page=await browser.newPage({viewport:{width,height:820}});
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
     const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
     return route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
   });
   const button=name=>page.getByRole('button',{name,exact:true});
   await page.goto(origin);
   await button('PC 연결').click();
   await page.getByText('PC 연결됨',{exact:true}).waitFor();
   await button('AI 결과 후보 검토').click();
   await page.getByRole('complementary').getByText(fixture.candidate.content.titleKo,{exact:true}).click();
   const panel=page.getByRole('region',{name:'후보 품질 검수'});
   await panel.getByText('후보 생성 완료 · AI 점검 전').waitFor();
   assert.equal(fixture.checks,0);
   const japanese=await page.locator('#contentJa').innerText();
   assert.ok(japanese.includes('24:45'));
   await button('이 후보 AI 점검').evaluate(el=>{el.click();el.click();});
   await panel.getByText('검수 응답 형식을 확인해 주세요.').waitFor();
   assert.equal(fixture.checks,1);
   assert.equal(await page.locator('#contentJa').innerText(),japanese);
   await button('품질 검수만 다시 실행').click();
   await panel.getByText('한·일 번역 대조 결과').first().waitFor();
   assert.equal(fixture.checks,2);
   assert.equal(await page.locator('#contentJa').innerText(),japanese);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const exact=panel.getByRole('listitem').filter({has:page.getByRole('heading',{name:'금·토 종료 시각이 15분 다릅니다.'})});
   await exact.getByText('현재 일본어 · スケートリンク営業：10:00～21:30（金・土は24:45まで）',{exact:true}).waitFor();
   await exact.getByText(fixture.candidate.source.body,{exact:false}).first().waitFor();
   const uncertain=panel.getByRole('listitem').filter({has:page.getByRole('heading',{name:'대응 일정 확인 필요',exact:true})}).first();
   assert.equal(await uncertain.getByRole('button',{name:'이 수정안 적용'}).count(),0);
   await uncertain.getByRole('button',{name:'해당 문장 편집'}).click();
   assert.ok(await page.evaluate(()=>document.activeElement?.textContent.includes('公演 B')));
   await exact.getByRole('button',{name:'현재 문구 유지',exact:true}).click();
   assert.ok(await button('이 수정안 적용').isDisabled());
   await button('현재 문구 유지 선택됨').click();
   const before=structuredClone(fixture.candidate.content);
   await page.locator('#titleJa').fill(before.titleJa+'（案内）');
   fixture.candidate.version='b'.repeat(64);
   await button('이 수정안 적용').click();
   await exact.getByText('후보 버전 또는 편집값이 달라졌습니다. 현재 문장을 확인해 주세요.').waitFor();
   assert.equal(await page.locator('#contentJa').innerText(),japanese);
   fixture.candidate.version='a'.repeat(64);
   await button('이 수정안 적용').evaluate(el=>{el.click();el.click();});
   await exact.getByText('초안에 적용됨 · 비공개 저장 전').waitFor();
   assert.equal(await page.locator('#contentJa').innerText(),japanese.replace('金・土は24:45','金・土は24:30'));
   assert.deepEqual(before,fixture.candidate.content);assert.equal(fixture.saves,0);
   await button('수정 저장').click();
   await page.getByText(/서울광장 스케이트장 · 비공개로 저장했습니다/).first().waitFor();
   assert.equal(fixture.checks,2);assert.equal(fixture.saves,1);
   assert.deepEqual(fixture.candidate.content,{...before,titleJa:before.titleJa+'（案内）',contentJa:before.contentJa.replace('金・土は24:45','金・土は24:30')});
   console.log('PASS '+width+'px original, targeted draft, ambiguous editor, stale version, keep and private save, one candidate');
 }finally{await page.close();}
}

if(editorialPreview||batchPreview||process.argv.includes('--preview')||schedulePreview||retryPreview||qualityPreview){
 const example=readingPreview&&process.argv.includes('--booking-example')?(await editorialReceipt()).safety[process.argv.includes('--minimal')?'booking':'blocked']:null;
 const manual=eventPreview?eventFixture():readingPreview?reviewExample(batchFixture(),origin,example):safetyPreview?safetyFixture(await editorialReceipt()):(editorialPreview||batchPreview)?batchFixture(editorialPreview?await editorialReceipt():null,recheckPreview,partialPreview):qualityPreview?manualQualityFixture():null;
 const historical=schedulePreview?historicalFixture(true):null;
 const retry=retryPreview?mixedRetryFixture(assistanceRequest):null;
 const server=createServer(async(req,res)=>{
 try{const parts=[];for await(const part of req)parts.push(part);
 const body=Buffer.concat(parts).toString();
 const result=(await manual?.reply(new URL(req.url,origin),req.method,body))??(await retry?.reply(new URL(req.url,origin),req.method,body))??historical?.reply(new URL(req.url,origin),req.method,body)??await respond(req.url,req.method,body);
 res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
 res.writeHead(result.status,Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
 }catch(e){console.error(e);res.writeHead(500).end();}
 });
 await new Promise(resolve=>server.listen(Number(new URL(origin).port),'127.0.0.1',resolve));console.log(origin);
 }else{
 const {factPlan,applyFactOffers}=await import('../app/lib/review/assistance-facts.ts');
 const {AdminAccessError}=await import('../app/lib/auth/admin-policy.ts');
 const denied=await assistanceRequest(new Request(origin),{authorize:async()=>{throw new AdminAccessError('forbidden')},client:()=>{throw Error('unexpected database access')}});
 assert.equal(denied.status,403);
 assert.equal((await assistanceRequest(new Request(origin,{method:'POST',headers:{origin:'https://foreign.invalid'}}),deps)).status,403);
 const facts={...cls.facts,category:'program',productType:'event_program',delivery:'offline'};
 const saved={...cls,category:'program',facts};
 const date=(v)=>({raw:v,value:v,precision:'day',status:'ok'});
 for(const source of ['seoul_reservation','myseoul_program']){
   const dates=['2026-11-23','2026-12-04'];
   const periods=source==='seoul_reservation'?{RCPTBGNDT:date(dates[0]),RCPTENDDT:date(dates[1])}:
     {application:[{status:'ok',raw:dates.join(' ~ '),origin:'header',label:'신청 기간',endpoints:dates.map(value=>({value,precision:'day'}))}]};
   const packet={source,classification:saved,body:'교육장 주소: 서울특별시 양천구 목동로',observed:{periods}};
   const plan=factPlan(festival.id,packet);
   assert.equal(plan.fixed.find(r=>r.field==='filter:location').value,'서울 양천구');
   const period=plan.fixed.find(r=>r.field==='filter:application');
   assert.equal(JSON.parse(period.value).end.value,dates[1]);assert.ok(plan.sources[period.where].includes(period.quote));
   const {emptyContentFilters}=await import('../app/lib/contentFilters.ts');
   const unchanged=applyFactOffers({...facts,deadlineKind:'fixed',deadlineOn:'2026-12-07'},emptyContentFilters('program'),[period]);
   assert.equal(unchanged.facts.deadlineOn,'2026-12-07');assert.equal(unchanged.filters.application.status,'unknown');
   const altered=factPlan(festival.id,{...packet,body:'문의처 주소: 서울특별시 양천구 목동로',observed:{periods,conflicts:['application_period_conflict']}});
   assert.equal(altered.fixed.length,0);
 }
 const checkSchedule = (source, body, expected, changes={}) => {
   const dates=['2026-12-01','2026-12-31'];
   const operation=source==='seoul_reservation'?{SVCOPNBGNDT:date(dates[0]),SVCOPNENDDT:date(dates[1])}:
     {operation:[{status:'ok',raw:dates.join(' ~ '),origin:'header',label:'운영 기간',endpoints:dates.map(value=>({precision:'day',value}))}]};
   const classification={...saved,category:'event',facts:{...facts,category:'event'}};
   const packet={source,classification,body,observed:{periods:operation},...changes};
   const plan=factPlan(festival.id,packet);
   const field=plan.fields.find(f=>f.key==='filter:schedule');
   const offer=plan.fixed.find(f=>f.field==='filter:schedule');
   const actual=offer&&JSON.parse(offer.value);
   assert.equal(actual?.kind,expected?.kind,body);
   if(expected) {
     assert.deepEqual(actual.occurrences.map(o=>o.start.value),expected.starts);
     assert.ok(plan.sources[offer.where].includes(offer.quote));
   } else if(field) {
     assert.deepEqual(field.choices,[]);
     if(packet.observed?.periods===operation) assert.match(field.question,/2026-12-01.*2026-12-31/);
   }
   return {actual,offer,plan,packet};
 };
 for(const source of ['seoul_reservation','myseoul_program']){
   const daily=checkSchedule(source,'12월 1일~31일 매일 전시',{kind:'continuous',starts:['2026-12-01']});
   assert.equal(daily.actual.occurrences[0].end.value,'2026-12-31');
   const {emptyContentFilters}=await import('../app/lib/contentFilters.ts');
   const empty=emptyContentFilters('event');
   const edited={...daily.packet.classification.facts,eventStart:'2026-12-09'};
   assert.equal(applyFactOffers(edited,empty,[daily.offer]).filters.schedule.status,'unknown');
   const confirmed=applyFactOffers(daily.packet.classification.facts,empty,[daily.offer]);
   const restored=checkSchedule(source,'전시 안내',null,{classification:{...daily.packet.classification,
     facts:confirmed.facts,filters:confirmed.filters,active:true,classificationVersion:1}});
   assert.ok(!restored.plan.fields.some(f=>f.key==='filter:schedule'));
   checkSchedule(source,'12월 1일~31일 매일 전시',null,{classification:{...daily.packet.classification,
     reasons:['source_fact_conflict:operation']}});
   checkSchedule(source,'12월 1일~31일 매일 전시',{kind:'continuous',starts:['2026-12-01']},
     {classification:{...daily.packet.classification,reasons:['application_period_conflict']}});
   checkSchedule(source,'개최일: 12월 5일, 12일, 19일',{kind:'occurrences',starts:['2026-12-05','2026-12-12','2026-12-19']});
   checkSchedule(source,'12월 중 토요일 운영',{kind:'occurrences',starts:['2026-12-05','2026-12-12','2026-12-19','2026-12-26']});
   checkSchedule(source,'1회차: 12월 5일\n2회차: 12월 19일',{kind:'occurrences',starts:['2026-12-05','2026-12-19']});
   checkSchedule(source,'전시 안내',null);
   checkSchedule(source,'12월 1일부터 31일까지 매일 전시합니다.',{kind:'continuous',starts:['2026-12-01']});
   checkSchedule(source,'개최일: 2026-12-05, 2027-01-12',null);
   checkSchedule(source,'매일 전시\n진행 시간: 프로그램별 상이',null);
   checkSchedule(source,'신청 기간: 12월 1일~31일 매일 접수',null);
   checkSchedule(source,'12월 1일~31일 매일 전시\n단, 12월 25일 휴관',null);
   checkSchedule(source,'12월 2일~31일 매일 전시',null);
   checkSchedule(source,'신청 기간: 12월 1일~31일 매일 접수',null,{observed:{periods:{}}});
 }
 console.log('PASS fake Auth/origin, native fields and event schedules for both sources');
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const browser=await chromium.launch({executablePath:process.env.TEST_BROWSER_PATH,headless:true});
 try{
 if(process.argv.includes('--portal-event-test')){
   for(const price of [false,true]){
     const example=eventFixture(price);
     for(const width of [1280,360])await checkPortalExamples(browser,width,example,origin,respond,root,price);
   }
 }else if(process.argv.includes('--reading-only')||process.argv.includes('--editorial-test')){
   for(const width of [1280,360])await checkReviewExample(browser,width,reviewExample(batchFixture(),origin),origin,respond);
   if(process.argv.includes('--editorial-test')||process.argv.includes('--booking-example')){
     const {safety}=await editorialReceipt();
     for(const width of [1280,360])for(const record of [safety.blocked,safety.booking]){
       assert.ok(record);
       await checkReviewExample(browser,width,reviewExample(batchFixture(),origin,record),origin,respond);
     }
   }
 }
 if(!process.argv.includes('--reading-only')&&!process.argv.includes('--portal-event-test')){
 if(process.argv.includes('--editorial-test')||process.argv.includes('--safety-only'))for(const width of [1280,360])await checkSafety(browser,width);
 if(!process.argv.includes('--safety-only')){
 if(process.argv.includes('--editorial-test'))for(const width of [1280,360])for(const failedOnly of [true,false])await checkPartial(browser,width,failedOnly);
 if(process.argv.includes('--editorial-test'))for(const width of [1280,360])await checkRecheck(browser,width);
 if(process.argv.includes('--editorial-test'))for(const width of [1280,360])await checkEditorial(browser,width);
 for(const width of [1280,360])await checkBatch(browser,width);
 for(const width of [1280,360])await checkManualQuality(browser,width);
 if(!process.argv.includes('--quality-only')){
 for(const width of [1280,360]){
 review=null;run=null;prepared=null;started=0;
 const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(5500);
 const browserErrors=[];page.on('pageerror',e=>browserErrors.push(e.message));page.on('console',m=>{if(m.text().includes('same key'))browserErrors.push(m.text());});
 await page.route('**/*',async route=>{
 const q=route.request();if(new URL(q.url()).origin!==origin)return route.abort();
 const reply=await respond(q.url(),q.method(),q.postData());
 return route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)}).catch(()=>{});
 });
 await page.goto(origin);
 const button=name=>page.getByRole('button',{name,exact:true});
 await button('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
 const extraTargets=Array.from({length:4},(_,i)=>({...target,id:'25000000-0000-4000-8000-00000000000'+i,title:'합성 추가 대상 '+(i+1),version:raw.version}));
 await page.route('**/api/admin/review-assistance',async route=>{
   if(route.request().method()!=='GET')return route.fallback();
   const reply=await respond(route.request().url(),'GET');
   const {items}=await reply.json();
   return route.fulfill({json:{items:[...items,...extraTargets]}});
 });
 await button('미확인 사실 입력 제안').click();
 const batch=page.getByRole('region',{name:'미확인 사실 입력 제안'});
 const all=batch.getByRole('checkbox',{name:'새 제안 대상 전체 선택'});
 await all.waitFor();
 assert.equal(await button('선택한 0건 입력 제안 실행').isDisabled(),true);
 await all.check();
 assert.equal(await button('선택한 5건 입력 제안 실행').isEnabled(),true);
 await all.uncheck();
 assert.equal(await batch.getByRole('checkbox',{checked:true}).count(),0);
 await all.check();
 for(const extra of extraTargets)await batch.getByRole('checkbox',{name:new RegExp(extra.title)}).uncheck();
 assert.equal(await all.evaluate(input=>input.indeterminate),true);
 assert.equal(prepared,null);assert.equal(started,0);
 await button('선택한 1건 입력 제안 실행').evaluate(el=>{el.click();el.click();});
 await page.getByText(/제안 결과 1건/).waitFor();assert.equal(started,1);
 assert.deepEqual(prepared.p_items.map(item=>item.id),[target.id]);
 await page.getByRole('complementary').getByText(festival.source.title,{exact:true}).click();
 const advice=page.getByRole('region',{name:'필드별 입력 제안'});await advice.waitFor();
 await advice.getByRole('button',{name:'대표 분야 입력란'}).click();
 assert.equal(await page.locator('[data-filter-key="topic"]').evaluate(el=>el.contains(document.activeElement)),true);
 const inline=page.getByRole('complementary',{name:'대표 분야 권장값'});await inline.getByText('권장값 · 문화·예술').waitFor();
 await inline.getByRole('button',{name:'권장값 적용'}).click();
 assert.equal(await page.locator('[data-filter-key="topic"] select').inputValue(),'culture_arts');
 await page.goto(origin);await button('AI 결과 후보 검토').click();
 await page.getByRole('complementary').getByText(workshop.content.titleKo,{exact:true}).click();
 const qualityPanel=page.getByRole('region',{name:'후보 품질 검수'});
 await qualityPanel.getByText('사실 수정 필요 2건').waitFor();
 assert.deepEqual(await qualityPanel.getByRole('heading',{level:4}).allTextContents(),['사실 수정 필요 2건']);
 await qualityPanel.getByRole('button',{name:'해당 문장 편집'}).first().click();
 assert.equal(await page.locator('#summaryKo').evaluate(n=>n===document.activeElement),true);
 await qualityPanel.getByRole('button',{name:'수정안 초안에 적용'}).first().click();
 await page.waitForFunction(v=>document.querySelector('#summaryKo').value===v,quality[0].after);
 await page.locator('#summaryJa').fill('手入力の要約');
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('[aria-label="후보 품질 검수"] button')).filter(b=>b.textContent==='수정안 초안에 적용')[1]?.disabled);
 await qualityPanel.getByText('선택적 표현 개선 1건',{exact:true}).click();
 await qualityPanel.getByRole('button',{name:'현재 문구 유지'}).last().click();
 assert.equal(await page.locator('#summaryJa').inputValue(),'手入力の要約');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.deepEqual(browserErrors,[]);await page.close();console.log('PASS '+width+'px: operator selection, single dispatch, source quote, draft only, sentence focus, stale edit, no overflow');
 }
 for(const width of [1280,360]){
   await checkHistoricalBatch(browser,width);
   await checkHistoricalBatch(browser,width,width===360?'privacy':'language');
   await checkHistoricalBatch(browser,width,'postfix');
   await checkHistoricalBatch(browser,width,'diagnostics');
   await checkHistoricalBatch(browser,width,'addedOpening');
   await checkHistoricalBatch(browser,width,'oldContext');
   await checkMixedRetry({browser,width,origin,respond,assistanceRequest});
   for(const single of [false,true])await checkManualRetry({browser,width,origin,respond,assistanceRequest,single,diagnostics:receiptFixture()});
 }
 }
 }
 }
 }finally{await browser.close();}
}

// A legacy worker returned counts and failure IDs but no frozen job IDs.
function receiptFixture(){
  const file=process.env.LOCAL_TEST_RECEIPTS;
  return JSON.parse(file?readFileSync(file,'utf8'):execFileSync('python',['-B',path.join(root,'scripts/test_scoped_translation_evidence.py'),'--receipts'],{encoding:'utf8'}));
}
function historicalFixture(reconciled=false,evidence=false){
 const uid=n=>'22000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const failed=[0,3,5];
 const rows=Array.from({length:11},(_,i)=>({job:uid(i),item:uid(100+i),
   title:i===8?'합성 삼청각':i===9?'합성 자개':i===10?'합성 한강':'합성 축제 '+i,
   status:failed.includes(i)?'failed':i<9?'completed':'queued',
   candidate:!failed.includes(i)&&i<9?(i===8?workshop.id:uid(200+i)):null,quality:i===8?'incomplete':'complete'}));
 const old={requestId:uid(999),command:{kind:'ai',source:'all',limit:'all'},state:'stopped',code:'common_failure',
   counts:{selected:11,processed_items:9,completed:6,failed:3,unprocessed:2},sourceResults:[],
   failures:failed.map(i=>({sequence:i+1,source:'seoul_culture_portal',sourceItemId:rows[i].item,
     terminationConfirmed:true,flow:'continued',stopStage:null,detail:{code:'ai_schema_error',stage:'translation',rule:'unknown',reason:'unknown'}}))};
 Object.assign(old.failures[0].detail,{rule:'cell_date_time',reason:'added',location:{field:'body',table:1,row:1,column:1},
   koExcerpt:'개막공연',jaExcerpt:'開幕公演 2026年12月7日',expected:null,actual:['date',2026,12,7]});
 const scheduleFailure=JSON.parse(execFileSync('python',['-B',path.join(root,'scripts/test_common_schedule.py'),'--ui-diagnostic'],{encoding:'utf8'}));
 old.failures[2].detail=scheduleFailure;
 if(evidence){
   const records=receiptFixture();
   const keys=evidence==='addedOpening'?['added_opening','ambiguous','missing']:evidence==='oldContext'?['old_dance','old_skate','hidden']:evidence==='diagnostics'?['ambiguous','outside','legacy_column']:evidence==='postfix'?['missing_friday','minute','rollover']:
     [evidence==='privacy'?'hidden':'language','legacy','named'];
   old.failures.forEach((row,i)=>{row.detail=records[keys[i]];});
 }
 let claims=0,qualityState={started:true,result:null},authenticated=false;
 const portal=structuredClone(workshop);portal.source.name='seoul_culture_portal';portal.content.titleKo='합성 삼청각';
 if(reconciled)qualityState={started:true,result:null,legacyRecovery:true,retryAllowed:true};
 return {
   get claims(){return claims;},
   confirmRetirement(){qualityState={started:true,result:null,legacyRecovery:true,retryAllowed:true};},
   reply(url,method,body){
     if(url.pathname==='/fixture-pc/status')return json({busy:false,run:old});
     if(url.pathname==='/api/admin/ai-queue')return json({mode:'database',items:[],observed:[],hasMore:false,offset:0,waitingTotal:2,checkedAt:'2026-12-08T02:00:00Z'});
     if(url.pathname==='/api/admin/review-assistance'&&method==='POST'){
       const input=JSON.parse(body);
       if(input.kind==='batch_status')return json(rows);
       assert.equal(input.kind,'quality_retry');assert.equal(input.id,workshop.id);
       if(!qualityState.retryAllowed)return json({code:'conflict'},{status:409});
       authenticated=true;return json({run:input.run});
     }
     if(url.pathname==='/api/admin/review-assistance'&&url.searchParams.get('kind')==='quality')return json(qualityState);
     if(url.pathname==='/api/admin/review/candidates/'+portal.id)return json({mode:'database',item:portal});
     if(url.pathname==='/fixture-pc/run'){
       assert.ok(authenticated);assert.equal(grant.command.kind,'quality_retry');claims++;
       qualityState={started:true,result:[]};
       return json({busy:false,run:{requestId:grant.requestId,command:grant.command,state:'completed',code:'completed',counts:{completed:1}}});
     }
     return null;
   }
 };
}

async function checkHistoricalBatch(browser,width,evidence=false){
 const fixture=historicalFixture(false,evidence),page=await browser.newPage({viewport:{width,height:820}});
 page.setDefaultTimeout(6000);
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==origin)return route.abort();
   const reply=fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
   return route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)}).catch(()=>{});
 });
 try{
   await page.goto(origin);const button=name=>page.getByRole('button',{name,exact:true});
   await button('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
   await button('AI 작업 대기').click();
   await page.getByRole('heading',{name:'후보 생성 6건 (품질 검수 완료 5건 · 미완료 1건) · 번역 실패 3건 · 미처리 2건'}).waitFor();
   await page.getByText(/합성 한강 · 현재 대기 목록 대조/).waitFor();
   if(evidence){
     const open=async i=>{const row=page.locator('summary').filter({hasText:'합성 축제 '+i+' · 번역 실패 근거'});await row.click();return row.locator('..');};
     if(evidence==='addedOpening'){
       const added=await open(0);
       for(const label of ['일본어에 예외 시작 시각 추가 (ai_schema_error)','금·토요일 예외 시작 시각',
           '한국어 · 미기재','일본어 · 10:00','한국어 구절 · 금,토 ~24:30','일본어 구절 · 10時～翌日0時30分']){
         await added.getByText(label,{exact:true}).waitFor();
       }
       const ambiguous=await open(3);
       await ambiguous.getByText(/대응 일정 확인 필요/).waitFor();
       assert.doesNotMatch(await ambiguous.innerText(),/일본어에 예외 시작 시각 추가/);
       await (await open(5)).getByText('일본어 판독 · 대응값 없음',{exact:true}).waitFor();
       assert.equal(fixture.claims,0);
       console.log('PASS '+width+'px added exception opening, ambiguous scope, and absent schedule');
       return;
     }
     if(evidence==='oldContext'){
       const dance=await open(0);
       await dance.getByText(/일본어 본문 · 37줄 · 14열/).waitFor();
       await dance.getByText('안전하게 인용할 수 있는 표현 범위 밖').waitFor();
       assert.doesNotMatch(await dance.innerText(),/구역 미확인|일반 본문에서|메뉴명·검색어|검출된 한글 ·/);
       const skate=await open(3);
       await skate.getByText(/일본어 일정 후보 2 · 금·토요일 종료 다음 날 00:30/).waitFor();
       assert.match(await skate.innerText(),/대응 일정 확인 필요/);
       const hidden=await open(5);
       await hidden.getByText(/구역 미확인/).waitFor();
       await hidden.getByText('민감정보 보호로 구절 생략').waitFor();
       assert.equal(fixture.claims,0);
       console.log('PASS '+width+'px historical receipts unchanged and new protected context');
       return;
     }
     if(evidence==='diagnostics'){
       const schedule=await open(0);
       await schedule.getByText(/대응 일정 확인 필요/).waitFor();
       await schedule.getByText(/한국어 일정 후보 2 · 금·토요일 종료 다음 날 00:30/).waitFor();
       await schedule.getByText(/일본어 일정 후보 1 · 요일 미확인 10:00 → 다음 날 00:30/).waitFor();
       await (await open(3)).getByText('안전하게 인용할 수 있는 표현 범위 밖').waitFor();
       await (await open(5)).getByText('당시 검출 구절 미기록').waitFor();
       assert.equal(fixture.claims,0);
       console.log('PASS '+width+'px separate schedule candidates and explicit/legacy omission');
       return;
     }
     if(evidence==='postfix'){
       const friday=await open(0);
       await friday.getByText('한국어 판독 · 금요일 종료 다음 날 00:30',{exact:true}).waitFor();
       await friday.getByText('일본어 판독 · 대응값 없음',{exact:true}).waitFor();
       for(const [id,quote,reading] of [[3,'10時～翌日0時45分','다음 날 00:45'],[5,'10時～0時30分','00:30']]){
         const failure=await open(id);
         await failure.getByText('한국어 구절 · 금,토 ~24:30',{exact:true}).waitFor();
         await failure.getByText('일본어 구절 · '+quote,{exact:true}).waitFor();
         await failure.getByText('한국어 판독 · 금·토요일 종료 다음 날 00:30',{exact:true}).waitFor();
         await failure.getByText('일본어 판독 · 금·토요일 10:00 → '+reading,{exact:true}).waitFor();
       }
       assert.equal(fixture.claims,0);
       console.log('PASS '+width+'px postfix weekday omission, changed minute and lost next-day qualifier');
       return;
     }
     const missing=await open(5);
     await missing.getByText('일정 대상 · 공연 A',{exact:true}).waitFor();
     await missing.getByText('한국어 판독 · 기본 운영 시간 10:00 → 21:30',{exact:true}).waitFor();
     await missing.getByText('일본어 판독 · 대응값 없음',{exact:true}).waitFor();
     await (await open(3)).getByText('당시 검출 구절 미기록',{exact:true}).waitFor();
     const language=await open(0);
     await language.getByText(/일본어 본문.*37줄/).waitFor();
     if(width===360)await language.getByText('민감정보 보호로 구절 생략',{exact:true}).waitFor();
     else{
       await language.getByText('검출된 한글 · 사전예약',{exact:true}).waitFor();
       await language.getByText(/일본어 문맥 · .*案内は사전예약です/).waitFor();
     }
     assert.equal(fixture.claims,0);
     console.log('PASS '+width+'px scoped schedule and residual Hangul receipts, read-only');
     return;
   }
   const legacyEvidence=page.locator('summary').filter({hasText:'합성 축제 3 · 번역 실패 근거'});
   await legacyEvidence.click();await legacyEvidence.locator('..').getByText(/당시 세부 사유 미기록/).waitFor();
   const changed=page.locator('summary').filter({hasText:'합성 축제 0 · 번역 실패 근거'});
   await changed.click();
   await changed.locator('..').getByText('한국어 구절 · 개막공연',{exact:true}).waitFor();
   await changed.locator('..').getByText('일본어 구절 · 開幕公演 2026年12月7日',{exact:true}).waitFor();
   await changed.locator('..').getByText('한국어 판독 · 대응하는 일정값 미검출',{exact:true}).waitFor();
   await changed.locator('..').getByText('일본어 판독 · 2026.12.7',{exact:true}).waitFor();
   const overnight=page.locator('summary').filter({hasText:'합성 축제 5 · 번역 실패 근거'});
   await overnight.click();
   const detail=overnight.locator('..');
   await detail.getByText('한국어 판독 · 수·목요일 18:15 → 다음 날 01:05',{exact:true}).waitFor();
   await detail.getByText('일본어 판독 · 수·목요일 18:15 → 다음 날 01:06',{exact:true}).waitFor();
   assert.ok(await detail.getByText(/^한국어 구절 · .*01:05/).isVisible());
   assert.ok(await detail.getByText(/^일본어 구절 · .*1時6分/).isVisible());
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await button('저장된 후보 열기').click();
   await page.getByText('검수 시작 기록이 있고 완료 결과가 없습니다. 최신 기록을 확인하세요.').waitFor();
   assert.equal(await button('품질 검수만 다시 실행').count(),0);
   assert.equal(fixture.claims,0);
   fixture.confirmRetirement();
   await button('검수 결과 다시 확인').click();
   await button('품질 검수 1회 다시 요청').evaluate(b=>{b.click();b.click();});
   await page.getByRole('region',{name:'후보 품질 검수'}).getByText('점검 완료 · 지적 없음').waitFor();
   assert.equal(fixture.claims,1);
   console.log('PASS '+width+'px legacy 6/5/1 + 3 + 2, read-only open, exact portal candidate, unknown blocks replay, quality-only double click dispatched once');
 }finally{await page.close();}
}
