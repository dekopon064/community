import assert from 'node:assert/strict';
import path from 'node:path';

export function portalExamples(fixture, record) {
  fixture.items.length = 3;
  fixture.items.forEach(({row, detail}, index) => {
    const title = '[합성] 광화문 · ' + ['수정 전', '수정 후', record.fixes[0].issueKey==='fee'?'요금 보완':'장소 보완'][index];
    Object.assign(row, {title, quality:'complete', fact:index===2, retryAllowed:true, lastRun:crypto.randomUUID()});
    Object.assign(detail.source, {title, body:record.source});
    detail.category='event';
    detail.content={...[record.before,record.content,record.incomplete][index],titleKo:title};
    fixture.items[index].result=index===2?record.fixes:index===1?record.result:[];
  });
  return fixture;
}

export async function checkPortalExamples(browser, width, fixture, origin, respond, root, price=false) {
  const page=await browser.newPage({viewport:{width,height:900}});
  page.setDefaultTimeout(6500);
  const errors=[],writes=[];
  page.on('pageerror', e=>errors.push(e.message));
  try {
    await page.route('**/*', async route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(req.method()!=='GET')writes.push(url.pathname);
      const reply=await fixture.reply(url,req.method(),req.postData())??await respond(req.url(),req.method(),req.postData());
      await route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),headers:Object.fromEntries(reply.headers)});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'AI 결과 후보 검토',exact:true}).click();
    const list=page.getByRole('complementary');
    const bodies=page.locator('[role=group][aria-label$="상세 서식 편집"]');
    for (const [i,key] of ['before','after','draft'].entries()){
      if(price&&i!==2)continue;
      await list.getByRole('button',{name:fixture.items[i].row.title}).click();
      await page.waitForFunction(title=>document.querySelector('#titleKo')?.value===title,fixture.items[i].row.title);
      await bodies.nth(1).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(i===2){
        const panel=page.getByRole('region',{name:'후보 품질 검수'});
        const apply=panel.getByRole('button',{name:'수정안 초안에 적용'});
        await apply.first().waitFor();
        const ja=await bodies.nth(1).innerText();
        assert.doesNotMatch(await bodies.first().innerText(),price?/무료/:/광화문광장 북측/);
        assert.doesNotMatch(ja,price?/無料/:/光化門広場の北側/);
        await page.locator('#titleJa').fill('光化門の催し');
        await apply.first().click();
        await panel.getByText('초안 적용 완료',{exact:true}).first().waitFor();
        assert.match(await bodies.first().innerText(),price?/무료/:/광화문광장 북측/);
        assert.equal(await bodies.nth(1).innerText(),ja);
        await apply.last().click();
        await panel.getByText('초안 적용 완료',{exact:true}).nth(1).waitFor();
        assert.match(await bodies.nth(1).innerText(),price?/無料/:/光化門広場の北側/);
        assert.equal(await page.locator('#titleJa').inputValue(),'光化門の催し');
        break;
      }
      for(const [j,place] of ['광화문광장 북측','光化門広場の北側'].entries()){
        const body=bodies.nth(j), text=await body.innerText();
        assert.ok(text.includes(place)&&text.includes('02-0000-0000')&&/무료|無料/.test(text),text);
        assert.equal(/오프라인|現地開催|신청 방법|申請方法/.test(text),!i);
        assert.equal((text.match(/18:00/g)||[]).length,i?1:2);
        assert.equal(await body.locator('section').count(),i?3:5);
        await body.screenshot({path:path.join(root,'.next/cache/portal-'+key+'-'+width+'-'+(j?'ja':'ko')+'.png')});
      }
      if(width>=1280){
        const [a,b]=await Promise.all([bodies.first().boundingBox(),bodies.last().boundingBox()]);
        const scroll=await page.evaluate(()=>window.scrollY);
        await page.screenshot({path:path.join(root,'.next/cache/portal-'+key+'-pc.png'),fullPage:true,
          clip:{x:a.x,y:a.y+scroll,width:b.x+b.width-a.x,height:Math.max(a.height,b.height)}});
      }
    }
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    assert.equal(fixture.checks,0);
    console.log('PASS '+width+'px festival, both languages, independent '+(price?'fee':'venue')+' drafts, no writes');
  }finally{await page.close();}
}
