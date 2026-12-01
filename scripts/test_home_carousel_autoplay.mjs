// Actual carousel hooks/events with a deterministic clock and fake browser only.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import http from 'node:http';import https from 'node:https';import net from 'node:net';import dns from 'node:dns/promises';
const require=createRequire(import.meta.url),React=require('react'),ts=require('typescript'),root=path.resolve('.');
const deny=()=>{throw Error('external_network_forbidden');};globalThis.fetch=http.get=http.request=https.get=https.request=net.Socket.prototype.connect=dns.lookup=deny;syncBuiltinESMExports();
let slots=[],cursor=0,scheduled=[],dirty=false,tree,props,now,timers,nextTimer,visible,reduced,observer,focuses,modalCalls,listeners;
const react={...React,useState(initial){const i=cursor++;slots[i]??={value:typeof initial==='function'?initial():initial};return[slots[i].value,v=>{const next=typeof v==='function'?v(slots[i].value):v;if(next!==slots[i].value){slots[i].value=next;dirty=true;}}];},useRef(initial){const i=cursor++;return slots[i]??={current:initial};},useId(){const i=cursor++;return'local-'+i;},useEffect(fn,deps){const i=cursor++,prior=slots[i];if(!prior||deps.some((d,k)=>d!==prior.deps[k]))scheduled.push({i,fn,deps});}};
const cache=new Map();function load(name){const file=path.join(root,name);if(cache.has(file))return cache.get(file);const out={};cache.set(file,out);
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 new Function('require','exports',code)(s=>{if(s==='react')return react;if(s.endsWith('.module.css'))return{__esModule:true,default:new Proxy({},{get:(_,k)=>k})};if(s==='next/image')return{default:'img',__esModule:true};
 if(s.includes('PublicNavigationLink'))return{default:'a',__esModule:true};
 if(s.startsWith('.')||s.startsWith('@/')){const p=s.startsWith('@/')?path.join(root,s.slice(2)):path.resolve(path.dirname(file),s);for(const ext of ['','.ts','.tsx'])if(fs.existsSync(p+ext)&&fs.statSync(p+ext).isFile())return load(path.relative(root,p+ext).replaceAll('\\','/'));}return require(s);},out);return out;}
const Carousel=load('app/components/HomeFeaturedCarousel.tsx').default;
const nodes=t=>[t,...React.Children.toArray(t?.props?.children).filter(x=>typeof x==='object').flatMap(nodes)];
const node=predicate=>{const found=nodes(tree).find(predicate);assert(found,'missing node');return found;};
const button=label=>node(n=>n.type==='button'&&n.props['aria-label']===label);
const rotation=()=>node(n=>n.type==='button'&&'data-home-rotation'in n.props);
const stage=()=>node(n=>n.props?.className==='stage');
const active=()=>nodes(tree).find(n=>n.props?.['data-active']==='true')?.props['data-home-slide'];
const list=n=>Array.from({length:n},(_,i)=>({id:'synthetic-'+i,slug:'synthetic-'+i,title:'합성 콘텐츠 '+i,summary:'ローカル合成の要約 '+i,categoryLabel:'프로그램',imageUrl:null,period:null}));
const listen=(target,event,fn)=>{const key=target+':'+event;if(!listeners.has(key))listeners.set(key,new Set());listeners.get(key).add(fn);};
const unlisten=(target,event,fn)=>listeners.get(target+':'+event)?.delete(fn);
function emit(target,event){for(const fn of listeners.get(target+':'+event)??[])fn();commit();}
const style=()=>({setProperty(){},removeProperty(){}});
function commit(){for(let pass=0;pass<20;pass++){
 dirty=false;cursor=0;scheduled=[];tree=Carousel(props);
 for(const n of nodes(tree))if(n.props?.ref&&typeof n.props.ref==='object'&&!n.props.ref.current){
  n.props.ref.current=n.type==='dialog'?{showModal(){modalCalls.push('open');},close(){modalCalls.push('close');},querySelector(){return{focus(){tree.props.onFocusCapture();}};}}
   :n.type==='button'?{focus(){focuses++;tree.props.onFocusCapture();}}:{style:style(),querySelector(){return{focus(){focuses++;}};},parentElement:{querySelector(){return{focus(){focuses++;}};}}};
 }
 for(const e of scheduled){slots[e.i]?.cleanup?.();slots[e.i]={deps:e.deps,cleanup:e.fn()};}
 if(!dirty)return;
 }throw Error('effect_loop');}
