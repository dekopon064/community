import assert from 'node:assert/strict';
import path from 'node:path';

const booking = {
  kind:'fact', comparison:'summary_change', issueKey:'bookingunit', operation:'replace',
  quote:'일반 단체가 해설을 원할 경우, 개인 관람객과 동일하게 서울시 공공서비스예약을 통해 사전 예약해 주시기 바랍니다.',
  reason:'원문의 ‘개인 관람객과 동일하게’는 일반 단체도 같은 예약 경로를 이용하라는 뜻입니다. ‘개인별로’는 한 명씩 따로 예약해야 한다는 의무로 읽혀 신청 단위를 바꾸므로, 예약 경로와 현장 참여 조건만 명시합니다.',
  field:'contentKo', section:'신청 방법',
  before:'한국어 해설은 서울시 공공서비스예약에서 개인별로 사전 예약하며, 예약자 우선으로 잔여 인원만 현장 참여할 수 있습니다.',
  after:'한국어 해설을 사전 예약하려면 서울시 공공서비스예약을 이용해 주세요.\\\n사전 예약이 우선이며, 남은 자리가 있을 때만 현장에서 참여할 수 있습니다.',
};
const ja = {...booking,field:'contentJa',section:'申請方法',after:'',
  before:'韓国語の解説はソウル市公共サービス予約で個人ごとに事前予約し、予約者優先で、残りの定員分のみ当日参加できます。',
  reason:'기존 조건이나 수치가 달라질 수 있어 해당 문장을 직접 확인해 주세요.',
  guard:{code:'scope',operation:'replace',assessment:'fact'}};
const times = {
  kind:'evidence',issueKey:'sessionweekday',field:'contentKo',section:'일정 안내',
  guard:{code:'evidence',operation:'manual',assessment:'evidence'},
  before:'| 평일 | 10:00 · 13:30 · 15:00 · 16:30 |',after:'',
  quote:'평일\n주말 및 공휴일\n10:00\n10:00\n13:30\n15:00\n15:00\n16:30',
  reason:'제공된 원문은 표의 열 위치를 보존하지 않아 13:30과 16:30이 평일 회차인지 주말·공휴일 회차인지 확정할 수 없습니다. 방문 및 회차 예약에 영향을 주므로 공식 예약 페이지의 원본 표에서 두 시각이 속한 열을 확인해 주세요.',
};
const timesJa = {...times,field:'contentJa',section:'日程案内',before:'| 平日 | 10:00・13:30・15:00・16:30 |'};
const style = {kind:'style',field:'contentJa',section:'日程案内',quote:'자유 관람 09:00~18:00, 입장 마감 17:30',
  before:'自由観覧は火曜日～日曜日の9時～18時で、入場は17時30分に締め切ります。',
  after:'自由観覧は火曜日～日曜日の09:00～18:00で、入場は17:30に締め切ります。',reason:'시각 표기를 통일할 수 있습니다.'};

export function reviewExample(fixture,origin,receipt){
  const [item]=fixture.items.splice(0);
  const title='[합성] 딜쿠샤 전시해설 사전예약 (12월)';
  Object.assign(item.row,{title,sourceName:'seoul_reservation',quality:'complete',fact:true,manual:true,style:true,retryAllowed:true,lastRun:'27000000-0000-4000-8000-000000000011'});
  Object.assign(item.detail.source,{name:item.row.sourceName,url:origin+'/original',title,body:[booking.quote,times.quote,style.quote].join('\n')});
  item.detail.content={titleKo:title,titleJa:'ディルクシャ展示解説の事前予約（12月）',summaryKo:'딜쿠샤 전시해설을 예약하세요.',summaryJa:'展示解説を予約できます。',
    contentKo:['[일정 안내]','| 구분 | 회차 |','| --- | --- |',times.before,'| 주말·공휴일 | 10:00 · 15:00 |','','[신청 방법]',booking.before,'10인 이상 단체는 별도 문의해 주세요.'].join('\n'),
    contentJa:['[日程案内]','| 区分 | 時刻 |','| --- | --- |',timesJa.before,'| 週末・祝日 | 10:00・15:00 |','',style.before,'','[申請方法]',ja.before,'10人以上の団体は別途お問い合わせください。'].join('\n')};
  item.result=[booking,ja,times,timesJa,style];
  if(receipt){
    assert.ok(receipt.content.contentKo.includes(booking.before)&&receipt.content.contentJa.includes(ja.before));
    item.detail.source.body=receipt.source+'\n'+times.quote+'\n'+style.quote;
    item.result=[...receipt.result,times,timesJa,style];
    fixture.variant=receipt.result[1].guard?'blocked':'minimal';
  }
  fixture.items.push(item);
  const reply=fixture.reply;
  fixture.reply=async(url,method,body)=>url.pathname==='/original'
    ? new Response('[합성 원문 인용 · 원본 표의 열 정보 없음]\n'+item.detail.source.body,{headers:{'content-type':'text/plain; charset=utf-8'}})
    : reply(url,method,body);
  return fixture;
}

