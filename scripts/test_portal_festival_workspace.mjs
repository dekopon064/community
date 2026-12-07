// Runs the actual review workspace against isolated SQL snapshots and in-memory RPCs.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {bundle,require,root} from './fixtures/review-workspace-bundle.mjs';
const {databaseItem}=await import('../app/lib/review/database-dto.ts');
const {classificationRequest}=await import('../app/lib/review/classification-handler.ts');
const {ClassificationStore}=await import('../app/lib/review/classification-store.ts');
const {DatabaseReviewStore}=await import('../app/lib/review/database-store.ts');
const {aiReview,aiReviewView}=await import('../app/lib/review/ai-review.ts');
const {festivalFactFields}=await import('../app/lib/review/festivalFactFields.ts');
const {festivalSessionReview}=await import('../app/lib/review/festivalSessions.ts');
const preview=process.argv.includes('--preview');
// Keep relative schedule decisions reproducible in both processes. Keep elapsed
// time advancing for the browser, RPC timeouts and Playwright.
function installFixtureClock(){
  const now=Date.now.bind(Date);
  const offset=Date.parse('2026-12-07T12:00:00+09:00')-now();
  Date.now=()=>now()+offset;
}
installFixtureClock();
const cssFile=path.join(root,'app/globals.css');
const css=(await require('postcss')([require('@tailwindcss/postcss')({base:root})]).process(await readFile(cssFile,'utf8'),{from:cssFile})).css;