function seed(n=6,locale='ko',reduce=false){
 for(const s of slots)s?.cleanup?.();slots=[];now=0;timers=new Map();nextTimer=0;listeners=new Map();visible=true;reduced=reduce;focuses=0;modalCalls=[];observer=null;
 globalThis.window={setTimeout(fn,ms){const id=++nextTimer;timers.set(id,{at:now+ms,fn});return id;},clearTimeout(id){timers.delete(id);},matchMedia(){return{get matches(){return reduced;},addEventListener:(e,f)=>listen('motion',e,f),removeEventListener:(e,f)=>unlisten('motion',e,f)};},scrollX:0,scrollY:0,innerWidth:1280,scrollTo(){}};
 globalThis.document={get visibilityState(){return visible?'visible':'hidden';},addEventListener:(e,f)=>listen('document',e,f),removeEventListener:(e,f)=>unlisten('document',e,f),body:{style:{}},documentElement:{clientWidth:1280}};
 globalThis.IntersectionObserver=class{constructor(cb){observer={cb,disconnected:false};}observe(){observer.cb([{isIntersecting:true}]);}disconnect(){observer.disconnected=true;}};
 props={items:list(n),locale};commit();
}
function tick(ms){const end=now+ms;for(let i=0;i<100;i++){const next=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next){now=end;return;}now=next[1].at;timers.delete(next[0]);next[1].fn();commit();}throw Error('timer_loop');}
const call=fn=>{fn();commit();};
const pointer=()=>({pointerId:1,isPrimary:true,button:0,clientX:200,clientY:50,currentTarget:{style:style(),setPointerCapture(){},hasPointerCapture(){return false;},releasePointerCapture(){}}});
let passed=0;const check=(name,fn)=>{fn();passed++;console.log('PASS '+name);};
for(const locale of ['ko','ja']){
 for(const count of [0,1])check(locale+' '+count+' items: no autoplay controls or timers',()=>{seed(count,locale);assert(!nodes(tree).some(n=>n.props&&'data-home-rotation'in n.props));assert.equal(timers.size,0);tick(60000);assert.equal(active(),count?0:undefined);});
 for(const count of [2,6])check(locale+' '+count+' items: exactly five seconds and cyclic wrap, no focus changes',()=>{seed(count,locale);assert.equal(timers.size,1);tick(4999);assert.equal(active(),0);tick(1);assert.equal(active(),1);tick((count-1)*5000);assert.equal(active(),0);assert.equal(focuses,0);assert.equal(timers.size,1);});
 check(locale+' rotation control is first, icon-only, translated, with quiet automatic announcements',()=>{seed(6,locale);const first=nodes(tree).find(n=>n.type==='button');assert('data-home-rotation'in first.props);assert.equal(rotation().props['aria-label'],locale==='ja'?'ピックアップの自動切替を一時停止':'대표 콘텐츠 자동 전환 일시정지');assert.equal(rotation().props.title,rotation().props['aria-label']);assert(React.Children.toArray(rotation().props.children).every(child=>typeof child!=='string'));assert.equal(node(n=>n.props?.role==='status').props['aria-live'],'off');assert(!('aria-pressed'in rotation().props));});
}
check('mouse hover pauses and leaving starts a complete new five-second period',()=>{seed();tick(4500);call(()=>tree.props.onPointerEnter({pointerType:'mouse'}));assert.equal(timers.size,0);tick(20000);assert.equal(active(),0);call(()=>tree.props.onPointerLeave());tick(4999);assert.equal(active(),0);tick(1);assert.equal(active(),1);});
check('touch entry does not create a sticky mouse hover pause',()=>{seed();call(()=>tree.props.onPointerEnter({pointerType:'touch'}));tick(5000);assert.equal(active(),1);});
check('keyboard focus stops persistently until explicit Play, including after hover/visibility events',()=>{seed();call(()=>tree.props.onFocusCapture());tick(15000);assert.equal(active(),0);assert.equal(node(n=>n.props?.role==='status').props['aria-live'],'polite');visible=false;emit('document','visibilitychange');visible=true;emit('document','visibilitychange');tick(5000);assert.equal(active(),0);call(()=>rotation().props.onClick());tick(5000);assert.equal(active(),1);});
check('click Pause cannot turn back on when pointer focus runs before click',()=>{seed();call(()=>rotation().props.onPointerDown());call(()=>tree.props.onFocusCapture());call(()=>rotation().props.onClick());tick(15000);assert.equal(active(),0);assert.equal(rotation().props['aria-label'],'대표 콘텐츠 자동 전환 재생');call(()=>rotation().props.onPointerDown());call(()=>rotation().props.onClick());tick(5000);assert.equal(active(),1);});
check('same-dot manual choice resets the interval without adding timers',()=>{seed();tick(4000);call(()=>node(n=>n.props?.['data-dot']===0).props.onClick());assert.equal(timers.size,1);tick(4999);assert.equal(active(),0);tick(1);assert.equal(active(),1);});
check('drag/swipe pauses, moves once, suppresses click and resets the interval',()=>{seed();const e=pointer();call(()=>stage().props.onPointerDown(e));tick(10000);assert.equal(active(),0);call(()=>stage().props.onPointerMove({...e,clientX:100}));call(()=>stage().props.onPointerUp({...e,clientX:100}));assert.equal(active(),1);let prevented=0;stage().props.onClickCapture({detail:1,preventDefault(){prevented++;},stopPropagation(){}});assert.equal(prevented,1);tick(4999);assert.equal(active(),1);tick(1);assert.equal(active(),2);});
check('vertical scroll and cancelled/lost pointer leave no stuck pause or unintended navigation',()=>{seed();const e=pointer();call(()=>stage().props.onPointerDown(e));call(()=>stage().props.onPointerMove({...e,clientY:200}));call(()=>stage().props.onPointerUp({...e,clientY:200}));assert.equal(active(),0);call(()=>stage().props.onPointerDown(e));call(()=>stage().props.onPointerCancel(e));call(()=>stage().props.onLostPointerCapture({...e,target:e.currentTarget}));tick(5000);assert.equal(active(),1);});
check('hidden tab and offscreen pause without backlog and resume after five fresh seconds',()=>{seed();tick(4000);visible=false;emit('document','visibilitychange');tick(30000);assert.equal(active(),0);visible=true;emit('document','visibilitychange');tick(4999);assert.equal(active(),0);tick(1);assert.equal(active(),1);call(()=>observer.cb([{isIntersecting:false}]));tick(30000);assert.equal(active(),1);call(()=>observer.cb([{isIntersecting:true}]));tick(5000);assert.equal(active(),2);});
check('reduced motion starts paused and changes stop rotation; explicit Play is required',()=>{seed(6,'ja',true);assert.equal(timers.size,0);assert.equal(rotation().props['aria-label'],'ピックアップの自動切替を再生');call(()=>rotation().props.onClick());tick(5000);assert.equal(active(),1);emit('motion','change');tick(5000);assert.equal(active(),1);reduced=false;emit('motion','change');tick(5000);assert.equal(active(),1);});
check('overview stops rotation, locks scrolling and restores opener without automatic resume',()=>{seed();call(()=>button('대표 콘텐츠 6개 모두 보기').props.onClick());assert(modalCalls.includes('open'));assert.equal(document.body.style.overflow,'hidden');tick(10000);assert.equal(active(),0);call(()=>button('닫기').props.onClick());assert.equal(document.body.style.overflow,undefined);tick(5000);assert.equal(active(),0);assert(focuses>0);});
check('keyboard navigation and focus restoration preserve previous/next/Home/End',()=>{seed();const key=key=>({key,altKey:false,ctrlKey:false,metaKey:false,target:{closest:()=>true,dataset:{}},preventDefault(){}});call(()=>tree.props.onKeyDown(key('End')));tick(0);assert.equal(active(),5);call(()=>tree.props.onKeyDown(key('ArrowRight')));tick(0);assert.equal(active(),0);call(()=>tree.props.onKeyDown(key('Home')));assert.equal(active(),0);tick(10000);assert.equal(active(),0);});
check('item changes, shrink to one and unmount clean every timer/listener/observer',()=>{seed();tick(4500);props={...props,items:props.items.map(p=>({...p,id:p.id+'new'}))};commit();tick(4999);assert.equal(active(),0);tick(1);assert.equal(active(),1);props={...props,items:list(1)};commit();assert.equal(active(),0);assert.equal(timers.size,0);for(const s of slots)s?.cleanup?.();assert.equal(timers.size,0);assert([...listeners.values()].every(s=>s.size===0));assert(observer.disconnected);});
const currentSlide=()=>node(n=>n.props?.['data-active']==='true');
const exits=()=>nodes(tree).filter(n=>n.props&&'data-home-exit'in n.props);
const finish=slide=>{const element={};call(()=>slide.props.onAnimationEnd({target:element,currentTarget:element}));};
check('first card is static; next transition keeps one inert outgoing card and cleans up on animation end',()=>{seed();assert.equal(currentSlide().props['data-enter'],undefined);call(()=>button('다음 콘텐츠').props.onClick());assert.equal(currentSlide().props['data-enter'],'next');assert.equal(exits().length,1);assert.equal(exits()[0].props['aria-hidden'],'true');assert.equal(exits()[0].props.inert,true);assert.equal(exits()[0].props.children.props.item.id,'synthetic-0');const slide=currentSlide();call(()=>slide.props.onAnimationEnd({target:{},currentTarget:{}}));assert.equal(exits().length,1);finish(slide);assert.equal(exits().length,0);assert.equal(currentSlide().props['data-enter'],undefined);assert.equal(timers.size,1);});
check('previous wrap and automatic forward wrap retain the correct 16px physical direction',()=>{seed();call(()=>button('이전 콘텐츠').props.onClick());assert.equal(active(),5);assert.equal(currentSlide().props['data-enter'],'previous');assert.equal(node(n=>n.props?.className==='deck').props.style['--home-enter-x'],'-16px');tick(5000);assert.equal(active(),0);assert.equal(currentSlide().props['data-enter'],'next');assert.equal(node(n=>n.props?.className==='deck').props.style['--home-enter-x'],'16px');});
check('rapid alternating navigation replaces motion without queues and ignores stale completion',()=>{seed();call(()=>button('다음 콘텐츠').props.onClick());const stale=currentSlide();call(()=>button('다음 콘텐츠').props.onClick());call(()=>button('이전 콘텐츠').props.onClick());assert.equal(active(),1);assert.equal(exits().length,1);assert.equal(currentSlide().props['data-enter'],'previous');finish(stale);assert.equal(exits().length,1);finish(currentSlide());assert.equal(exits().length,0);assert.equal(active(),1);});
check('same dot after completion does not replay motion or steal focus',()=>{seed();call(()=>button('다음 콘텐츠').props.onClick());finish(currentSlide());const key=currentSlide().key;call(()=>node(n=>n.props?.['data-dot']===1).props.onClick());assert.equal(currentSlide().key,key);assert.equal(currentSlide().props['data-enter'],undefined);assert.equal(exits().length,0);assert.equal(focuses,0);});
check('reduced motion permits explicit autoplay but never enters or leaves animated layers',()=>{seed(6,'ja',true);call(()=>rotation().props.onClick());tick(5000);assert.equal(active(),1);assert.equal(currentSlide().props['data-enter'],undefined);assert.equal(exits().length,0);reduced=false;emit('motion','change');assert.equal(currentSlide().props['data-enter'],undefined);assert.equal(exits().length,0);call(()=>button('次のコンテンツ').props.onClick());assert.equal(currentSlide().props['data-enter'],'next');reduced=true;emit('motion','change');assert.equal(currentSlide().props['data-enter'],undefined);assert.equal(exits().length,0);assert.equal(timers.size,0);});
check('replaced content set and single-card states cannot show an outgoing card from the old set',()=>{seed();call(()=>button('다음 콘텐츠').props.onClick());props={...props,items:props.items.map(item=>({...item,id:item.id+'new'}))};commit();assert.equal(exits().length,0);props={...props,items:list(1)};commit();assert.equal(exits().length,0);assert.equal(currentSlide().props['data-enter'],undefined);});
check('a touch capture handoff from a card child to the stage preserves the swipe', () => {
  seed();
  const e = pointer();
  const child = {};
  call(() => stage().props.onPointerDown({ ...e, target: child }));
  call(() => stage().props.onPointerMove({ ...e, target: child, clientX: 184 }));
  call(() => stage().props.onLostPointerCapture({ ...e, target: child }));
  call(() => stage().props.onPointerUp({ ...e, target: e.currentTarget, clientX: 88 }));
  assert.equal(active(), 1);
});
check('losing capture on the stage cancels the drag and the next swipe still works', () => {
  seed();
  const e = pointer();
  const finish = { ...e, target: e.currentTarget, clientX: 88 };
  call(() => stage().props.onPointerDown(e));
  call(() => stage().props.onPointerMove(finish));
  call(() => stage().props.onLostPointerCapture(finish));
  call(() => stage().props.onPointerUp(finish));
  assert.equal(active(), 0);
  call(() => stage().props.onPointerDown(e));
  call(() => stage().props.onPointerMove(finish));
  call(() => stage().props.onPointerUp(finish));
  assert.equal(active(), 1);
});
console.log(JSON.stringify({passed,real_network:0,db:0,ai:0}));
