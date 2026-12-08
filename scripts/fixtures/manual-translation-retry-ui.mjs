import assert from 'node:assert/strict';

export async function checkManualRetry({browser,width,origin,respond,assistanceRequest,single=false}){
  const page=await browser.newPage({viewport:{width,height:800}});
  const rows=['마포 M 클래식 축제','서울 한국춤 페스티벌','서울광장 스케이트장'].map((title,i)=>({
    jobId:'21000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),title,sourceName:'seoul_culture_portal',
    sourceItemId:'22000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),reason:'ready',attempt:String(i+1).repeat(64),
    detail:{stage:'translation',reason:'added',rule:'cell_date_time',code:'ai_schema_error',koExcerpt:'개막공연',
      jaExcerpt:'開幕公演 2026年12月7日',expected:null,actual:['date',2026,12,7]}}));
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
    await page.getByText('재실행 가능한 실패 3건',{exact:true}).waitFor();
    const panel=page.getByRole('region',{name:'실패한 번역 재실행'});
    const all=panel.getByLabel('재실행 가능한 글 전체 선택');
    await panel.getByText('실패 근거 보기').first().click();
    await panel.getByText('한국어 구절 · 개막공연').first().waitFor();
    await all.check();await panel.getByLabel(rows[2].title).uncheck();
    assert.ok(await button('선택한 2건 다시 실행').isDisabled());
    await button('PC 연결').click();await page.getByText('PC 연결됨',{exact:true}).waitFor();
    assert.equal(plans.size,0);assert.equal(dispatch.length,0);
    if(single){
      await panel.getByLabel(rows[0].title).uncheck();
      await panel.getByRole('article').first().getByRole('button',{name:'이 글 다시 실행'}).click();
      await panel.getByText('재실행 가능한 실패 2건').waitFor();
      assert.deepEqual(dispatch,[[rows[0].jobId]]);
      assert.ok(await panel.getByLabel(rows[1].title).isChecked());
      assert.ok(await button('선택한 1건 다시 실행').isEnabled());
      console.log('PASS '+width+'px individual button ignored and preserved another checked item');
      return;
    }
    await button('선택한 2건 다시 실행').evaluate(b=>{b.click();b.click();});
    await panel.getByText('재실행 가능한 실패 1건').waitFor();
    assert.deepEqual(dispatch,[[rows[0].jobId,rows[1].jobId]]);
    await all.check();await panel.getByRole('button',{name:'이 글 다시 실행'}).click();
    await panel.getByText('재실행 가능한 실패 0건').waitFor();
    assert.deepEqual(dispatch[1],[rows[2].jobId]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.reload();await button('AI 작업 대기').click();
    await panel.getByText(rows[2].title+' · 후보 생성 완료',{exact:true}).waitFor();
    assert.equal(dispatch.length,2);
    console.log('PASS '+width+'px manual retry: evidence, disconnected selection, explicit subset and individual, reload zero calls');
  }finally{await page.close();}
}
