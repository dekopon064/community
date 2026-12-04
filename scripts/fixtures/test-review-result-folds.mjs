import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';

// Served only by the opt-in synthetic preview. Never contact the PC listener.
export function installFixtureWorker(catalog){
  const realFetch=window.fetch.bind(window);
  const instance=crypto.randomUUID(),challenge=crypto.randomUUID(),requestId=crypto.randomUUID();
  window.fetch=async(input,options)=>{
    const url=new URL(input instanceof Request?input.url:input,location.href);
    if(url.origin===location.origin && url.pathname==='/api/admin/pc-worker'){
      if(JSON.parse(options.body).action==='connect')return Response.json({ticket:'fixture-only'});
      return Response.json({code:'forbidden'},{status:403});
    }
    if(url.origin!=='http://127.0.0.1:14621')return realFetch(input,options);
    if(url.pathname==='/hello')return Response.json({instance,challenge,schema:'machimoa-pc-worker-v3',
      catalog:catalog.map(s=>[s.id,s.collector,s.ai].join(':')).join('|'),project:'a'.repeat(20)});
    if(url.pathname==='/connect')return Response.json({instance,token:'s'.repeat(40)});
    if(url.pathname!=='/status')return Response.json({code:'forbidden'},{status:403});
    const scenario=new URLSearchParams(location.search).get('collection');
    const state=['partial','unknown'].includes(scenario)?scenario:'completed';
    const sourceResults=catalog.slice(0,state==='completed'?3:2).map((source,i)=>({
      source:source.id,state:i===1?state:'completed',code:i===1?state:'completed',counts:{new_saved:i+1}}));
    return Response.json({busy:false,run:{requestId,state,command:{kind:'collect',source:'all',limit:1},code:state,
      counts:{completed_sources:state==='completed'?3:1,unprocessed_sources:state==='completed'?0:1},sourceResults}});
  };
}
// Both bundles use the same in-memory queue and the same local HTTP responses.
export async function testReviewResultFolds({origin,seedFoldDemo,writes,id,require}){
  const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  const captures=process.env.LOCATION_CAPTURE_DIR;
  if(captures)await mkdir(captures,{recursive:true});
  try{
    for(const width of [1280,360]){
      for(const before of process.env.REVIEW_BASELINE_BUNDLE?[true,false]:[false]){
        seedFoldDemo();
        const page=await browser.newPage({viewport:{width,height:800},serviceWorkers:'block'});
        const errors=[],actions=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.on('request',req=>{if(req.url().endsWith('/location-research'))actions.push(req.postDataJSON().action);});
        page.setDefaultTimeout(7000);
        if(before)await page.route('**/bundle.js',route=>route.fulfill({path:process.env.REVIEW_BASELINE_BUNDLE,contentType:'text/javascript'}));
        await page.route(url=>url.origin!==origin,route=>route.abort());
        await page.goto(origin);
        const region=page.getByRole('region',{name:'콘텐츠 적합성 점검'});
        const location=page.locator('details').filter({has:page.locator(':scope > summary').filter({hasText:'개최 지역 조사'})}).first();
        const locTitle=location.locator(':scope > summary');
        const article=n=>page.locator('#location-row-'+id(n));
        const capture=async(label)=>{
          if(captures)await page.screenshot({path:path.join(captures,(before?'before':'after')+'-'+width+'-'+label+'.png')});
        };
        const keep=region.getByRole('heading',{name:'적합 제안 6건'});
        await keep.waitFor();
        const check=region.getByRole('heading',{name:'확인 필요 1건'});
        await check.waitFor();
        const checkbox=region.getByRole('checkbox',{name:'합성 판정 2',exact:true});
        if(before)await checkbox.check();
        if(!before){
          assert.equal(await checkbox.count(),0);
          await keep.click();await checkbox.check();
          const read=page.waitForResponse(r=>r.url().includes('/api/admin/suitability'));
          await region.getByRole('button',{name:'점검 결과 다시 확인'}).click();await read;
          assert.equal(await checkbox.isChecked(),true);
          await keep.locator('..').focus();await page.keyboard.press('Enter');
          assert.equal(await checkbox.count(),0);
        }
        await locTitle.click();
        await page.getByText('조사 가능 3건',{exact:true}).waitFor();
        await page.getByRole('button',{name:'조사할 글 전체 선택'}).click();
        await page.getByRole('button',{name:'선택한 3건 조사'}).click();
        await article(15).getByRole('button',{name:/이 글만 반영/}).click();
        await page.getByText((before?'':'최근 반영 요청 · ')+'반영 완료 1건 · 건너뜀 0건 · 미처리 0건',{exact:true}).waitFor();
        assert.deepEqual(writes(),[id(15)]);
        if(!before){
          assert.match(await locTitle.innerText(),/지역 반영 완료 1건 · 원문 확인 필요 2건/);
          assert.equal(await page.locator('#location-selection').count(),0);
          assert.equal(await article(15).getByRole('link').count(),0);
          assert.match(await article(15).innerText(),/서울 강동구/);
        }
        const list=page.getByRole('complementary',{name:'검토 목록'});
        const panelTop=await region.evaluate(e=>e.getBoundingClientRect().top+scrollY);
        const listTop=await list.evaluate(e=>e.getBoundingClientRect().top+scrollY);
        await region.evaluate(e=>e.scrollIntoView({block:'start'}));await capture('judgments');
        await locTitle.evaluate(e=>e.scrollIntoView({block:'start'}));await capture('locations');
        if(!before){
          const question=page.getByText('원문 확인 필요 2건 보기',{exact:true});
          await question.focus();await page.keyboard.press('Enter');
          await article(17).getByRole('button',{name:'이 글 검토 열기'}).focus();
          await page.keyboard.press('Enter');
          const heading=n=>page.getByRole('heading',{name:'합성 '+n+' · 개최 지역',level:2,exact:true});
          await heading(17).waitFor();
          await page.waitForFunction(()=>document.activeElement?.textContent==='합성 17 · 개최 지역');
          assert.ok(await heading(17).evaluate(e=>e.getBoundingClientRect().top>=0&&e.getBoundingClientRect().top<innerHeight));
          assert.equal(await location.evaluate(el=>el.open),false);
          await capture('entry');
          await keep.click();assert.equal(await checkbox.isChecked(),true);
          await locTitle.click();await question.click();
          await article(16).getByRole('button',{name:'이 글 검토 열기'}).click();
          await heading(16).waitFor();
          assert.deepEqual(actions.filter(x=>x==='apply'),['apply']);
          assert.equal(actions.filter(x=>x==='investigate').length,3);
        }else{
          await article(17).getByRole('button',{name:'이 글 검토 열기'}).click();
          await page.getByRole('heading',{name:'합성 17 · 개최 지역',level:2}).waitFor();
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert.deepEqual(errors,[]);
        console.log((before?'BEFORE':'AFTER')+' '+width+'px · suitability top to fact list: '+Math.round(listTop-panelTop)+'px; last question to editor: '+(before?1:2)+' actions, 0 returns to list.');
        if(!before){
          for(const [scenario,summary] of [['completed','수집 완료 · 신규 6건'],['partial','수집 실패 포함'],['unknown','수집 결과 불명']]){
            await page.goto(origin+'/?collection='+scenario);
            await page.getByRole('button',{name:'PC 연결',exact:true}).click();
            const control=page.locator('summary').filter({hasText:summary});
            await control.waitFor();assert.equal(await control.evaluate(e=>e.parentElement.open),false);
            await control.focus();await page.keyboard.press('Enter');
            assert.ok(await page.getByRole('region',{name:'최근 수집 실행 결과'}).isVisible());
            await page.keyboard.press('Enter');
          }
        }
        await page.close();
      }
    }
  }finally{await browser.close();}
}
