// Offline workspace, real source adapters and filter serializer. The only writable state is this fixture.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {bundle,root,require} from './fixtures/review-workspace-bundle.mjs';

const {locationResearchRequest}=await import('../app/lib/review/location-research-handler.ts');
const {readLocationReview}=await import('../app/lib/review/location-review-store.ts');
const {ContentFilterStore}=await import('../app/lib/review/content-filter-store.ts');
const {DatabaseReviewStore}=await import('../app/lib/review/database-store.ts');
const {listReviews,reviewDetail}=await import('../app/lib/review/handlers.ts');
const {researchLocations}=await import('../app/lib/review/location-research-worker.ts');
const {emptyContentFilters}=await import('../app/lib/contentFilters.ts');
const {locationReport}=await import('../app/lib/review/location-research.ts');
const python=(...args)=>JSON.parse(execFileSync(process.env.MACHIMOA_TEST_PYTHON||'python',['-X','utf8',...args],{cwd:path.join(root,'scripts'),encoding:'utf8'}));
const seoul=python('-c','import json;from test_seoul_review_connections import ui_detail;print(json.dumps(ui_detail()))');
const sample=python('test_myseoul_db.py','--fixtures').fixtures.find(f=>f.name==='online');
const portal=JSON.parse(await readFile(new URL('./fixtures/culture_portal/admin-synthetic.json',import.meta.url)));
const actor='10000000-0000-4000-8000-000000000001';
const place='합성물빛공원', address='서울특별시 강동구 합성길';
const sources=['seoul_reservation','myseoul_program','seoul_culture_portal'];
const venue='교육장: '+place+'\n주소: '+address;
const evidence={place,province:'11',district:'강동구',url:'https://parks.seoul.go.kr/synthetic',excerpt:place+' '+address};
const id=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0');
let records,filters,writes,pages,fail;
function seed(count=17){
  records=new Map();filters=new Map();writes=[];pages=[];fail=false;
  for(let n=1;n<=count;n++){
    const source=n<=6?sources[0]:n===7?sources[1]:sources[2];
    const row=structuredClone(source===sources[2]?portal:seoul);
    row.id=id(n);row.status='open';row.aiStatus='blocked';
    row.source={...row.source,name:source,title:'합성 '+n+' · 개최 지역',body:venue};
    if(source===sources[0])row.facts.description='장소: '+place;
    if(source===sources[1]){
      const facts={...structuredClone(sample.item.myseoul_facts),venue:place,description:venue,delivery_mode:'offline'};
      Object.assign(row,{facts,observedFacts:structuredClone(facts),revision:facts.source_revision,schema:facts.schema_version,profile:'myseoul-program-v1-local',editableFields:[],result:sample.expected,history:[]});
      row.source.url=facts.official_url;
      delete row.filterInfo;
    }
    if(source===sources[2]){
      delete row.collectionReview.festival;
      row.collectionReview.issues=[];
      if(n===11)row.source.body='장소: 서울특별시 종로구 합성전시장, 서울특별시 강동구 합성공원';
      if(n===12)row.source.body='문의처 주소: '+address+'\n신청 방법: 온라인 신청';
      if(n===13){row.source.body='';row.collectionReview.issues=[{field:'poster_text',code:'portal_image_evidence',evidence:[place+'에서 야외 전시가 열립니다.']}];}
    }
    const f={...structuredClone(seoul.filterInfo),id:row.id,revision:row.revision,editable:true,version:row.version};
    if(source===sources[2])f.data=emptyContentFilters('event');
    f.data.location={status:'unknown',value:null};
    if([1,9].includes(n)){
      f.origins.location='operator';
      f.data.location={status:'known',value:{scope:'specific',venues:[{province:'11',district:'강동구',facility:place,address:''}]}};
    }
    if(n!==10)filters.set(row.id,f);
    records.set(row.id,row);
  }
}
const rpc={async rpc(name,p){
  if(fail)throw Error('synthetic read failure');
  const row=records.get(p.p_id), f=filters.get(p.p_id);
  if(name==='admin_review_list'){
    pages.push(p.p_offset);
    const list=[...records.values()].filter(r=>r.status==='open'&&r.aiStatus==='blocked');
    return {data:list.slice(p.p_offset,p.p_offset+p.p_limit).map(r=>({id:r.id,title:r.source.title,sourceName:r.source.name,status:'open',reasons:[]})),error:null};
  }
  if(['admin_program_detail','admin_myseoul_program_detail','admin_review_detail'].includes(name))return {data:structuredClone(row),error:null};
  if(name==='admin_content_filter_detail')return f?{data:structuredClone(f),error:null}:{error:{code:'PT404'}};
  assert.equal(name,'admin_content_filter_save');
  assert.deepEqual(Object.keys(p.p_patch),['location']);assert.equal(p.p_actor,actor);
  assert.equal(p.p_revision,row.revision);assert.equal(p.p_version,row.version);assert.equal(p.p_filter_version,f.filterVersion);
  f.data.location=p.p_patch.location;f.origins.location='operator';f.filterVersion++;f.version=row.version='e'.repeat(64);writes.push(row.id);
  return {data:structuredClone(f),error:null};
}};
const store=new DatabaseReviewStore(rpc);
const deps={authorize:async()=>({userId:actor}),store:()=>store,page:o=>store.list('facts',o),review:(i,s)=>readLocationReview(rpc,i,s),filters:()=>new ContentFilterStore(rpc),allowSynthetic:true,readOfficial:async()=>place+' '+address};
const port=process.argv.includes('--preview')?Number(process.env.LOCATION_PREVIEW_PORT??4456):4455;
const origin='http://127.0.0.1:'+port;
const post=body=>new Request(origin+'/api/admin/location-research',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
async function api(body){const r=await locationResearchRequest(post(body),deps);assert.equal(r.status,200,JSON.stringify(await r.clone().json()));return r.json();}
const list=()=>api({action:'list'});
const investigate=packet=>researchLocations(packet,{ready:async()=>{},investigate:async()=>({status:'suggested',evidence})},{batchId:actor,createdAt:'2026-12-03T00:00:00Z',mode:'synthetic',maxCalls:packet.items.length});
seed();
const initial=await list();
assert.equal(initial.total,17);assert.equal(initial.targets.length,12);
assert.deepEqual(sources.map(s=>initial.targets.filter(t=>t.source===s).length),[5,1,6]);
assert.deepEqual(initial.questions.map(q=>q.id),[id(11),id(12)]);
const school=records.get(id(7));
school.facts.venue=school.observedFacts.venue='';
school.source.body=school.facts.description=school.observedFacts.description='문의처: '+place+' '+address+'\n거주 요건: 서울시민\n온라인 신청: https://example.test/';
assert.ok((await list()).questions.some(q=>q.id===school.id));
seed();
records.get(id(2)).facts.description='만나는 장소는 추후 공지합니다.\n활동 장소: '+place;
assert.ok((await list()).questions.some(q=>q.id===id(2)));
seed();
records.get(id(2)).status='excluded';records.get(id(3)).aiStatus='queued';filters.get(id(4)).origins.location='operator';records.get(id(5)).version='d'.repeat(64);
const changed=await api({action:'prepare',targets:initial.targets});
assert.deepEqual(changed.skipped.map(s=>s.code),['left_queue','left_queue','location_not_editable','version_changed']);
seed();
const prepared=await api({action:'prepare',targets:initial.targets});assert.equal(prepared.items.length,12);
const report=await investigate(prepared);assert.equal(locationReport(report).items.filter(x=>x.status==='suggested').length,12);
const tampered=structuredClone(report);const wrong=tampered.items.find(p=>p.snapshot.source===sources[1]);wrong.evidence={...evidence,district:'종로구',excerpt:place+' 서울특별시 종로구'};
assert.throws(()=>locationReport(tampered));
assert.deepEqual(writes,[]);
filters.get(id(6)).origins.location='operator';records.get(id(14)).aiStatus='queued';records.get(id(15)).version=filters.get(id(15)).version='d'.repeat(64);
const result=await api({action:'apply',report,ids:[2,6,7,8,14,15].map(id)});
assert.deepEqual(result.results.map(x=>x.status),['saved','skipped','saved','saved','skipped','skipped']);assert.deepEqual(writes,[2,7,8].map(id));
assert.equal((await list()).targets.length,7);
seed(33);pages=[];
assert.equal((await list()).targets.length,28);assert.deepEqual(pages,[0,25]);
const overlap=await locationResearchRequest(post({action:'list'}),{...deps,page:async offset=>{
  const rows=await deps.page(offset);return offset===25?[initial.targets[0],...rows].map(r=>r.source?{...r,sourceName:r.source}:r):rows;
}});
const unique=await overlap.json();
assert.equal(unique.total,33);assert.equal(new Set(unique.targets.map(t=>t.id)).size,28);
seed(0);assert.deepEqual(await list(),{total:0,targets:[],questions:[]});
fail=true;assert.notEqual((await locationResearchRequest(post({action:'list'}),deps)).status,200);
seed();
console.log('PASS mixed queue (17/12); role and district evidence; export changes (12/8); partial save (6/3); 33 records in 2 pages; empty/error.');
const {installFixtureWorker,testReviewResultFolds}=await import('./fixtures/test-review-result-folds.mjs');
const catalog=JSON.parse(await readFile(path.join(root,'app/lib/pc-worker/sources.json'),'utf8'));
const foldDemo=process.argv.includes('--fold-demo');
function seedFoldDemo(){
  seed();
  for(const [key,filter] of filters){
    if([15,16,17].some(n=>id(n)===key))continue;
    filter.origins.location='operator';
    filter.data.location=structuredClone(filters.get(id(1)).data.location);
  }
}
const previousReport={id:actor,policy:'1.0',readAt:'2026-12-04T00:00:00Z',
  items:Array.from({length:7},(_,i)=>({id:id(i+1),key:'SYNTHETIC-'+i,title:'합성 판정 '+(i+1),state:'done',
    source:sources[0],queue:'facts',currentStage:'facts',moved:false,reused:true,
    decision:{group:i?'keep':'check',clause:i?'K02':'K01',reason:'보존 원문에서 활동 내용과 참여 조건을 확인했습니다.',
      quote:'지역 문화를 해설하는 프로그램에 참여할 수 있습니다.',note:'세부 회차별 참여 조건을 확인해 주세요.'}}))};
if(foldDemo)seedFoldDemo();
async function locationResponse(body){
  const reply=await locationResearchRequest(post(body),deps);
  if(!foldDemo||body.action!=='investigate'||![id(16),id(17)].includes(body.target.id)||!reply.ok)return reply;
  const data=await reply.json();
  Object.assign(data.report.items[0],{status:'error',evidence:null});
  return Response.json(data);
}
const css=(await require('postcss')([require('@tailwindcss/postcss')({base:root})]).process(await readFile(path.join(root,'app/globals.css'),'utf8'),{from:path.join(root,'app/globals.css')})).css;
const server=createServer(async(req,res)=>{
  try{
    const parts=[];for await(const part of req)parts.push(part);
    const url=new URL(req.url,origin);

    if(foldDemo&&url.pathname==='/fixture-worker.js'){
      res.writeHead(200,{'content-type':'text/javascript'}).end('('+installFixtureWorker.toString()+')('+JSON.stringify(catalog)+');');return;
    }
    if(url.pathname==='/app.css'){res.writeHead(200,{'content-type':'text/css'}).end(css);return;}
    if(url.pathname==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'}).end(bundle);return;}
    if(url.pathname==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"}).end('<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><title>개최 지역 조사 · 합성 자료</title><p>로컬 검증용 합성 자료</p><main class="mx-auto max-w-7xl p-4"><div id=root></div></main>'+(foldDemo?'<script src=/fixture-worker.js></script>':'')+'<script src=/bundle.js></script></html>');return;}
    const r=url.pathname==='/api/admin/review'?await listReviews(new Request(url),deps):
      url.pathname==='/api/admin/location-research'?await locationResponse(JSON.parse(Buffer.concat(parts))):
      url.pathname.startsWith('/api/admin/review/facts/')?await reviewDetail(new Request(url),'facts',url.pathname.split('/').at(-1),deps):
      url.pathname==='/api/admin/suitability'?Response.json({report:foldDemo?previousReport:null}):Response.json({code:'not_found'},{status:404});
    res.writeHead(r.status,Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
  }catch(e){console.error(e);res.writeHead(500).end();}
});
await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
if(process.argv.includes('--preview'))console.log(origin);
else if(foldDemo){
  try{
    await testReviewResultFolds({origin,seedFoldDemo,writes:()=>writes,id,require});
  }finally{server.close();}
}else{
  let browser;
  try{
    const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
    browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
    for(const width of [1280,360]){
      if(process.env.LOCATION_COMPARE_BASELINE==='1'){
        // Render the existing preview bundle in a separate context. All API calls
        // are intercepted and served from this process's disposable fixture.
        seed();
        const old=await browser.newPage({viewport:{width,height:800}});
        await old.route('**/api/admin/**',async route=>{
          const req=route.request(),pathname=new URL(req.url()).pathname;
          const response=pathname==='/api/admin/location-research'?await locationResearchRequest(post(req.postDataJSON()),deps):
            pathname==='/api/admin/review'?await listReviews(new Request(req.url()),deps):Response.json({report:null});
          await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
        });
        await old.goto('http://127.0.0.1:4458/');
        await old.getByText('개최 지역 조사',{exact:true}).click();
        await old.getByRole('button',{name:'모든 페이지의 12건 선택'}).click();
        await old.getByRole('button',{name:'개최 지역 조사하기'}).click();
        await old.getByRole('checkbox',{name:/반영 가능한 제안 전체 선택/}).check();
        const last=old.getByLabel('반영할 지역 선택 · 합성 17 · 개최 지역',{exact:true});
        await last.uncheck();
        await last.evaluate(el=>el.scrollIntoView({block:'center'}));
        const apply=old.getByRole('button',{name:'선택한 지역 11건 반영'});
        const before=await apply.boundingBox();
        assert.ok(before.y+before.height<0);
        await apply.scrollIntoViewIfNeeded();await apply.click();
        await old.getByText('반영 완료 11건 · 건너뜀 0건 · 미처리 0건',{exact:true}).waitFor();
        assert.equal(writes.length,11);
        console.log('BASELINE '+width+'px: 2 clicks, 1 return to controls, button '+Math.round(-before.y)+'px above viewport.');
        await old.close();
      }
      seed();
      const page=await browser.newPage({viewport:{width,height:800}});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      const actions=[];
      page.on('request',req=>{if(req.url().endsWith('/location-research'))actions.push(req.postDataJSON().action);});
      const get=t=>page.getByText(t,{exact:true});
      const button=name=>page.getByRole('button',{name,exact:true});
      page.setDefaultTimeout(8000);
      const select=n=>page.getByLabel('반영할 지역 선택 · 합성 '+n+' · 개최 지역',{exact:true});
      const all=page.getByRole('checkbox',{name:/반영 가능한 제안 전체 선택/});
      const article=n=>page.locator('#location-row-'+id(n));
      async function openPanel(){
        await page.goto(origin);await get('개최 지역 조사').click();await get('조사 가능 12건').waitFor();
      }
      await openPanel();
      const targets=page.getByRole('group',{name:'조사할 글',exact:true});
      const one=targets.getByRole('checkbox').first();
      await one.focus();await one.press('Space');
      await button('선택한 1건 조사').focus();await page.keyboard.press('Enter');
      await article(2).getByRole('link').waitFor();
      assert.equal(await all.count(),0);
      const popupRoute='https://**/*';
      await page.context().route(popupRoute,route=>route.fulfill({body:'합성 공식 근거',contentType:'text/plain'}));
      await article(2).getByRole('link').focus();
      const popupEvent=page.waitForEvent('popup');await page.keyboard.press('Enter');const popup=await popupEvent;await popup.close();
      await article(2).getByRole('link').focus();await page.keyboard.press('Tab');assert.equal(await article(2).getByRole('button').evaluate(el=>el===document.activeElement),true);await page.keyboard.press('Enter');
      await get('반영 완료').waitFor();await page.waitForFunction(()=>document.activeElement?.id.startsWith('location-outcome-'));
      assert.deepEqual(writes,[id(2)]);
      seed();await openPanel();
      await button('조사할 글 전체 선택').click();
      await button('선택한 12건 조사').click();await all.waitFor();
      assert.equal(await button('선택한 0건 반영').isDisabled(),true);
      await all.focus();await all.press('Space');
      const last=select(17);await last.scrollIntoViewIfNeeded();await last.focus();
      await last.evaluate(el=>el.scrollIntoView({block:'center'}));
      const scrollBefore=await page.evaluate(()=>scrollY);
      await last.press('Space');
      assert.equal(await all.evaluate(el=>el.indeterminate),true);
      if(width===360)await button('선택 해제 1건 · 제목 보기').click();
      await page.locator('#location-omitted').getByText('합성 17 · 개최 지역').waitFor();
      const apply=button('선택한 11건 반영');
      const box=await apply.boundingBox();assert.ok(box.y>=0&&box.y+box.height<=800);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-scrollBefore)<320);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(process.env.LOCATION_CAPTURE_DIR){
        await mkdir(process.env.LOCATION_CAPTURE_DIR,{recursive:true});
        await page.screenshot({path:path.join(process.env.LOCATION_CAPTURE_DIR,'location-'+width+'.png')});
      }
      for(const control of [last,article(17).getByRole('link')]){
        const visible=await control.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));});
        assert.ok(visible,'final row controls unobscured');
      }
      console.log('AFTER '+width+'px: '+(width===360?3:2)+' clicks, no return to list top.');
      await apply.click();await get('최근 반영 요청 · 반영 완료 11건 · 건너뜀 0건 · 미처리 0건').waitFor();
      assert.equal(new Set(writes).size,11);assert.equal(writes.length,11);assert.ok(!writes.includes(id(17)));
      seed();await openPanel();actions.length=0;
      await button('조사할 글 전체 선택').click();
      await page.route('**/api/admin/location-research',async route=>{
        const request=route.request().postDataJSON();
        if(request.action!=='investigate'||request.target.id!==id(17))return route.continue();
        const response=await route.fetch(),data=await response.json();
        Object.assign(data.report.items[0],{status:'no_evidence',evidence:null});
        await route.fulfill({response,json:data});
      });
      await button('선택한 12건 조사').click();
      await get('조사 완료 12건 · 건너뜀 0건 · 미처리 0건').waitFor();
      assert.deepEqual(writes,[]);
      assert.equal(actions.filter(x=>x==='investigate').length,12);
      assert.equal(await button('선택한 0건 반영').isDisabled(),true);
      await all.check();
      assert.equal(await button('선택한 11건 반영').isEnabled(),true);
      assert.equal(await select(17).count(),0);
      await get('원문 확인 필요 1건 보기').click();
      assert.equal(await article(17).getByRole('button',{name:'이 글 검토 열기'}).count(),1);
      await select(2).uncheck();
      assert.equal(await all.evaluate(el=>el.indeterminate),true);
      await all.check();await all.uncheck();
      assert.equal(await button('선택한 0건 반영').isDisabled(),true);
      assert.equal(actions.filter(x=>x==='apply').length,0);
      const before=structuredClone([...filters]);
      for(const n of [2,7,13])await select(n).check();
      await select(13).uncheck();
      assert.equal(await button('선택한 2건 반영').isEnabled(),true);
      await button('이 글만 반영 · 합성 8 · 개최 지역').click();
      await get('조사 가능 11건').waitFor();
      assert.deepEqual(writes,[id(8)]);
      assert.equal(await select(7).isChecked(),true);
      records.get(id(7)).version=filters.get(id(7)).version='c'.repeat(64);
      await button('선택한 2건 반영').click();
      await get('조사 가능 10건').waitFor();
      await get('건너뜀 · 원문 또는 검토값 변경').waitFor();
      assert.deepEqual(writes,[id(8),id(2)]);
      assert.deepEqual(filters.get(id(13)),new Map(before).get(id(13)));
      assert.equal(actions.filter(x=>x==='apply').length,3);
      await all.check();
      assert.equal(await button('선택한 8건 반영').isEnabled(),true);
      await all.uncheck();
      assert.equal(await page.locator('input[type=file]').count(),0);
      assert.deepEqual(errors,[]);
      if(width===1280){
        seed(33);await page.reload();await get('개최 지역 조사').click();
        await get('조사 가능 28건').waitFor();
        await get('다음 목록').click();await button('조사할 글 전체 선택').click();
        await button('선택한 28건 조사').click();
        await get('조사 완료 28건 · 건너뜀 0건 · 미처리 0건').waitFor();
        assert.equal(writes.length,0);
        const detail=page.waitForResponse(r=>r.url().endsWith('/api/admin/review/facts/'+id(17)));
        await get('원문 확인 필요 1건 보기').click();
        await article(17).getByRole('button',{name:'이 글 검토 열기'}).click();
        assert.equal((await detail).status(),200);
        await page.getByRole('heading',{name:'합성 17 · 개최 지역',exact:true,level:2}).waitFor();
        await get('개최 지역 조사').click();await all.check();
        await select(2).uncheck();
        await button('선택한 26건 반영').click();
        await get('최근 반영 요청 · 반영 완료 26건 · 건너뜀 0건 · 미처리 0건').waitFor();
        assert.equal(new Set(writes).size,26);
        assert.ok(!writes.includes(id(2))&&!writes.includes(id(17)));
      }
      if(width===360){
        await select(13).check();await select(14).check();
        await page.route('**/api/admin/location-research',route=>route.request().postDataJSON().action==='apply'?route.abort():route.continue());
        const save=button('선택한 2건 반영');
        const attempts=actions.filter(x=>x==='apply').length;
        await save.evaluate(b=>{b.click();b.click();});
        await get('반영 결과 확인 필요').waitFor();
        assert.equal(actions.filter(x=>x==='apply').length,attempts+1);
        assert.equal(await select(14).isChecked(),true);
        await article(13).getByRole('button',{name:'최신 저장값 확인'}).click();
        await get('현재 개최 지역 · 미확인').waitFor();
        assert.equal(actions.filter(x=>x==='latest').length,1);
        assert.equal(actions.filter(x=>x==='apply').length,attempts+1);
        assert.equal(await article(13).getByRole('button',{name:/이 글만 반영/}).count(),0);
        await page.locator('#location-selection summary').click();await page.getByRole('complementary',{name:'반영할 제안 선택 요약'}).getByRole('link',{name:/합성 14.*미처리/}).click();
        assert.equal(new URL(page.url()).hash,'#location-row-'+id(14));
        await select(14).uncheck();
        assert.deepEqual(writes,[id(8),id(2)]);
      }
      // A commit with a lost reply still cannot prove which request wrote the value.
      seed();await page.unrouteAll({behavior:'wait'});await openPanel();
      await targets.getByRole('checkbox').first().check();await button('선택한 1건 조사').click();
      await page.route('**/api/admin/location-research',async route=>{
        if(route.request().postDataJSON().action!=='apply')return route.continue();
        await route.fetch();await route.abort();
      });
      await article(2).getByRole('button',{name:/이 글만 반영/}).click();
      await article(2).getByRole('button',{name:'최신 저장값 확인'}).waitFor();
      const applyCount=actions.filter(x=>x==='apply').length;
      await get('개최 지역 조사').click();
      await button('합성 2 · 개최 지역 · 최신 저장값 확인').click();
      assert.equal(actions.filter(x=>x==='apply').length,applyCount);
      await article(2).getByText(/현재 개최 지역 · 서울 강동구/).waitFor();
      assert.deepEqual(writes,[id(2)]);assert.equal(await article(2).getByText('반영 결과 확인 필요',{exact:true}).count(),1);
      assert.deepEqual(errors,[]);
      seed();await page.unrouteAll({behavior:'wait'});await openPanel();
      await page.route('**/api/admin/location-research',async route=>{
        const req=route.request().postDataJSON();
        if(req.action!=='investigate'||req.target.id!==id(17))return route.continue();
        const res=await route.fetch(),packet=await res.json();
        packet.report.items[0].evidence.excerpt+='\n'+('야외 교육은 공원 동문 집결지에서 시작하며, 실내 교육은 같은 공원의 교육장에서 진행됩니다. '.repeat(16)).trim();
        await route.fulfill({response:res,json:packet});
      });
      await button('조사할 글 전체 선택').click();await button('선택한 12건 조사').click();
      const quote=article(17).locator('blockquote');
      await quote.waitFor();assert.ok((await quote.innerText()).length>600);
      for(const fraction of [0.05,0.95]){
        await quote.evaluate((el,ratio)=>{const r=el.getBoundingClientRect();window.scrollBy(0,r.y+r.height*ratio-innerHeight/2);},fraction);
        assert.ok(await quote.evaluate((el,ratio)=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height*ratio));},fraction));
      }
      const link=article(17).getByRole('link');await link.focus();await link.press('Tab');
      assert.ok(await select(17).evaluate(el=>{const r=el.getBoundingClientRect();return document.activeElement===el&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;}));
      // Another operator has already confirmed this location since the investigation.
      const previouslySaved=filters.get(id(1));
      filters.get(id(2)).origins.location='operator';
      filters.get(id(2)).data.location=structuredClone(previouslySaved.data.location);
      await article(2).getByRole('button',{name:/이 글만 반영/}).click();
      await get('건너뜀 · 지역 확정 또는 편집 제한').waitFor();
      assert.equal(writes.length,0);
      const footer=page.getByRole('complementary',{name:'반영할 제안 선택 요약'});
      await page.getByRole('button',{name:/사실 확인 필요 합성 17/}).scrollIntoViewIfNeeded();
      assert.ok(await footer.evaluate(el=>el.getBoundingClientRect().bottom<=0));
      await page.close();
      console.log('PASS '+width+'px: investigated 12, writes before apply 0; single save 1, selected 2, applied 1, stale 1; remaining 10/17, controls adjacent, no overflow.');
    }
  }finally{await browser?.close();server.close();}
}