export async function checkReviewExample(browser,width,fixture,origin,respond){
  const page=await browser.newPage({viewport:{width,height:900}});
  page.setDefaultTimeout(6000);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(req.method()!=='GET')writes.push(url.pathname);
      const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
      await route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
    await page.getByRole('complementary').getByRole('button',{name:/딜쿠샤/}).click();
    const panel=page.getByRole('region',{name:'후보 품질 검수'});
    const fact=panel.getByRole('region',{name:'사실 수정 필요 1건'});
    const evidence=panel.getByRole('region',{name:'원문 근거 확인 필요 1건'});
    await fact.waitFor();await evidence.waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const before=process.argv.includes('--capture-before');
    const capture=async name=>{
      if(process.env.REVIEW_CAPTURE_DIR)await panel.screenshot({path:path.join(process.env.REVIEW_CAPTURE_DIR,'review-'+name+'-'+width+'.png')});
    };
    if(!fixture.variant)await capture(before?'before':'legacy');
    console.log(width,await panel.boundingBox(),await fact.locator('blockquote').count(),'booking quotes');
    if(before)return;
    assert.equal(await fact.locator('article').count(),1);
    await fact.getByText('한·일 공통 문제',{exact:true}).waitFor();
    const buttons=fact.getByRole('button',{name:'수정안 초안에 적용'});
    const status=label=>fact.getByText(label,{exact:true});
    if(fixture.variant){
      const [ko,jaRow]=fixture.items[0].result;
      assert.deepEqual(await fact.locator('blockquote').allTextContents(),[ko.quote]);
      assert.equal(ko.after,booking.before.replace('개인별로 ',''));
      const blocked=fixture.variant==='blocked';
      assert.equal(await buttons.count(),blocked?1:2);
      assert.equal(await status('수정안 적용 가능').count(),blocked?1:2);
      if(blocked){
        assert.equal(await fact.locator('p[lang="ja"] mark').textContent(),'個人ごとに');
        await status('직접 편집 필요').waitFor();
        await status('수정 방향').waitFor();
        await fact.getByText(/예약 경로와 신청 단위를 구분/).waitFor();
        await fact.getByText('자동 적용할 수 없는 이유',{exact:true}).click();
        await fact.getByText(/수정안에서 기존 우선순위/).waitFor();
        assert.ok(!(await fact.innerText()).includes(ja.before.replace('個人ごとに','').replace('予約者優先で、','')));
        await capture('after');
        await fact.getByRole('button',{name:'해당 문장 편집'}).last().click();
        assert.equal(await page.evaluate(()=>window.getSelection().toString()),'個人ごとに');
        await buttons.first().click();
        await status('초안 적용 완료').waitFor();
        await status('직접 편집 필요').waitFor();
        assert.ok((await page.locator('#contentJa').innerText()).includes(ja.before));
        assert.ok((await page.locator('#contentKo').innerText()).includes(ko.after));
      }else{
        assert.equal(jaRow.after,ja.before.replace('個人ごとに',''));
        assert.equal((await fact.locator('p[lang="ja"] del').allTextContents()).join(''),'個人ごとに');
        await capture('minimal');
        await buttons.last().click();
        await status('초안 적용 완료').waitFor();
        await status('수정안 적용 가능').waitFor();
        assert.ok((await page.locator('#contentKo').innerText()).includes(booking.before));
        const draft=await page.locator('#contentJa').innerText();
        assert.ok(draft.includes(jaRow.after)&&draft.includes('10人以上'));
      }
      assert.equal(fixture.checks,0);assert.equal(fixture.prepares,0);
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
      console.log('PASS '+width+'px persisted '+fixture.variant+' bilingual booking issue and isolated draft');
      return;
    }
    assert.equal(await fact.locator('p[lang="ja"] mark').count(),0);
    await fact.getByText('자동 적용할 수 없는 이유',{exact:true}).click();
    await fact.getByText(/기존 조건과 적용 범위가/).waitFor();
    assert.ok(!(await fact.innerText()).includes('기존 우선순위'));
    assert.deepEqual(await fact.locator('blockquote').allTextContents(),[booking.quote]);
    assert.ok((await fact.locator('del').allTextContents()).join('').includes('개인별로'));
    assert.ok(await fact.locator('ins').count()>0);
    const beforeText=fact.getByText('현재 문장',{exact:true}).locator('..').locator('p').last();
    const afterText=fact.getByText('수정안',{exact:true}).locator('..').locator('p').last();
    assert.equal(await beforeText.textContent(),booking.before);
    assert.equal(await afterText.textContent(),booking.after.replace('\\\n','\n'));
    const old=await beforeText.boundingBox(),next=await afterText.boundingBox();
    assert.ok(width===360?next.y>old.y+old.height:next.x>old.x&&Math.abs(old.y-next.y)<1);
    const apply=fact.getByRole('button',{name:'수정안 초안에 적용'});
    assert.equal(await apply.count(),1);
    assert.equal(await evidence.getByRole('button',{name:/적용/}).count(),0);
    await panel.getByRole('button',{name:'원문 확인 1건'}).click();
    assert.ok(await evidence.evaluate(el=>el===document.activeElement));
    assert.equal(await evidence.getByRole('table').count(),2);
    for(const table of await evidence.getByRole('table').all()){
      assert.deepEqual(await table.locator('mark').allTextContents(),['13:30','16:30']);
      assert.equal(await table.getByRole('row').count(),3);
    }
    assert.equal(await evidence.getByRole('link').getAttribute('href'),origin+'/original');
    assert.equal(await evidence.locator('blockquote').isVisible(),false);
    await evidence.getByText('한·일 공통 근거 전체 보기').click();
    assert.deepEqual(await evidence.locator('blockquote').allTextContents(),[times.quote]);
    assert.ok(await evidence.locator('blockquote').isVisible());
    assert.equal(await panel.getByText('선택적 표현 개선 1건').evaluate(el=>el.parentElement.open),false);
    await panel.getByRole('button',{name:'표현 개선 1건'}).click();
    assert.ok(await panel.getByText('선택적 표현 개선 1건').evaluate(el=>el.parentElement.open));
    const keep=fact.getByRole('button',{name:'현재 문구 유지',exact:true}).first();
    await keep.click();assert.ok(await apply.isDisabled());
    await fact.getByRole('button',{name:'현재 문구 유지 선택됨'}).click();
    await fact.getByRole('button',{name:'해당 문장 편집'}).last().click();
    assert.ok(await page.evaluate(()=>!!document.activeElement.closest('#contentJa')));
    const jaText=await page.locator('#contentJa').innerText();
    await page.locator('#summaryJa').fill('編集中の要約');
    const item=fixture.items[0],version=item.detail.version;
    item.detail.version='c'.repeat(64);
    await apply.click();
    await fact.getByText(/후보 버전 또는 편집값/).waitFor();
    assert.ok((await page.locator('#contentKo').innerText()).includes(booking.before));
    item.detail.version=version;
    await apply.click();
    await fact.getByText('초안에 적용했습니다.',{exact:true}).waitFor();
    const koText=await page.locator('#contentKo').innerText();
    assert.ok(!koText.includes('개인별로')&&koText.includes('10인 이상')&&koText.includes('남은 자리가'));
    assert.equal(await page.locator('#contentJa').innerText(),jaText);
    assert.equal(await page.locator('#summaryJa').inputValue(),'編集中の要約');
    assert.equal(fixture.checks,0);assert.equal(fixture.prepares,0);
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log('PASS '+width+'px shared evidence, comparison, tables, focus, draft isolation, stale version, zero writes');
  }finally{await page.close();}
}
