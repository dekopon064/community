// Replay isolated SQL fixtures through the actual review workspace and classification handler.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {bundle,require} from './fixtures/review-workspace-bundle.mjs';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {databaseItem}=await import('../app/lib/review/database-dto.ts');
const {classificationRequest}=await import('../app/lib/review/classification-handler.ts');
const {ClassificationStore}=await import('../app/lib/review/classification-store.ts');
const fixture=JSON.parse(await readFile(new URL('../.next/cache/festival-candidate-fixture.json',import.meta.url),'utf8'));
const {before,ready,native}=fixture;
const item=databaseItem(native,'facts',native.id);
const {aiReview,aiReviewView}=await import('../app/lib/review/ai-review.ts');
const job=aiReview(fixture.queueReview,fixture.queued.jobId);
assert.equal(aiReviewView(job,job.jobId).sourceName,'seoul_culture_portal');
const origin='http://127.0.0.1:4459';
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
try {
  for (const loseReply of [false,true]) {
    const page=await browser.newPage();
    page.on('pageerror',error=>{throw error;});
    page.setDefaultTimeout(8000);
    let writes=0,queued=false;
    const deps={authorize:async()=>({userId:'00000000-0000-4000-8000-000000000001'}),store:()=>new ClassificationStore({
      rpc:async(name,args)=>{
        if(name==='admin_review_classification_detail')return {data:queued?ready:before};
        assert.equal(name,'admin_confirm_portal_festival');
        assert.deepEqual(args.p_reasons.sort(),[...before.sourceReasons].sort());
        assert.equal(args.p_overall,'15:00~19:30');
        assert.equal(args.p_sessions,'탱고 체험 15:30~17:30\n본 공연 18:00~19:30');
        assert.equal(args.p_classification_version,1);
        writes++;queued=true;
        return {data:ready};
      }})};
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><div id="root"></div><script src="/bundle.js"></script>'});
      if(url.pathname==='/bundle.js')return route.fulfill({contentType:'text/javascript',body:bundle});
      let json={report:null};
      if(url.pathname==='/api/admin/review') {
        const items=queued?[]:[{id:item.id,title:item.source.title,sourceName:item.source.name,status:'open',reasons:item.reasons}];
        json={items,offset:0,total:items.length,hasMore:false,mode:'local-fixture'};
      } else if(url.pathname==='/api/admin/ai-queue'){
        json={mode:'local-fixture',checkedAt:'2026-12-04T03:00:00Z',items:queued?[fixture.queued]:[],observed:[],
          offset:0,waitingTotal:queued?1:0,hasMore:false};
      } else if(url.pathname.endsWith('/facts/'+item.id))json={mode:'local-fixture',item};
      else if(url.pathname.endsWith('/review-classification/'+item.id)) {
        const post=req.method()==='POST';
        const r=await classificationRequest(new Request(req.url(),post?{method:'POST',headers:{origin,'content-type':'application/json'},body:req.postData()}:{}),item.id,deps);
        if(r.status!==200)console.error('fixture classification',r.status,await r.clone().text());
        if(post&&loseReply)return route.abort();
        return route.fulfill({json:await r.json(),status:r.status});
      }
      return route.fulfill({json});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:/용산문화재단/}).first().click();
    const form=page.getByRole('group',{name:'축제 사실 확인 마치기'});
    await form.waitFor({timeout:8000}).catch(async e=>{console.error((await page.locator('body').innerText()).slice(-3500));throw e;});
    assert.equal(await form.getByLabel('전체 행사 시간').inputValue(),'15:00~19:30');
    assert.equal(await form.getByLabel(/세부 회차/).inputValue(),'탱고 체험 15:30~17:30\n본 공연 18:00~19:30');
    const submit=form.getByRole('button',{name:'사실 확인 완료 · AI 대기 등록'});
    assert.equal(await submit.isDisabled(),true);
    for(const box of await form.getByRole('checkbox').all())await box.check();
    assert.equal(writes,0);
    await submit.click();
    if(loseReply)await page.getByRole('button',{name:/저장 상태 확인/}).click();
    await page.getByText('사실 확인을 마치고 AI 작업 대기에 등록했습니다.').waitFor({timeout:10000});
    await page.getByText('남은 0건',{exact:true}).waitFor();
    await page.getByRole('button',{name:'AI 작업 대기',exact:true}).click();
    const queue=page.getByRole('region',{name:'AI 작업 대기',exact:true});
    await queue.getByText(item.source.title,{exact:true}).waitFor();
    assert.equal(await queue.getByText(item.source.title,{exact:true}).count(),1);
    assert.equal(writes,1);
    await page.close();
  }
  console.log('PASS review workspace: prefilled whole/session times, explicit confirmation and lost-response readback (2)');
}finally{await browser.close();}
