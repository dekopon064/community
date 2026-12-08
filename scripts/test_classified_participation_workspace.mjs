// Use actual review components, auth-checked handlers, and isolated SQL test responses.
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {bundle,require,root} from './fixtures/review-workspace-bundle.mjs';
const {programRequest}=await import('../app/lib/review/program-handlers.ts');
const {ProgramReviewStore}=await import('../app/lib/review/program-store.ts');
const {classificationDetail}=await import('../app/lib/review/classification.ts');
const fixture=JSON.parse(await readFile(path.join(root,'.next/cache/classified-participation.json'),'utf8'));
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
const origin='http://127.0.0.1:14481';
const actor='00000000-0000-4000-8000-000000000001';

async function check(mode,width) {
  const page=await browser.newPage({viewport:{width,height:850}});
  let item=fixture[mode==='lost'?'supported':mode==='stale'?'ambiguous':mode];
  const original=item;
  const id=item.id;
  const cl=mode==='held'?fixture.heldClass:mode==='ambiguous'||mode==='stale'?fixture.ambClass:{...fixture.classification,id,revision:item.revision};
  let saves=0, reads=0;
  const rpc=async(name,args)=>{
    if(name==='admin_program_detail'){reads++;return {data:item};}
    assert.equal(name,'admin_save_classified_participation');
    assert.equal(args.p_id,id);assert.equal(args.p_actor,actor);
    assert.equal(args.p_version,original.version);
    saves++;
    if(mode==='stale'){
      item={...fixture.supported,id}; // Valid detail DTO for a later source revision.
      return {error:{code:'PT409'}};
    }
    assert.equal(args.p_decision,mode==='ambiguous'?'participant':'evidence');
    item=mode==='held'?fixture.remaining:mode==='ambiguous'?fixture.ambAfter:fixture.after;
    return {data:item};
  };
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    const json=value=>route.fulfill({json:value});
    if(url.pathname==='/')return route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script src="/bundle.js"></script></html>'});
    if(url.pathname==='/bundle.js')return route.fulfill({contentType:'text/javascript',body:bundle});
    if(url.pathname==='/api/admin/review'){
      const items=item.status==='open'?[{id,title:item.source.title,sourceName:'seoul_reservation',status:'open',reasons:item.result.reasons}]:[];
      return json({mode:'database',items,total:items.length,offset:0,hasMore:false});
    }
    if(url.pathname==='/api/admin/review-classification/'+id)return json({item:classificationDetail(cl,id)});
    if(url.pathname==='/api/admin/program-review/'+id){
      const post=req.method()==='POST';
      const reply=await programRequest(new Request(url,post?{method:'POST',headers:{origin,'Content-Type':'application/json'},body:req.postData()}:{}),id,
        {authorize:async()=>({userId:actor}),store:()=>new ProgramReviewStore({rpc})});
      if(mode==='lost'&&post)return route.abort();
      return route.fulfill({status:reply.status,contentType:'application/json',body:await reply.text()});
    }
    return json({report:null,items:[],total:0,offset:0,hasMore:false});
  });
  try{
    await page.goto(origin);
    await page.getByRole('button',{name:new RegExp('사실 확인 필요')}).filter({hasText:original.source.title}).click();
    await page.getByRole('button',{name:'분류·필수값 다시 확인'}).waitFor();
    const save=page.getByRole('button',{name:'사실 저장·재평가',exact:true});
    const question=page.getByText('이 공고에서 모집하는 사람은 체험 참가자인가요, 진행할 강사인가요?');
    assert.equal(saves,0);
    if(mode==='before'){
      assert.equal(await page.getByRole('link',{name:'정보 성격 입력'}).count(),0);
      assert.equal(await save.count(),0);
    }else if(mode==='provider'){
      await question.waitFor();assert.equal(await save.count(),0);
    }else{
      if(mode==='ambiguous'||mode==='stale'){
        await question.waitFor();
        assert.ok(await save.isDisabled());
        await page.getByText('모집 안내 원문 보기',{exact:true}).click();
        await page.getByRole('checkbox',{name:'원문에서 참가자·수강생 모집을 확인했습니다'}).check();
      }else{
        await page.getByText('저장된 신청 주체와 원문에서 참가자 모집이 확인됩니다.').waitFor();
        assert.equal(await question.count(),0);
        assert.equal(await page.getByRole('link',{name:'정보 성격 입력'}).count(),0);
      }
      assert.equal(saves,0);
      await save.click();
      if(mode==='lost'||mode==='stale'){
        const retry=page.getByRole('button',{name:'최신 저장 상태 확인',exact:true});
        await retry.waitFor();
        assert.ok(await save.isDisabled());
        await retry.click();
        if(mode==='stale'){
          await page.getByText(/원문 버전이 달라 입력을 유지했습니다/).waitFor();
          assert.ok(await page.getByRole('checkbox',{name:'원문에서 참가자·수강생 모집을 확인했습니다'}).isChecked());
        }
      }
      if(mode==='held'){
        await page.getByRole('button',{name:'사실 저장·재평가',exact:true}).waitFor({state:'detached'});
        assert.match(await page.getByRole('region',{name:'이번에 확인할 사항'}).innerText(),/요일/);
      }else if(mode!=='stale')await page.getByText(/AI 작업 대기(로 이동|에 등록)/).first().waitFor();
      assert.equal(saves,1);assert.ok(reads>=(mode==='lost'||mode==='stale'?2:1));
    }
    console.log('PASS',width,mode,'writes',saves);
  }catch(error){
    throw new Error(mode+' writes='+saves+' · '+(await page.locator('[role="alert"], [role="status"]').allTextContents()).join(' / '),{cause:error});
  }finally{await page.close();}
}
try{
  for(const mode of ['before','supported','provider','ambiguous','held','lost','stale'])await check(mode,1280);
  await check('supported',360);await check('lost',360);
}finally{await browser.close();}
