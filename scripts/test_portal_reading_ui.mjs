// Isolated browser regression. Routes are fulfilled in memory, including Auth and RPC.
import assert from "node:assert/strict";
import path from "node:path";

import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const testCache = path.join(root, ".next", "cache");
await mkdir(testCache,{recursive:true});
const tmp = await mkdtemp(path.join(testCache, "portal-reading-test-"));
const webpackLib = require("next/dist/compiled/webpack/webpack");

const loader = path.join(tmp, "tsx.cjs");
await writeFile(loader, `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=function(src){return ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText}`);
await writeFile(path.join(tmp, "index.js"), 'import React from "react";import{createRoot}from"react-dom/client";import Workspace from "@/app/components/admin/ReviewWorkspace";createRoot(document.getElementById("root")).render(React.createElement(Workspace));');
await new Promise((resolve, reject) => webpackLib.webpack({
  mode: "development", entry: path.join(tmp, "index.js"), devtool: false,
  plugins:[new webpackLib.webpack.DefinePlugin({"process.env":JSON.stringify({NODE_ENV:"development"})})],
  output: { path: tmp, filename: "bundle.js" },
  resolve: { alias: { "@": root }, extensions: [".tsx", ".ts", ".js", ".mjs", ".json"], modules: [path.join(root, "node_modules"), "node_modules"] },
  module: { rules: [{ test: /\.tsx?$/, use: loader }, { test: /\.css$/, type: "asset/source" }] },
}, (error, stats) => error || stats.hasErrors() ? reject(error || Error(stats.toString({ all:false, errors:true }))) : resolve()));
const bundle = await readFile(path.join(tmp, "bundle.js"));
registerHooks({ resolve(s, c, next) {
  try { return next(s, c); } catch (e) { if (s.startsWith(".") && !path.extname(s)) return next(s+".ts",c); throw e; }
} });
const { reviewDetail, listReviews } = await import("../app/lib/review/handlers.ts");
const { DatabaseReviewStore } = await import("../app/lib/review/database-store.ts");
const {createServer}=await import('node:http');
const {sculptureFixture}=await import('./fixtures/culture_portal/sculpture.mjs');
const fixture=sculptureFixture(JSON.parse(await readFile(new URL('./fixtures/culture_portal/admin-synthetic.json',import.meta.url),'utf8')));
const {portalSource,portalLinks}=await import('../app/lib/review/portalReading.ts');
const {original,homepages}=portalLinks(fixture.source.url,fixture.collectionReview);
assert.deepEqual(homepages,['https://artinseoul.kr/']);
for(const officialLinks of [undefined,[],[original,original],['javascript:alert(1)','https://user:pass@example.org/']])
  assert.deepEqual(portalLinks(original,{...fixture.collectionReview,officialLinks}).homepages,[]);
assert.deepEqual(portalLinks('',{...fixture.collectionReview,officialLinks:[]}),{original:null,homepages:[]});
assert.deepEqual(portalSource({...fixture.collectionReview,issues:[]},'본문'),{posters:[],body:'본문'});
const css=(await require('postcss')([require('@tailwindcss/postcss')({base:root})]).process(await readFile(path.join(root,'app/globals.css'),'utf8'),{from:path.join(root,'app/globals.css')})).css;
let writes=0;
const store = new DatabaseReviewStore({async rpc(name) {
  if(name==='admin_review_list')return {data:[{id:fixture.id,title:fixture.source.title,sourceName:fixture.source.name,status:'open',reasons:fixture.reasons}],error:null};
  assert.equal(name,'admin_review_detail');
  return {data:fixture,error:null};
}});
const deps={authorize:async()=>({userId:'local-fixture'}),store:()=>store};
const classification={id:fixture.id,revision:fixture.revision,version:fixture.version,classificationVersion:0,
  active:false,editable:true,ready:false,note:'',facts:fixture.facts,category:'',filters:null,reasons:[],sourceReasons:fixture.reasons};