async function harness(dance,loseReply=false,conflict=false,missingTopic=false,magokAnswer='',performance=''){
  const file=performance?(performance==='single'?'dance-single-fixture.json':'dance-dual-fixture.json'):magokAnswer?'magok-festival-fixture.json':dance?'dance-festival-fixture.json':'festival-candidate-fixture.json';
  const fixture=JSON.parse(await readFile(path.join(root,'.next/cache',file),'utf8'));
  const {before,ready,native}=fixture;
  if(conflict){
    const alt='전체 행사 시간: 11:00~19:00\n개막공연 2026.12.7.(월) 19:00. 개막공연 2026.12.7.(월) 18:00.';
    const review=native.collectionReview;
    native.source.body='[상세 본문] description\n개막공연을 선보입니다. 입장은 사전예약 필수입니다.\n입장은 예약 없이 가능합니다.\n\n[이미지 대체텍스트 · 이미지 대조 필요] poster_text\n'+alt;
    review.issues.find(i=>i.field==='poster_text').evidence=[alt];
    review.issues.find(i=>i.field==='scope').evidence=[alt];
    review.issues.find(i=>i.field==='hours').evidence=['11:00~20:30',alt];
  }
  const item=databaseItem(native,'facts',native.id);
  const job=aiReview(fixture.queueReview,fixture.queued.jobId);
  assert.equal(aiReviewView(job,job.jobId).sourceName,'seoul_culture_portal');
  let current=missingTopic?{...before,filters:{...before.filters,topic:{status:'unknown',value:null}}}:before;
  let drafts=0,writes=0,origin;
  const rpc=async(name,args)=>{
    if(name==='admin_review_classification_detail')return {data:current};
    if(name==='admin_review_detail')return {data:args.p_kind==='candidates'?fixture.candidate:native};
    if(name==='admin_portal_candidate_session_notices')return {data:fixture.notices};
    if(name==='admin_review_reclassify'&&missingTopic){
      assert.deepEqual(args.p_filters,before.filters);
      assert.deepEqual(args.p_facts,before.facts);
      current={...before,classificationVersion:2,note:args.p_note,version:'e'.repeat(64)};
      return {data:current};
    }
    if(args.p_notices){
      assert.equal(name,'admin_save_portal_session_review');
      assert.ok(args.p_finish);
      if(performance)assert.deepEqual(args.p_notices,fixture.notices);
    }else assert.equal(name,'admin_save_portal_fact_values');
    if(args.p_version!==current.version || current.ready)return {error:{code:'PT409'}};
    assert.equal(args.p_classification_version,missingTopic?2:1);
    const progress={values:args.p_values,overall:args.p_overall,sessions:args.p_sessions};
    if(!args.p_finish){
      drafts++;
      current={...current,version:'d'.repeat(64),portalProgress:progress};
    }else{
      if(conflict&&!preview)assert.deepEqual(progress.values,{'portal_information_conflict:booking':'입장은 사전예약 필수','portal_information_conflict:hours':'11:00~20:30'});
      if(performance&&!preview){
        assert.equal(progress.overall,'11:00~20:30');
        assert.match(progress.sessions,/개막공연 19:00/);
        assert.match(progress.sessions,/2026-12-08 탈춤 2회차 15:00~15:50/);
        assert.deepEqual(progress.values,{});
        assert.equal(progress.sessions.includes('춤.씬'),performance==='single');
      }else if(magokAnswer&&!preview){
        assert.deepEqual(progress,{values:{'portal_information_conflict:hours_ab':'경관조성 매일 '+magokAnswer},overall:'',sessions:'2026-11-27 점등식 행사 종료 시각 19:00'});
        assert.equal(args.p_notices.length,1);
      }else if(!preview){
        assert.equal(progress.overall,dance?'11:00~20:30':'15:00~19:30');
        assert.equal(progress.sessions,conflict?'':missingTopic?'2026-12-07 개막공연 19:00':dance?'개막공연 2026.12.7.(월) 19:00':'탱고 체험 15:30~17:30\n본 공연 18:00~19:30 (본 공연)');
      }
      writes++;
      current={...ready,note:current.note,classificationVersion:current.classificationVersion,portalProgress:progress};
    }
    return {data:current};
  };
  const deps={authorize:async()=>({userId:'00000000-0000-4000-8000-000000000001'}),store:()=>new ClassificationStore({rpc})};
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,origin);
      if(req.method==='POST' && req.headers.origin!==origin){res.writeHead(403).end();return;}
      if(url.pathname==='/'){
        res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
        res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><title>축제 사실 확인 · 로컬 합성 화면</title><main class="mx-auto max-w-7xl p-4"><p>로컬 합성 자료</p><div id="root"></div></main><script src="/bundle.js"></script></html>');return;
      }
      if(url.pathname==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'}).end('('+installFixtureClock.toString()+')();\n'+bundle);return;}
      if(url.pathname==='/style.css'){res.writeHead(200,{'content-type':'text/css'}).end(css);return;}
      let json={report:null};
      if(url.pathname==='/api/admin/review'){
        const items=current.ready?[]:[{id:item.id,title:item.source.title,sourceName:item.source.name,status:'open',reasons:item.reasons}];
        const visible=url.searchParams.get('kind')==='candidates'?(fixture.candidate?[{id:fixture.candidate.id,title:item.source.title,sourceName:item.source.name,status:'pending',reasons:[]}]:[]):items;
        json={items:visible,offset:0,total:visible.length,hasMore:false,mode:'local-fixture'};
      }else if(url.pathname==='/api/admin/ai-queue'){
        json={mode:'local-fixture',checkedAt:'2026-12-07T03:00:00Z',items:current.ready?[fixture.queued]:[],observed:[],offset:0,waitingTotal:current.ready?1:0,hasMore:false};
      }else if(fixture.candidate && url.pathname.endsWith('/candidates/'+fixture.candidate.id)){
        json={mode:'local-fixture',item:await new DatabaseReviewStore({rpc}).get('candidates',fixture.candidate.id)};
      }else if(url.pathname.endsWith('/facts/'+item.id))json={mode:'local-fixture',item};
      else if(url.pathname.endsWith('/review-classification/'+item.id)){
        const parts=[];
        for await(const chunk of req)parts.push(chunk);
        const post=req.method==='POST';
        const reply=await classificationRequest(new Request(url,post?{method:'POST',headers:{origin,'content-type':'application/json'},body:Buffer.concat(parts).toString()}:{}),item.id,deps);
        if(post&&loseReply){res.destroy();return;}
        res.writeHead(reply.status,{'content-type':'application/json'}).end(await reply.text());return;
      }
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(json));
    }catch(e){console.error(e);res.writeHead(500).end();}
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(preview?Number(process.env.PORTAL_PREVIEW_PORT||(conflict?4479:4478)):14477,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  return {origin,item,server,counts:()=>[drafts,writes]};
}

