import assert from 'node:assert/strict';

export async function checkManualRetry({browser,width,origin,respond,assistanceRequest,single=false,diagnostics}){
  const page=await browser.newPage({viewport:{width,height:800}});
  const rows=['마포 M 클래식 축제','서울 한국춤 페스티벌','서울광장 스케이트장'].map((title,i)=>({
    jobId:'21000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),title,sourceName:'seoul_culture_portal',
    sourceItemId:'22000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),reason:'ready',attempt:String(i+1).repeat(64),
    detail:{stage:'translation',reason:'added',rule:'cell_date_time',code:'ai_schema_error',koExcerpt:'개막공연',
      jaExcerpt:'開幕公演 2026年12月7日',expected:null,actual:['date',2026,12,7]}}));
  if(diagnostics){
    rows[1].detail=single?diagnostics.menu:diagnostics.main;
    rows[2].detail=diagnostics.ambiguous;
  }
  const plans=new Map(),reports=new Map(),dispatch=[];
  const json=data=>Response.json(data);
  let grant,last=null;
  const deps={authorize:async()=>({id:'fixture'}),client:()=>({rpc:async(name,args)=>{
    if(name==='translation_retry_list')return {data:rows};
    if(name==='translation_retry_status')return {data:reports.get(args.p_run)??[]};
    if(name==='translation_retry_prepare'){plans.set(args.p_run,args.p_items);return {data:true};}
    return {error:{code:'unexpected'}};
  }})};
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),body=req.postData();
    if(url.origin!==origin)return route.abort();
    let res;
    if(url.pathname==='/api/admin/ai-queue')res=json({mode:'database',items:[],observed:[],hasMore:false,offset:0,waitingTotal:0,checkedAt:'2026-12-08T00:00:00Z'});
    else if(url.pathname==='/api/admin/review-assistance'&&(url.searchParams.get('kind')==='translation_retry'||body?.includes('translation_retry'))){
      res=await assistanceRequest(new Request(url,{method:req.method(),headers:{origin,'Content-Type':'application/json'},...(body?{body}:{})}),deps);
    }else if(url.pathname==='/api/admin/pc-worker'){grant=JSON.parse(body);res=json({ticket:'fake'});}
    else if(url.pathname==='/fixture-pc/status')res=json({busy:false,run:last});
    else if(url.pathname==='/fixture-pc/run'){
      assert.equal(grant.command.kind,'translation_retry');
      const items=plans.get(grant.requestId);
      dispatch.push(items.map(x=>x.job));
      reports.set(grant.requestId,items.map(x=>{const row=rows.find(row=>row.jobId===x.job);
        row.reason='candidate';row.candidate=row.jobId;return {...row,state:'completed'};}));
      last={requestId:grant.requestId,command:grant.command,state:'completed',code:'completed',counts:{completed:items.length},sourceResults:[]};
      res=json({busy:false,run:last});
    }else res=await respond(req.url(),req.method(),body);
    await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())}).catch(()=>{});
  });
  try{
    const button=name=>page.getByRole('button',{name,exact:true});
    await page.goto(origin);await button('AI 작업 대기').click();
    await page.getByText('실행 가능한 대기 0건',{exact:true}).waitFor();
    await page.getByText('지금 재실행 가능한 글 3건',{exact:true}).waitFor();
    const panel=page.getByRole('region',{name:'실패한 번역 재실행'});
    const all=panel.getByLabel('재실행 가능한 글 전체 선택');
    await panel.getByText('실패 근거 보기').first().click();
    await panel.getByText('한국어 구절 · 개막공연').first().waitFor();
    if(diagnostics){
      const dance=panel.getByRole('article').filter({hasText:rows[1].title});
      await dance.getByText('실패 근거 보기').click();
      await dance.getByText(single?'신청 방법 · 원문과 일치하는 메뉴명·검색어 확인 안 됨':'주요 내용 · 일반 본문에서 한글 검출').waitFor();
      await dance.getByText('안전하게 인용할 수 있는 표현 범위 밖').waitFor();
      const skate=panel.getByRole('article').filter({hasText:rows[2].title});
      await skate.getByText('실패 근거 보기').click();
      await skate.getByText(/한국어 일정 후보 2 · 금·토요일 종료 다음 날 00:30/).waitFor();
      await skate.getByText(/일본어 일정 후보 1 · 요일 미확인 10:00 → 다음 날 00:30/).waitFor();
      assert.equal(plans.size,0);
      assert.equal(dispatch.length,0);
    }
    await all.check();await panel.getByLabel(rows[2].title).uncheck();
    assert.ok(await button('선택한 2건 다시 실행').isDisabled());
    await button('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
    assert.equal(plans.size,0);assert.equal(dispatch.length,0);
    if(single){
      await panel.getByLabel(rows[0].title).uncheck();
      await panel.getByRole('article').first().getByRole('button',{name:'이 글 다시 실행'}).click();
      await panel.getByText('지금 재실행 가능한 글 2건').waitFor();
      assert.deepEqual(dispatch,[[rows[0].jobId]]);
      assert.ok(await panel.getByLabel(rows[1].title).isChecked());
      assert.ok(await button('선택한 1건 다시 실행').isEnabled());
      console.log('PASS '+width+'px individual button ignored and preserved another checked item');
      return;
    }
    await button('선택한 2건 다시 실행').evaluate(b=>{b.click();b.click();});
    await panel.getByText('지금 재실행 가능한 글 1건').waitFor();
    assert.deepEqual(dispatch,[[rows[0].jobId,rows[1].jobId]]);
    await all.check();await panel.getByRole('button',{name:'이 글 다시 실행'}).click();
    await panel.getByText('지금 재실행 가능한 글 0건').waitFor();
    assert.deepEqual(dispatch[1],[rows[2].jobId]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.reload();await button('AI 작업 대기').click();
    await page.getByRole('region',{name:'번역 재실행 진행'}).getByText(rows[2].title+' · 후보 생성 완료',{exact:true}).waitFor();
    assert.equal(dispatch.length,2);
    console.log('PASS '+width+'px manual retry: evidence, disconnected selection, explicit subset and individual, reload zero calls');
  }finally{await page.close();}
}

export function mixedRetryFixture(assistanceRequest) {
  const titles=['마포 M 클래식 축제','서울 한국춤 페스티벌','서울광장 스케이트장','이전 후보','제외한 글','확정 사실이 바뀐 글'];
  const rows=titles.map((title,i)=>({
    title,jobId:'31000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),
    sourceItemId:'32000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),sourceName:'seoul_culture_portal',
    reason:['ready','ready','ready','candidate','excluded','facts_changed'][i],
    candidate:i===3?'33000000-0000-4000-8000-000000000004':null,
    attempt:String(i+1).repeat(64),detail:null
  }));
  const plans=new Map(),reports=new Map(),calls=[];
  let grant,last,submittedAt;
  const deps={authorize:async()=>({id:'fixture'}),client:()=>({rpc:async(name,args)=>{
    if(name==='translation_retry_list')return {data:rows};
    if(name==='translation_retry_prepare'){
      plans.set(args.p_run,args.p_items);
      await new Promise(resolve=>setTimeout(resolve,400));
      return {data:true};
    }
    if(name==='translation_retry_status')return {data:reports.get(args.p_run)??[]};
    throw Error('Unexpected RPC '+name);
  }})};
  async function reply(url,method,body){
    const json=Response.json;
    if(url.pathname==='/api/admin/ai-queue')return json({mode:'database',items:[],observed:[],hasMore:false,offset:0,waitingTotal:0,checkedAt:'2026-12-08T00:00:00Z'});
    if(url.pathname==='/api/admin/review-assistance'&&(url.searchParams.get('kind')==='translation_retry'||body?.includes('translation_retry'))){
      return assistanceRequest(new Request(url,{method,headers:{origin:url.origin,'Content-Type':'application/json'},...(body?{body}:{})}),deps);
    }
    if(url.pathname==='/api/admin/pc-worker'){grant=JSON.parse(body);return json({ticket:'fixture'});}
    if(url.pathname==='/fixture-pc/run'){
      assert.equal(grant.command.kind,'translation_retry');
      const items=plans.get(grant.requestId).map(item=>rows.find(row=>row.jobId===item.job));
      calls.push(items.map(item=>item.jobId));
      submittedAt=Date.now();
      reports.set(grant.requestId,items.map((row,i)=>({...row,state:i===0?'running':'unprocessed',reason:null})));
      last={requestId:grant.requestId,command:grant.command,state:'running',code:'running',counts:{selected:items.length},sourceResults:[]};
      return json({busy:true,run:last});
    }
    if(url.pathname==='/fixture-pc/status'){
      if(last?.state==='running' && Date.now()-submittedAt>=1800){
        const receipt=reports.get(last.requestId);
        const finish=Date.now()-submittedAt>=3600;
        receipt.forEach((item,i)=>{
          const row=rows.find(r=>r.jobId===item.jobId);
          if(i===0){
            row.reason='candidate';row.candidate=row.jobId;row.quality='complete';
            Object.assign(item,{state:'completed',candidate:row.candidate});
          }else if(finish){
            row.attempt='f'+row.attempt.slice(1);
            row.detail={stage:'translation',code:'ai_schema_error',rule:'cell_date_time',reason:'added',koExcerpt:'개막공연',jaExcerpt:'開幕公演 2026年12月7日'};
            Object.assign(item,{state:'failed',detail:row.detail});
          }else if(i===1)item.state='running';
        });
        if(finish)last={...last,state:'partial',code:'partial',counts:{selected:receipt.length,completed:1,failed:receipt.length-1}};
      }
      return json({busy:last?.state==='running',run:last??null});
    }
    return null;
  }
  return {reply,calls,plans,rows};
}

export async function checkMixedRetry({browser,width,origin,respond,assistanceRequest}){
  const fixture=mixedRetryFixture(assistanceRequest);
  const page=await browser.newPage({viewport:{width,height:800}});
  try{
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      const res=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
      await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())}).catch(()=>{});
    });
    const button=name=>page.getByRole('button',{name,exact:true});
    await page.goto(origin);await button('AI 작업 대기').click();
    await page.getByText('지금 재실행 가능한 글 3건',{exact:true}).waitFor();
    const history=page.getByText('처리 이력 2건',{exact:true});
    assert.equal(await page.getByText('제외한 글',{exact:true}).isVisible(),false);
    await history.click();await page.getByText('제외한 글',{exact:true}).waitFor();await history.click();
    await page.getByText('확정 사실이 바뀐 글',{exact:true}).waitFor();
    await button('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
    await page.getByLabel('재실행 가능한 글 전체 선택').check();
    assert.equal(fixture.plans.size,0);
    await button('선택한 3건 다시 실행').evaluate(b=>{b.click();b.click();});
    const progress=page.getByRole('region',{name:'번역 재실행 진행'});
    await progress.getByText('번역 재실행 3건 · 접수 확인 중',{exact:true}).waitFor();
    await progress.getByText('마포 M 클래식 축제 · 처리 중',{exact:true}).waitFor();
    await progress.getByText('3건 중 1건 처리 완료',{exact:true}).waitFor();
    await progress.getByText('후보 생성 1건 · 다시 실패 2건 · 미처리 0건',{exact:true}).waitFor();
    await page.getByText('지금 재실행 가능한 글 2건',{exact:true}).waitFor();
    assert.equal(await button('이 글 다시 실행').count(),2);
    assert.equal(await progress.getByText('실패 근거 보기',{exact:true}).count(),2);
    await progress.getByRole('button',{name:'저장된 후보 열기'}).waitFor();
    assert.deepEqual(fixture.calls,[fixture.rows.slice(0,3).map(row=>row.jobId)]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.reload();await button('AI 작업 대기').click();
    await progress.getByText('3건 중 3건 처리 완료',{exact:true}).waitFor();
    assert.equal(fixture.plans.size,1);assert.equal(fixture.calls.length,1);
    console.log('PASS '+width+'px mixed retry: one dispatch, 3 fixed, 1 candidate, 2 failed, 2 eligible, history folded, read-only reload');
  }finally{await page.close();}
}