const preview=process.argv.includes('--preview');
const origin=preview?'http://127.0.0.1:4420':'http://portal-review.invalid';
async function fixtureResponse(url,method){
  if(method!=='GET'){writes++;return new Response(null,{status:405});}
  const u=new URL(url,origin);
  if(u.pathname==='/')return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link href="/app.css" rel="stylesheet"><title>사람 사실 review · 로컬 합성 자료</title><body><main class="mx-auto max-w-7xl p-4"><p>로컬 합성 자료 · 읽기 전용</p><div id="root"></div></main><script src="/bundle.js"></script></body></html>',{headers:{'content-type':'text/html; charset=utf-8'}});
  if(u.pathname==='/bundle.js')return new Response(bundle,{headers:{'content-type':'text/javascript'}});
  if(u.pathname==='/app.css')return new Response(css,{headers:{'content-type':'text/css; charset=utf-8'}});
  if(u.pathname==='/api/admin/review-classification/'+fixture.id)return Response.json({item:classification});
  if(u.pathname==='/api/admin/suitability')return Response.json({report:null});
  if(u.pathname==='/api/admin/review')return listReviews(new Request(u),deps);
  if(u.pathname==='/api/admin/review/facts/'+fixture.id)return reviewDetail(new Request(u),'facts',fixture.id,deps);
  return Response.json({code:'not_found'},{status:404});
}
if(preview){
  const server=createServer(async(req,res)=>{
    try{
      res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
      const result=await fixtureResponse(req.url,req.method);
      res.writeHead(result.status,Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
    }catch(e){console.error(e);res.writeHead(500).end();}
  });
  await new Promise(resolve=>server.listen(4420,'127.0.0.1',resolve));
  console.log('Local synthetic review: '+origin);
}else{
  const { chromium }=require(process.env.PLAYWRIGHT_MODULE||'playwright');
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try {
    for(const width of [1280,360]){
      const page=await browser.newPage({viewport:{width,height:850}});
      page.setDefaultTimeout(10000);
      await page.route('**/*',async route=>{
        if(new URL(route.request().url()).origin!==origin)return route.abort();
        const result=await fixtureResponse(route.request().url(),route.request().method());
        return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:Buffer.from(await result.arrayBuffer())});
      });
      await page.goto(origin);
      await page.getByText(fixture.source.title,{exact:true}).first().click();
      const panel=page.getByRole('region',{name:'선택한 항목 검토'});
      const button=(name)=>panel.getByRole('button',{name,exact:true});
      const task=panel.getByRole('region',{name:'분류에 필요한 입력'});
      await task.waitFor();
      assert.equal(await panel.getByRole('link',{name:'서울문화포털 원문 열기'}).getAttribute('href'),original);
      assert.equal(await panel.getByRole('link',{name:'행사 홈페이지 열기'}).getAttribute('href'),homepages[0]);
      assert.deepEqual(await task.getByRole('button').allTextContents(),['진행 방식 입력','대표 분야 입력','개최 지역 입력']);
      const questions=panel.getByRole('region',{name:'서울문화포털 수집 검토'});
      assert.deepEqual(await questions.getByRole('heading',{level:4}).allTextContents(),[
        '문화·체험 행사에 해당하나요?','어떤 활동에 예약이 필요한가요?','운영 시간은 각각 어떤 활동과 요일에 적용되나요?'
      ]);
      const basic=questions.getByText('공식 축제 목록의 기본 정보',{exact:true});
      const period=questions.getByText('2026-08-29 ~ 2026-11-30',{exact:true});
      assert.equal(await period.isVisible(),false);
      await basic.click();assert.equal(await period.isVisible(),true);await basic.click();
      const scope=questions.locator('section').filter({has:page.getByRole('heading',{name:'문화·체험 행사에 해당하나요?'})});
      await scope.getByRole('link',{name:'포스터 원문 보기'}).click();
      assert.match(await page.locator(':focus').innerText(),/야외전시/);
      await questions.getByText('포스터 대체문구 원문 보기',{exact:true}).click();
      assert.equal(await questions.getByRole('link',{name:'행사 홈페이지에서 확인'}).getAttribute('href'),homepages[0]);
      const hours=questions.locator('section').filter({has:page.getByRole('heading',{name:/운영 시간/})});
      assert.match(await hours.innerText(),/일 14:00/);
      assert.match(await hours.innerText(),/조각놀이터[^\n]+16:00/);
      await button('진행 방식 입력').click();
      assert.equal(await page.locator('#classification-delivery').evaluate(el=>el===document.activeElement),true);
      await page.locator('#classification-delivery').selectOption('offline');
      assert.equal(await task.getByText('진행 방식 입력').count(),0);
      await button('개최 지역 입력').click();
      assert.ok(await page.locator('[data-filter-key="location"]').evaluate(el=>el.contains(document.activeElement)));
      const poster=questions.locator('details').filter({has:page.getByText('포스터 대체문구 원문 보기',{exact:true})});
      assert.equal(await poster.evaluate(el=>el.open),false);
      await hours.getByRole('link',{name:'포스터 원문 보기'}).first().click();
      assert.equal(await poster.evaluate(el=>el.open),true);
      assert.equal(await poster.locator('li').count(),4);
      assert.equal(await panel.getByText(fixture.collectionReview.issues[2].evidence[2],{exact:true}).count(),1);
      await poster.locator('summary').click();
      assert.equal(await page.locator('#classification-delivery').inputValue(),'offline');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'mobile layout');
      assert.equal(await questions.evaluate(el=>[...el.querySelectorAll('dd,blockquote,summary')].filter(n=>n.offsetWidth).every(n=>n.scrollWidth<=n.clientWidth+1)),true);
      await page.close();console.log('PASS actual workspace '+width+'px: source links, draft-aware counts, focus, excerpts, one poster copy, no clipping');
    }
    assert.equal(writes,0);
  } finally {await browser.close();}
}