if(preview){
  console.log('Local synthetic review: '+(await harness(true,false,process.argv.includes('--conflict'),false,process.argv.includes('--magok'),process.argv.includes('--performance')?'dual':'')).origin);
}else{
  const {before,native,ready}=JSON.parse(await readFile(path.join(root,'.next/cache/dance-festival-fixture.json'),'utf8'));
  const {native:magok,before:magokDetail}=JSON.parse(await readFile(path.join(root,'.next/cache/magok-festival-fixture.json'),'utf8'));
  const magokFields=(source,today='2026-12-07')=>festivalFactFields(source.collectionReview,source.source.body,magokDetail,today);
  console.log('Magok review fields:',magokFields(magok).map(f=>f.label));
  assert.equal(magokFields(magok).length,1);
  const consistent=structuredClone(magok);
  consistent.source.body=consistent.source.body.replace('23:00','22:00');
  assert.deepEqual(magokFields(consistent),[]);
  const facility=structuredClone(consistent);
  facility.collectionReview.festival.facilityOnly=true;
  assert.ok(magokFields(facility).some(f=>f.issue.field==='scope'));
  const contrasting=structuredClone(consistent);
  contrasting.source.body=contrasting.source.body.replace('제3회', '점등식은 예약 없이 관람합니다. 공예 체험은 사전예약 필수입니다.\n제3회');
  assert.deepEqual(magokFields(contrasting),[]);
  contrasting.source.body=contrasting.source.body.replace('점등식은 예약 없이', '공예 체험은 예약 없이');
  assert.equal(magokFields(contrasting).filter(f=>f.issue.field==='booking').length,1);
  const disputes=magokFields(magok,'2026-11-27');
  assert.deepEqual(disputes.map(q=>q.title),['경관조성 매일 종료 시각 확인']);
  const ceremony=festivalSessionReview(magok.collectionReview,magok.source.body).conflicts;
  assert.equal(ceremony.length,1);
  assert.match(ceremony[0].subject,/2026-11-27 점등식/);
  assert.deepEqual(new Set(ceremony[0].evidence.map(e=>e.time)),new Set(['18:00','18:30']));
  const ambiguous=structuredClone(magok);
  const basic=ambiguous.collectionReview.festival.fields.find(f=>f.field==='hours');
  basic.value+=' / 야외공연: 매일 17:00~20:00';
  assert.equal(magokFields(ambiguous).filter(f=>f.issue.field==='hours'&&!f.fixedOptions).length,0);
  console.log('PASS separate fact-review and candidate-review clocks, facility-only and activity-specific booking conditions');
  function disputed(field,basic,poster){
    const issue={code:'portal_information_conflict',field,evidence:[basic,poster]};
    const review={...native.collectionReview,issues:[issue],festival:{...native.collectionReview.festival,fields:[{field,value:basic}]}};
    const body='[이미지 대체텍스트 · 이미지 대조 필요] poster_text\n'+poster;
    return festivalFactFields(review,body,{...before,sourceReasons:[issue.code]}).find(f=>f.key===issue.code+':'+field);
  }
  assert.equal(disputed('hours','11:00~20:30','개막공연 2026.12.7.(월) 19:00. 개막공연 2026.12.8.(화) 18:00.'),undefined);
  assert.equal(disputed('hours','11:00~20:30','17:00~19:00'),undefined);
  assert.equal(disputed('hours','평일 11:00~20:30 / 주말 12:00~18:00','17:00~19:00'),undefined);
  assert.deepEqual(disputed('hours','11:00~20:30','전체 행사 시간: 11:00~19:00').options.map(o=>o.value),['11:00~20:30','11:00~19:00']);
  assert.deepEqual(disputed('fee','무료','입장료: 5,000원').options.map(o=>o.value),['무료','5,000원']);
  assert.deepEqual(disputed('venue','행사장 A','문의처: 사무실 B').options,[]);
  function sessionReview(poster,detail=''){
    const fields=[{field:'hours',value:'11:00~20:30'},{field:'period',value:'2026-12-07 ~ 2026-12-08'}];
    const review={issues:[],festival:{fields}};
    return festivalSessionReview(review,'[상세 본문] description\n'+detail+'\n\n[이미지 대체텍스트 · 이미지 대조 필요] poster_text\n'+poster);
  }
  assert.deepEqual(sessionReview('도슨트&공연 12.7.(월) 남산국악당 로비 12.8.(화) 남산국악당 로비 1회차: 15:00~15:40 1회차: 14:00~14:40'),{sessions:[],conflicts:[]});
  const separateVenues=sessionReview('가을 공연 12.7.(월) 19:00 남산국악당 공연장','가을 공연 12.7.(월) 17:00 천우각 무대');
  assert.deepEqual(separateVenues.conflicts,[]);
  assert.equal(separateVenues.sessions.length,2);
  assert.deepEqual(sessionReview('가을 공연 12.7.(월) 19:00','전체 행사 시간: 11:00~18:00').sessions,['2026-12-07 가을 공연 19:00']);
  assert.deepEqual(sessionReview('특별 공연 12.7.(월) 21:00').sessions,['2026-12-07 특별 공연 21:00']);
  assert.deepEqual(sessionReview('개막공연 12.7.(월) 19:00','신청 마감: 12.7.(월) 17:00').conflicts,[]);
  const alternateTitle=sessionReview('다시 만나는 춤 (가을 특별 공연) 초청 무용수가 함께합니다. 12.7.(월) 19:00','다시 만나는 춤 (가을 특별 공연)\n12.7.(월) 17:00');
  const {festivalHours}=await import('../app/lib/review/portalReading.ts');
  for(const value of ['2026.12.31.(목) 23:15 ~ 2027.1.1.(금) 00:25','프로그램별 상이','평일 11:00~20:30 / 주말 12:00~18:00'])
    assert.equal(festivalHours({issues:[],festival:{fields:[{field:'hours',value}]}},'').overall,value);
  assert.equal(alternateTitle.conflicts.length,1);
  assert.equal(sessionReview('가을 공연 12.7.(월) 15:00. 가을 공연 12.7.(월) 17:00').conflicts.length,0);
  const end=sessionReview('가을 공연 12.7.(월) 17:00~19:00','가을 공연 12.7.(월) 17:00~20:00');
  assert.equal(end.conflicts[0].endpoint,'종료 시각');
  assert.deepEqual(end.sessions,['2026-12-07 가을 공연 시작 시각 17:00']);
  console.log('PASS separate venues, ambiguous table, explicit overall conflict and another titled performance');
  const command={facts:before.facts,filters:before.filters,note:before.note,revision:before.revision,version:before.version,classificationVersion:0};
  const actor='00000000-0000-4000-8000-000000000001';
  const calls=[];
  const store=new ClassificationStore({rpc:async(name,args)=>{
    calls.push(name);
    if(name==='admin_review_reclassify')return {data:before};
    if(name==='admin_review_detail')return {data:native};
    assert.equal(name,'admin_save_portal_fact_values');assert.equal(args.p_finish,true);
    return {data:ready};
  }});
  assert.ok((await store.save(before.id,command,actor)).ready);
  assert.deepEqual(calls,['admin_review_reclassify','admin_review_detail','admin_save_portal_fact_values']);
  for(const [detail,source] of [
    [{...before,portalQueueAllowed:false},native],[{...before,ready:true},native],
    [{...before,editable:false},native],[before,{...native,collectionReview:{...native.collectionReview,observedRevision:'a'.repeat(64)}}]
  ]){
    const guard=new ClassificationStore({rpc:async(name)=>{
      if(name==='admin_review_classification_detail')return {data:detail};
      assert.equal(name,'admin_review_detail');return {data:source};
    }});
    await assert.rejects(guard.saveFestivalFacts(before.id,{...command,classificationVersion:1,overall:'11:00~20:30',sessions:'',values:{}},actor),e=>e.code==='conflict');
  }
  console.log('PASS classification save to queue and four protected states');
  const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const mobile of [false,true])for(const choice of ['single','dual']){
      const {server,item,origin,counts}=await harness(true,mobile,false,false,'',choice);
      const page=await browser.newPage({viewport:{width:mobile?360:1280,height:850}});
      try{
        await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
        await page.goto(origin);
        await page.getByRole('button',{name:item.source.title}).first().click();
        const submit=page.getByRole('button',{name:'사실 저장·재평가',exact:true});
        await submit.waitFor();
        await page.getByText('전체 행사 시간 · 11:00~20:30',{exact:true}).waitFor();
        await page.getByText('개최 기간 · 2026-12-07 ~ 2026-12-08',{exact:true}).waitFor();
        assert.equal(await page.getByRole('group',{name:'2026-12-08 춤.씬 시작 시각'}).count(),0);
        await page.getByText('AI 대기 전 확인할 항목 0건',{exact:true}).waitFor();
        assert.deepEqual(counts(),[0,0]);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await submit.evaluate(b=>{b.click();b.click();});
        if(mobile)await page.getByRole('button',{name:/저장 상태 확인/}).click();
        await page.getByText('남은 0건',{exact:true}).waitFor();
        await page.getByRole('button',{name:'AI 작업 대기',exact:true}).click();
        const entry=page.getByRole('region',{name:'AI 작업 대기',exact:true}).getByText(item.source.title,{exact:true});
        await entry.waitFor();assert.equal(await entry.count(),1);assert.deepEqual(counts(),[0,1]);
        await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
        await page.getByRole('button',{name:item.source.title}).first().click();
        const review=page.getByRole('region',{name:'공연 시각 검수'});
        if(choice==='dual'){
          await review.getByText('2026-12-08 춤.씬 · 시작 시각').waitFor();
          await review.getByText('상세 본문 · 17:00').waitFor();
          await review.getByText('포스터 대체문구 1 · 19:00').waitFor();
          assert.equal(await review.locator('blockquote').count(),2);
          await review.scrollIntoViewIfNeeded();
          await page.screenshot({path:path.join(root,'.next/cache','dance-candidate-'+(mobile?'mobile':'desktop')+'.png')});
        }else{
          await page.getByRole('button',{name:'수정 저장',exact:true}).waitFor();
          assert.equal(await review.count(),0);
        }
        console.log('PASS Dance actual formatting, '+choice+', '+(mobile?'360px lost reply':'1280px')+', 1 queued job');
      }finally{await page.close();await new Promise(resolve=>server.close(resolve));}
    }
    for(const mobile of [false,true])for(const [choice,answer] of [['22:00','17:00~22:00'],['23:00','17:00~23:00'],['종료 시각 생략','17:00부터 (종료 시각 생략)']]){
      const {server,item,origin,counts}=await harness(true,mobile,false,false,answer);
      const page=await browser.newPage({viewport:{width:mobile?360:1280,height:850}});
      try{
        await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
        await page.goto(origin);
        await page.getByRole('button',{name:item.source.title}).first().click();
        await page.getByText('AI 대기 전 확인할 항목 1건',{exact:true}).waitFor();
        await page.getByRole('button',{name:/경관조성.*종료 시각 확인/}).click();
        const question=page.getByRole('group',{name:/경관조성.*종료 시각 확인/});
        assert.equal(await question.getByRole('radio').count(),3);
        assert.equal(await question.getByRole('radio',{checked:true}).count(),0);
        await question.getByText('점등식 행사 · 2026-11-27 하루 진행 (종료)').waitFor();
        await question.getByText('축제 기간 2026-11-27 ~ 2026-12-28').waitFor();
        assert.equal(await page.getByText('어떤 활동에 예약이 필요한가요?',{exact:true}).count(),0);
        assert.equal(await page.getByText('어떤 문화·체험 활동이 열리나요?',{exact:true}).count(),0);
        const quotes=question.locator('xpath=ancestor::section[1]').locator(':scope > ul > li');
        assert.match(await quotes.first().innerText(),/기본 정보.*22:00/s);
        assert.match(await quotes.last().innerText(),/상세 본문.*23:00/s);
        const [left,right]=await Promise.all([quotes.first().boundingBox(),quotes.last().boundingBox()]);
        assert.ok(mobile?left.y<right.y:left.x<right.x&&left.y===right.y);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await page.screenshot({path:path.join(root,'.next/cache',mobile?'magok-mobile.png':'magok-desktop.png'),fullPage:true});
        await question.getByRole('radio',{name:new RegExp(choice)}).check();
        await page.getByText('AI 대기 전 확인할 항목 0건',{exact:true}).waitFor();
        await page.getByRole('button',{name:'사실 저장·재평가',exact:true}).evaluate(b=>{b.click();b.click();});
        if(mobile)await page.getByRole('button',{name:/저장 상태 확인/}).click();
        await page.getByText('남은 0건',{exact:true}).waitFor();
        await page.getByRole('button',{name:'AI 작업 대기',exact:true}).click();
        const entry=page.getByRole('region',{name:'AI 작업 대기',exact:true}).getByText(item.source.title,{exact:true});
        await entry.waitFor();
        assert.equal(await entry.count(),1);
        assert.deepEqual(counts(),[0,1]);
        console.log('PASS Magok '+choice+': 1 blocker -> 0, 1 queued job; '+(mobile?'360px lost reply':'1280px'));
      }finally{await page.close();await new Promise(resolve=>server.close(resolve));}
    }
    const initial=await harness(true,false,false,true);
    const initialPage=await browser.newPage();
    try{
      await initialPage.route('**/*',r=>new URL(r.request().url()).origin===initial.origin?r.continue():r.abort());
      await initialPage.goto(initial.origin);
      await initialPage.getByRole('button',{name:initial.item.source.title,exact:false}).first().click();
      await initialPage.locator('section[aria-label="분류에 필요한 입력"] button').first().click();
      await initialPage.locator('[data-filter-key="topic"] select').selectOption('festival_exchange');
      const applyDraft=initialPage.getByRole('button',{name:'초안에 적용',exact:true});
      if(await applyDraft.isVisible())await applyDraft.click();
      const save=initialPage.getByRole('button',{name:'사실 저장·재평가',exact:true});
      await save.click({timeout:5000}).catch(async error=>{
        throw new Error(error.message+'\n'+await initialPage.getByRole('region',{name:'선택한 항목 검토'}).innerText());
      });
      await initialPage.getByText('남은 0건',{exact:true}).waitFor({timeout:8000});
      assert.deepEqual(initial.counts(),[0,1]);
      console.log('PASS missing classification topic: one standard save, empty optional sessions, one job');
    }finally{await initialPage.close();await new Promise(resolve=>initial.server.close(resolve));}
    for(const scenario of ['yongsan','dance','conflict'])for(const lose of [false,true]){
      const dance=scenario!=='yongsan', conflict=scenario==='conflict';
      const {server,item,origin,counts}=await harness(dance,lose,conflict);
      const page=await browser.newPage({viewport:{width:lose?360:1280,height:850}});
      try{
        await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
        page.setDefaultTimeout(10000);
        const open=()=>page.getByRole('button',{name:item.source.title,exact:false}).first().click();
        await page.goto(origin);
        await open();
        const form=page.getByRole('group',{name:'축제 사실 확인 마치기'});
        const questions=page.getByRole('region',{name:'서울문화포털 수집 검토'});
        const boxes=questions.getByRole('checkbox');
        const submit=page.getByRole('button',{name:'사실 저장·재평가',exact:true});
        assert.equal(await page.getByRole('button',{name:/저장된 값으로 AI 대기 등록|확인한 사실 저장/}).count(),0);
        await submit.waitFor();
        const sessions=form.getByLabel(/세부 회차/);
        assert.ok(!await sessions.isVisible());
        assert.equal(await boxes.count(),0);
        assert.match(await (conflict?questions:form).innerText(),dance?/11:00~20:30/:/15:00~19:30/);
        if(conflict){
          await submit.waitFor();
          await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='사실 저장·재평가' && b.disabled));
          assert.equal(await questions.getByRole('textbox').count(),0);
          const timing=questions.locator('fieldset').filter({has:page.getByRole('radio')});
          assert.equal(await timing.getByRole('radio').count(),2);
          assert.equal(await timing.locator(':checked').count(),0);
          assert.match(await timing.innerText(),/포스터 대체문구/);
          await questions.getByRole('button',{name:'확인한 값 입력',exact:true}).click();
          const booking=questions.getByLabel('직접 입력 · 활동별 신청 방법');
          await booking.fill('입장은 사전예약 필수');
          assert.deepEqual(counts(),[0,0]);
          await submit.click();
          if(lose)await page.getByRole('button',{name:/저장 상태 확인/}).click();
          await page.getByText('확인한 사실이 저장됐습니다. 남은 질문을 확인해 주세요.').waitFor();
          assert.deepEqual(counts(),[1,0]);
          await page.reload();await open();await submit.waitFor();
          await page.getByText(/저장된 값 · 신청 방법 · 입장은 사전예약 필수/).click();
          assert.equal(await booking.inputValue(),'입장은 사전예약 필수');
          await timing.getByRole('radio',{name:/11:00~19:00/}).check();
          await timing.getByRole('button',{name:'미확인으로 남기기'}).click();
          await submit.locator('visible=true').waitFor();
          await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='사실 저장·재평가' && b.disabled));
          await timing.getByRole('radio',{name:/11:00~20:30/}).check();
          assert.ok(!await timing.getByRole('textbox').count());
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          await page.screenshot({path:path.join(root,'.next/cache',lose?'dance-conflict-mobile.png':'dance-conflict-desktop.png'),fullPage:true});
        }else{
          assert.equal(await questions.getByRole('textbox').count(),0);
          assert.ok(await submit.isEnabled());assert.deepEqual(counts(),[0,0]);
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if(dance)await page.screenshot({path:path.join(root,'.next/cache',lose?'dance-mobile.png':'dance-desktop.png'),fullPage:true});
          await form.getByText('세부 일정 추가(선택)').click();
          if(dance)await sessions.fill('개막공연 2026.12.7.(월) 19:00');
          else{
            assert.equal(await sessions.inputValue(),'탱고 체험 15:30~17:30\n본 공연 18:00~19:30');
            await sessions.fill((await sessions.inputValue())+' (본 공연)');
          }
        }
        await submit.click({trial:true});
        // Dispatch two clicks before the disabled state can render.
        await submit.evaluate(button=>{button.click();button.click();});
        if(lose)await page.getByRole('button',{name:/저장 상태 확인/}).click();
        await page.getByText('사실 확인을 마치고 AI 작업 대기에 등록했습니다.').waitFor();
        await page.getByText('남은 0건',{exact:true}).waitFor();
        await page.getByRole('button',{name:'AI 작업 대기',exact:true}).click();
        const row=page.getByRole('region',{name:'AI 작업 대기',exact:true}).getByText(item.source.title,{exact:true});
        await row.waitFor();assert.equal(await row.count(),1);assert.deepEqual(counts(),[conflict?1:0,1]);
        console.log('PASS '+scenario+' · '+item.source.title+' · '+(lose?'360px, lost replies':'1280px'));
      }finally{await page.close();await new Promise(resolve=>server.close(resolve));}
    }
  }finally{await browser.close();}
}
