// Actual classification modules + panel handlers with fake Auth/RPC only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),ts=require('typescript'),React=require('react');
const root=fileURLToPath(new URL('../',import.meta.url));
let states=[],refs=[],cursor=0,rc=0,effects=[];
const fakeReact={...React,useState(initial){const i=cursor++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return[states[i],v=>states[i]=typeof v==='function'?v(states[i]):v];},useRef(v){return refs[rc++]??={current:v};},useEffect(fn){effects.push(fn);}};
const cache=new Map();
function load(name){const file=path.resolve(root,name);if(file.endsWith('.json'))return {default:JSON.parse(fs.readFileSync(file,'utf8'))};if(cache.has(file))return cache.get(file);const out={};cache.set(file,out);new Function('require','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText)(s=>{if(s==='./ReviewAssistance')return {useAdvice:()=>[],FactAdvice:()=>null};if(s.endsWith('.css'))return {};if(s==='react')return fakeReact;if(s==='next/link')return{default:()=>null};if(s.startsWith('@/')||s.startsWith('.')){const t=s.startsWith('@/')?path.join(root,s.slice(2)):path.resolve(path.dirname(file),s);for(const x of ['.ts','.tsx',''])if(fs.existsSync(t+x))return load(path.relative(root,t+x));}return require(s);},out);return out;}
let checks=0;const ok=v=>{assert.ok(v);checks++;},eq=(a,b)=>{assert.deepEqual(a,b);checks++;},fails=fn=>{assert.throws(fn);checks++;};
const {classificationCommand,classificationDraft,classificationDetail,classificationMissing,classificationFilters,classificationFilterFacts,classificationMatches,classificationApplyCommand,classificationSelection,classificationConfirmationNote}=load('app/lib/review/classification.ts');
const {classificationRequest}=load('app/lib/review/classification-handler.ts');
const {ClassificationStore}=load('app/lib/review/classification-store.ts');
const {AdminAccessError}=load('app/lib/auth/admin-policy.ts');
const Panel=load('app/components/admin/ClassificationPanel.tsx').default;
const id='40000000-0000-4000-8000-000000000901',revision='a'.repeat(64),version='b'.repeat(64);
const facts={productType:'living_guide',category:'living',scope:'unknown',regions:[],evidence:'',foreignEligibility:'unknown',delivery:'online',deadlineKind:'',deadlineOn:'',eventStart:'',eventEnd:''};
const base={id,revision,version,classificationVersion:0,active:false,category:'living',facts,filters:null,note:'',editable:true,ready:false,reasons:[],sourceReasons:[]};
const command={revision,version,classificationVersion:0,facts,filters:null,note:'합성 원문을 확인하여 생활 안내로 재분류합니다.'};
eq(classificationCommand(command),command);eq(classificationCommand({...command,note:''}).note,'');eq(classificationDetail(base,id),base);
for(const category of ['policy','program','event','youth_space','living']){eq(classificationDraft(facts,category).category,category);const f=classificationFilters(category,null);eq(f?.category??null,['policy','living'].includes(category)?null:category);}
for(const bad of [{...command,actor:id},{...command,source:'myseoul_program'},{...command,classificationVersion:-1},{...command,facts:{...facts,category:'invalid'}},{...command,filters:{}},{...command,note:'x'.repeat(4001)},{...command,facts:{...facts,productType:''}},{...command,facts:{...facts,delivery:'unknown'}}])fails(()=>classificationCommand(bad));
eq(classificationMissing({...facts,category:'event',productType:'event_program'},null),['scope','eventStart','eventEnd','filters']);
const pf=classificationFilters('program',null);pf.delivery={status:'known',value:'onsite'};pf.application={status:'known',value:{deadlineKind:'fixed',start:null,end:{value:'2099-10-15T18:00:00+09:00',precision:'minute'},sourceStatus:'closed'}};
const linked=classificationFilterFacts({...facts,category:'program'},pf);eq(linked.delivery,'offline');eq(linked.deadlineKind,'fixed');eq(linked.deadlineOn,'2099-10-15');eq(linked.scope,'unknown');
const ef=classificationFilters('event',null);ef.schedule={status:'known',value:{kind:'occurrences',recurrence:null,occurrences:[{start:{value:'2099-10-11',precision:'day'},end:{value:'2099-10-12',precision:'day'}},{start:{value:'2099-10-15',precision:'day'},end:{value:'2099-10-16',precision:'day'}}]}};
const dates=classificationFilterFacts({...facts,category:'event'},ef);eq(dates.eventStart,'2099-10-11');eq(dates.eventEnd,'2099-10-16');
ok(classificationMatches({...base,classificationVersion:1,note:command.note,facts:Object.fromEntries(Object.entries(facts).reverse())},command));ok(!classificationMatches({...base,classificationVersion:2,note:command.note},command));
const from={...facts,category:'program',deadlineKind:'fixed',deadlineOn:'2099-01-31'};eq(classificationDraft(from,'event').deadlineOn,'');eq(classificationDraft(from,'policy').deadlineOn,'2099-01-31');
let calls=[];const store=new ClassificationStore({rpc:async(name,args)=>{calls.push({name,args});return{data:base,error:null};}});
await store.get(id);eq(calls[0].name,'admin_review_classification_detail');await store.save(id,command,id);eq(calls[1].args.p_actor,id);eq(calls[1].args.p_facts,facts);ok(!calls.some(c=>/claim|enqueue|publish|provider/.test(c.name)));
for(const [dbCode,code] of [['PT409','conflict'],['PT422','invalid_input'],['PT404','not_found'],['other','unavailable']]){await assert.rejects(new ClassificationStore({rpc:async()=>({error:{code:dbCode},data:null})}).get(id),e=>e.code===code);checks++;}
let authorized=0,gets=0,saves=0;const deps={authorize:async()=>{authorized++;return{userId:id};},store:()=>({get:async()=>{gets++;return base;},save:async(_,c,actor)=>{saves++;eq(actor,id);eq(c,command);return base;}})};
const url='http://localhost:3227/api/admin/review-classification/'+id;
const req=(body=command,headers={Origin:'http://localhost:3227','Content-Type':'application/json'})=>new Request(url,{method:'POST',headers,body:JSON.stringify(body)});
let res=await classificationRequest(new Request(url),id,deps);eq(res.status,200);eq(gets,1);eq(saves,0);ok(res.headers.get('cache-control').includes('no-store'));
res=await classificationRequest(req(),id,deps);eq(res.status,200);eq(saves,1);
for(const request of [req(command,{Origin:'http://evil.invalid','Content-Type':'application/json'}),req(command,{'Content-Type':'application/json'}),req({...command,actor:id}),new Request(url,{method:'PUT',headers:{Origin:'http://localhost:3227'}}),new Request(url,{method:'POST',headers:{Origin:'http://localhost:3227','Content-Type':'application/json'},body:'"'+ 'a'.repeat(160001)+'"'})]){res=await classificationRequest(request,id,deps);ok(res.status>=400);ok(res.headers.get('cache-control').includes('no-store'));}eq(saves,1);
for(const status of ['signed_out','forbidden']){res=await classificationRequest(req(),id,{...deps,authorize:async()=>{throw new AdminAccessError(status);}});ok(res.status===401||res.status===403);}eq(saves,1);ok(authorized>0);
const nodes=t=>t?.type?.name==='ReviewValueRow'?nodes(t.type(t.props)):[t,...React.Children.toArray(t?.props?.children).flatMap(c=>typeof c==='object'?nodes(c):[])];
const text=t=>typeof t==='string'?t:React.Children.toArray(t?.props?.children).map(text).join('');
const props={id,disabled:false,onBlocked(){},onActive(){},onSaved:async()=>{},reference:React.createElement('details',{'data-test-reference':true},'합성 원문'),overview:React.createElement('section',{'data-test-overview':true},'합성 확인사항')};
const render=()=>{cursor=0;rc=0;effects=[];return Panel(props);};
const button=label=>{const n=nodes(render()).find(n=>n?.type==='button'&&text(n)===label);assert.ok(n,label);return n;};
const response=(item,status=200)=>new Response(JSON.stringify(status===200?{item}:{code:item}),{status});
const originalRAF=globalThis.requestAnimationFrame;globalThis.requestAnimationFrame=fn=>fn();
const originalFetch=globalThis.fetch;let fetches=[],mode='success',stored=null;
globalThis.fetch=async(u,o={})=>{assert.equal(u,'/api/admin/review-classification/'+id);fetches.push(o.body?JSON.parse(o.body):null);eq(o.cache,'no-store');eq(o.credentials,'same-origin');if(o.body&&mode==='unknown')throw Error('synthetic timeout');if(o.body&&mode==='unknown_completed'){stored={...base,classificationVersion:1,version:'c'.repeat(64),active:true,ready:true,note:JSON.parse(o.body).note};return response('unavailable',503);}if(!o.body&&mode==='unknown_completed'&&stored)return response(stored);if(o.body&&mode==='conflict')return response('conflict',409);return response(o.body?{...base,classificationVersion:1,version:'c'.repeat(64),active:true,ready:true,note:JSON.parse(o.body).note}:base);};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function prepare(){states=[];refs=[];render();effects[0]();await settle();button('분류 변경').props.onClick();}
try{
 await prepare();ok(!text(render()).includes('미저장 변경'));eq(button('분류 변경 닫기').props.disabled,false);
 const form=nodes(render()).find(n=>n?.type==='form');form.props.onSubmit({preventDefault(){}});form.props.onSubmit({preventDefault(){}});await settle();eq(fetches.filter(Boolean).length,1);eq(states[0].active,true);eq(states[3],false);
 for(mode of ['conflict','unknown']){fetches=[];await prepare();await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});eq(states[7],base.note);eq(states[3],true);eq(fetches.filter(Boolean).length,1);if(mode==='unknown'){eq(button('분류·필수값 저장·재판정').props.disabled,true);button('입력을 유지하고 저장 상태 확인').props.onClick();await settle();eq(fetches.filter(Boolean).length,1);eq(states[7],base.note);eq(button('분류·필수값 저장·재판정').props.disabled,true);}}
 fetches=[];stored=null;mode='unknown_completed';await prepare();await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});eq(states[3],true);eq(states[7],base.note);button('입력을 유지하고 저장 상태 확인').props.onClick();await settle();eq(states[3],false);eq(fetches.filter(Boolean).length,1);eq(states[0].classificationVersion,1);
 // Unresolved native reasons are read-back state, not client-confirmed completion.
 fails(()=>classificationDetail({...base,id:'another'},id));fails(()=>classificationDetail({...base,active:true},id));
 const sourceFilters=classificationFilters('program',null);sourceFilters.delivery={status:'known',value:'onsite'};sourceFilters.location={status:'known',value:{scope:'specific',venues:[{province:'11',district:null,facility:'',address:''}]}};sourceFilters.application={status:'known',value:{deadlineKind:'none',start:null,end:null,sourceStatus:'unknown'}};
 eq(classificationFilters('event',sourceFilters).location,sourceFilters.location);eq(classificationFilters('event',sourceFilters).schedule.status,'unknown');eq(classificationFilters('event',sourceFilters).topic.status,'unknown');
 const programItem={...base,category:'program',facts:{...facts,productType:'event_program',category:'program',delivery:'offline',deadlineKind:'none'},filters:sourceFilters};
 globalThis.fetch=async()=>response(programItem);states=[];refs=[];render();effects[0]();await settle();button('분류 변경').props.onClick();
 let select=nodes(render()).find(n=>n?.type==='select');select.props.onChange({target:{value:'event'}});eq(states[2].location,sourceFilters.location);eq(states[1].deadlineKind,'');
 nodes(render()).find(n=>n?.type==='select').props.onChange({target:{value:'program'}});eq(states[2],sourceFilters);eq(states[1],programItem.facts);
 const filterNode=nodes(render()).find(n=>n?.props?.prefix==='classification');filterNode.props.onChange({...states[2],topic:{status:'known',value:'language_learning'}});
 nodes(render()).find(n=>n?.type==='select').props.onChange({target:{value:'event'}});nodes(render()).find(n=>n?.type==='select').props.onChange({target:{value:'program'}});eq(states[2].topic.value,'language_learning');eq(states[2].application,sourceFilters.application);
 // Preserve populated drafts, dependent editors, and optional legacy place metadata.
 const seedFilters=structuredClone(sourceFilters);seedFilters.topic={status:'known',value:'language_learning'};seedFilters.audience={status:'known',value:'other'};seedFilters.application={status:'known',value:{deadlineKind:'fixed',start:{value:'2099-10-01',precision:'day'},end:{value:'2099-10-15',precision:'day'},sourceStatus:'unknown'}};
 const seeded={...base,category:'',facts:{...facts,category:'',productType:'event_program',delivery:'offline'},drafts:{program:{facts:{...facts,category:'program',productType:'event_program',delivery:'offline',scope:'nationwide',evidence:'합성 원문: 전국 대상',deadlineKind:'fixed',deadlineOn:'2099-10-15'},filters:seedFilters}}};
 eq(classificationDetail(seeded,id).drafts.program.filters,seedFilters);
 const chosen=classificationSelection(seeded,seeded.facts,null,'program');eq(chosen.filters,seedFilters);eq(chosen.facts.delivery,'offline');eq(classificationMissing(chosen.facts,chosen.filters),[]);
 eq(classificationSelection(seeded,{...seeded.facts,scope:'specific',regions:['41'],evidence:'합성 직접 입력'},null,'program').facts.regions,['41']);
 eq(classificationFilters('program',null,{...facts,delivery:'offline'}).delivery.value,'onsite');eq(classificationFilterFacts({...facts,delivery:'offline'},classificationFilters('program',null)).delivery,'offline');
 ok(classificationMissing({...facts,category:'policy',productType:'policy_reference',scope:'nationwide',evidence:'근거',foreignEligibility:'eligible',deadlineKind:'fixed'},null).includes('deadlineOn'));
 eq(classificationConfirmationNote('program',''),'');eq(classificationCommand({...command,note:''}).note,'');
 globalThis.fetch=async()=>response(seeded);states=[];refs=[];render();effects[0]();await settle();ok(nodes(render()).some(n=>n?.props?.id==='classification-category'));
 nodes(render()).find(n=>n?.props?.id==='classification-category').props.onChange({target:{value:'program'}});eq(states[2],seedFilters);eq(states[1].scope,'nationwide');
 let editFilters=nodes(render()).find(n=>n?.props?.prefix==='classification');eq(editFilters.props.fields,[]);
 globalThis.fetch=async()=>response({...seeded,category:'program',facts:{...seeded.facts,category:'program'},filters:classificationFilters('program',null)});states=[];refs=[];render();effects[0]();await settle();button('분류 변경').props.onClick();eq(states[2],seedFilters);eq(nodes(render()).find(n=>n?.props?.prefix==='classification').props.fields,[]);
 // Reference precedes editors, while the same slot remains present in ordinary review.
 let display=nodes(render());ok(display.findIndex(n=>n?.props?.['data-test-reference'])<display.findIndex(n=>n?.type==='form'));
 eq(display.filter(n=>n?.props?.['data-test-reference']).length,1);
 // Maintained rows edit a local working copy; applying never submits the classification.
 let rowWrites=0;const priorRowFetch=globalThis.fetch;globalThis.fetch=async(...args)=>{if(args[1]?.body)rowWrites++;return priorRowFetch(...args);};
 let rowButton=display.find(n=>n?.props?.['data-classification-edit']==='filter:topic');rowButton.props.onClick();
 let local=nodes(render()).find(n=>n?.props?.prefix==='classification-row');ok(local);eq(button('분류 변경 닫기').props.disabled,true);eq(states[2].topic,seedFilters.topic);
 const optionalDetails={open:false};let optionalFocused=false;const priorRegion=refs[1].current;
 refs[1].current={querySelector:()=>({querySelector:()=>({closest:()=>optionalDetails,focus(){optionalFocused=true;}})})};
 render();effects.at(-1)();ok(optionalDetails.open);ok(optionalFocused);refs[1].current=priorRegion;
 local.props.onChange({...states[2],topic:{status:'known',value:'other'}});
 eq(states[2].topic,seedFilters.topic);button('취소').props.onClick();eq(states[2].topic,seedFilters.topic);
 rowButton=nodes(render()).find(n=>n?.props?.['data-classification-edit']==='filter:topic');rowButton.props.onClick();
 local=nodes(render()).find(n=>n?.props?.prefix==='classification-row');local.props.onChange({...states[2],topic:{status:'known',value:'other'}});
 button('초안에 적용').props.onClick();eq(states[2].topic.value,'other');eq(states[17],null);
 ok(nodes(render()).some(n=>n?.type==='p'&&text(n)==='변경할 값 → 기타'));
 nodes(render()).find(n=>n?.props?.['data-classification-edit']==='filter:topic').props.onClick();
 let stopped=false;nodes(render()).find(n=>n?.props?.['data-classification-row']).props.onKeyDown({key:'Escape',preventDefault(){},stopPropagation(){stopped=true;}});ok(stopped);eq(states[2].topic.value,'other');
 // A new read-back version keeps the row input but prevents applying it.
 nodes(render()).find(n=>n?.props?.['data-classification-edit']==='filter:topic').props.onClick();
 states[0]={...states[0],version:'e'.repeat(64)};eq(button('초안에 적용').props.disabled,true);ok(nodes(render()).some(n=>n?.props?.role==='alert'&&text(n).includes('저장 버전')));
 button('취소').props.onClick();button('입력 취소').props.onClick();eq(rowWrites,0);
 display=nodes(render());ok(display.findIndex(n=>n?.props?.['data-test-overview'])<display.findIndex(n=>n?.props?.['data-test-reference']));
 const missingProgram={...seeded,drafts:{},category:'program',facts:{...chosen.facts,scope:'unknown',regions:[],evidence:''},filters:{...seedFilters,location:{status:'unknown',value:null}}};
 globalThis.fetch=async()=>response(missingProgram);states=[];refs=[];render();effects[0]();await settle();button('분류 변경').props.onClick();
 editFilters=nodes(render()).find(n=>n?.props?.prefix==='classification');editFilters.props.onChange({...missingProgram.filters,location:sourceFilters.location});
 ok(nodes(render()).find(n=>n?.props?.prefix==='classification').props.fields.includes('location'));
 ok(!nodes(render()).some(n=>n?.props?.idPrefix==='classification-')); // On-site review never adds residence input.
 eq(states[1].scope,'unknown');eq(states[1].evidence,'');
 const FilterInputs=load('app/components/admin/FilterReviewPanel.tsx').FilterInputs;const legacy=structuredClone(seedFilters);legacy.location.value.venues[0].facility='합성 시설';legacy.location.value.venues[0].address='합성 주소';
 cursor=0;rc=0;const inputTree=FilterInputs({data:legacy,fields:['location'],onChange(){},disabled:false});
 ok(!text(inputTree).includes('시설명 (선택)'));ok(!text(inputTree).includes('상세 주소 (선택)'));eq(classificationFilters('event',legacy).location.value.venues[0].facility,'합성 시설');
 const body={titleKo:'합성 제목',titleJa:'合成題名',summaryKo:'합성 요약',summaryJa:'合成概要',contentKo:'합성 본문',contentJa:'合成本文'};
 const pub={...base,active:true,ready:true,classificationVersion:1,version:'c'.repeat(64),publication:{version:'d'.repeat(64),category:'program',content:body,applied:false}};
 eq(classificationDetail(pub,id).publication.content,body);eq(classificationDetail({...pub,publication:{...pub.publication,content:{...body,titleJa:null,summaryJa:null,contentJa:null}}},id).publication.content.contentJa,'');
 const apply={action:'apply_public',bodyReviewed:true,revision,version:pub.version,classificationVersion:1,publicationVersion:pub.publication.version,content:body,note:command.note};eq(classificationApplyCommand(apply),apply);
 for(const bad of [{...apply,actor:id},{...apply,bodyReviewed:false},{...apply,publicationVersion:'wrong'},{...apply,content:{...body,contentJa:''}}])fails(()=>classificationApplyCommand(bad));
 let applies=0;res=await classificationRequest(req(apply),id,{...deps,store:()=>({apply:async(_,c,actor)=>{applies++;eq(c,apply);eq(actor,id);return pub;}})});eq(res.status,200);eq(applies,1);ok(res.headers.get('cache-control').includes('no-store'));
 let current=pub,transport='success',writes=0;const completed={...pub,publication:{...pub.publication,category:'living',applied:true}};
 globalThis.fetch=async(u,o={})=>{if(o.body){writes++;if(transport==='unknown'){current=completed;return response('unavailable',503);}if(transport==='conflict')return response('conflict',409);return response(completed);}return response(current);};
 async function publicPrepare(){states=[];refs=[];current=pub;render();effects[0]();await settle();button('공개 본문 확인·재분류 적용').props.onClick();let t=render();nodes(t).find(n=>n?.type==='textarea').props.onChange({target:{value:command.note}});nodes(t).find(n=>n?.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});}
 await publicPrepare();props.onSaved=async()=>{throw Error('synthetic refresh failed');};await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});eq(states[13],false);eq(states[10],false);ok(text(render()).includes('적용은 완료했지만'));props.onSaved=async()=>{};
 transport='unknown';writes=0;await publicPrepare();await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});eq(states[10],true);eq(states[13],true);button('입력을 유지하고 저장 상태 확인').props.onClick();await settle();eq(states[10],false);eq(states[13],false);eq(writes,1);
 transport='conflict';writes=0;await publicPrepare();await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});current={...pub,version:'e'.repeat(64),publication:{...pub.publication,version:'f'.repeat(64),content:{...body,contentKo:'다른 검토자가 수정한 합성 본문'}}};button('입력을 유지하고 저장 상태 확인').props.onClick();await settle();eq(states[15],false);eq(states[14].contentKo,body.contentKo);eq(states[0].publication.content.contentKo,current.publication.content.contentKo);eq(button('재분류 적용').props.disabled,true);eq(writes,1);
 // Regression for the three reported paths: no selection, same category, and a real change.
 const {classificationMode}=load('app/lib/review/classification.ts');
 const {myseoulReviewReasons}=load('app/components/admin/MySeoulReviewPanel.tsx');
 const unresolvedReasons=[{code:'category_unresolved',text:'분류 확인 필요',supported:true},{code:'delivery_mode_unknown',text:'진행 방식 확인 필요',supported:true}];
 const normalReasons=myseoulReviewReasons({reasonGuidance:unresolvedReasons,filterInfo:null});
 eq(normalReasons,unresolvedReasons);ok(normalReasons!==unresolvedReasons);
 eq(classificationMode({category:''},'program'),'initial');
 eq(classificationMode({category:'program'},'program'),'confirm');
 eq(classificationMode({category:'program'},'event'),'change');
 const fullProgram={...missingProgram,filters:seedFilters,facts:{...chosen.facts,scope:'unknown',regions:[],evidence:''}};
 eq(classificationMissing(fullProgram.facts,fullProgram.filters),[]);
 const singleMissing={...seedFilters,topic:{status:'unknown',value:null}};
 eq(classificationMissing(fullProgram.facts,singleMissing),['filter:topic']);
 for(const delivery of ['online','unknown'])ok(classificationMissing({...fullProgram.facts,delivery},seedFilters).includes('scope'));
 ok(classificationMissing({...fullProgram.facts,category:'policy',productType:'policy_reference'},null).includes('scope'));ok(!classificationMissing({...fullProgram.facts,category:'policy',productType:'policy_reference'},null).includes('evidence'));
 let flowWrites=0;
 globalThis.fetch=async(_u,o={})=>{if(o.body)flowWrites++;return response(fullProgram);};
 states=[];refs=[];render();effects[0]();await settle();button('분류 변경').props.onClick();
 ok(text(render()).includes('현재 카테고리 확인'));eq(nodes(render()).find(n=>n?.type==='h3').props.children[1],0);
 eq(states[2],seedFilters);eq(states[1].scope,'unknown');eq(states[1].evidence,'');
 ok(!nodes(render()).some(n=>n?.props?.idPrefix==='classification-'));
 nodes(render()).find(n=>n?.props?.id==='classification-category').props.onChange({target:{value:'event'}});
 ok(text(render()).includes('변경할 카테고리'));eq(states[2].location,seedFilters.location);
 ok(!text(render()).includes('대상 지역의 원문 근거'));
 nodes(render()).find(n=>n?.props?.id==='classification-category').props.onChange({target:{value:'program'}});
 eq(states[2],seedFilters);eq(states[1],fullProgram.facts);eq(flowWrites,0);
 const absentCategory={...seeded,drafts:{},filters:null,facts:{...seeded.facts,scope:'unknown',regions:[],evidence:''}};
 props.overview=React.createElement('section',{'data-test-overview':true},normalReasons.map(r=>r.text).join(' · '));
 globalThis.fetch=async(_u,o={})=>{if(o.body)flowWrites++;return response(absentCategory);};
 states=[];refs=[];render();effects[0]();await settle();
 ok(text(render()).includes('카테고리 확정'));eq(nodes(render()).find(n=>n?.type==='h3').props.children[1],1);
 ok(!nodes(render()).some(n=>n?.props?.idPrefix==='classification-'));
 button('분류 변경 닫기').props.onClick();ok(text(render()).includes('분류 확인 필요'));ok(text(render()).includes('진행 방식 확인 필요'));
 button('분류 변경').props.onClick();eq(states[1].category,'');eq(flowWrites,0);
 nodes(render()).find(n=>n?.props?.id==='classification-category').props.onChange({target:{value:'program'}});
 ok(!text(render()).includes('대상 지역의 원문 근거'));eq(states[1].scope,'unknown');eq(flowWrites,0);
 // Opening from a reason uses the same lock as the header action.
 states[3]=false;states[13]=true;
 nodes(render()).find(n=>n?.props?.['aria-label']==='공통 카테고리 검토').props.onClick({target:{closest:()=>true}});eq(states[3],false);
 states[13]=false;states[10]=true;
 nodes(render()).find(n=>n?.props?.['aria-label']==='공통 카테고리 검토').props.onClick({target:{closest:()=>true}});eq(states[3],false);
 const spaceNews=classificationFilters('youth_space',null);spaceNews.spaceKind={status:'known',value:'news'};spaceNews.location={status:'not_applicable',value:null};
 eq(classificationMissing({...fullProgram.facts,category:'youth_space',deadlineKind:'',deadlineOn:'',scope:'nationwide',evidence:'합성 전국 이용 근거'},spaceNews),[]);
 eq(classificationMissing({...fullProgram.facts,category:'youth_space',deadlineKind:'',deadlineOn:''},spaceNews),['scope']);
 // Mode must be resolved before showing participant eligibility, while the
 // server command still rejects unresolved delivery.
 const undecided={...fullProgram,facts:{...fullProgram.facts,delivery:'unknown'},filters:{...seedFilters,delivery:{status:'unknown',value:null}}};
 globalThis.fetch=async()=>response(undecided);states=[];refs=[];render();effects[0]();await settle();button('분류 변경').props.onClick();
 ok(!text(render()).includes('대상 지역의 원문 근거'));
 ok(text(render()).includes('진행 방식'));
 fails(()=>classificationCommand({...command,facts:undecided.facts,filters:undecided.filters}));
 const modeInputs=nodes(render()).find(n=>n?.props?.prefix==='classification');
 modeInputs.props.onChange({...undecided.filters,delivery:{status:'known',value:'onsite'}});
 ok(!text(render()).includes('대상 지역의 원문 근거'));
 eq(states[1].scope,'unknown');eq(states[1].evidence,'');
 // Historic Seoul Culture Portal FESTIVAL observations via the actual panel, handler and store.
 const {festivalDraft}=load('app/lib/review/festivalDraft.ts');
 const publishedFacts = {...absentCategory, facts:{...absentCategory.facts,delivery:'unknown'}};
 const makeSource = (range, entries={}) => ({
   revision,category:'축제-문화/예술',facilityOnly:false,periodConflict:false,
   fields:Object.entries({period:range,...entries}).map(([field,value])=>({field,value}))
 });
 const mapo=makeSource('2026-06-04 ~ 2026-12-23',{venue:'마포아트센터 아트홀맥, 플레이맥',audience:'8세 이상 관람가능',hours:'프로그램별 상이',fee:'프로그램별 상이'});
 const choose=value=>nodes(render()).find(n=>n?.props?.id==='classification-category').props.onChange({target:{value}});
 let officeRecord, writeCount=0;
 const officeStore=new ClassificationStore({rpc:async(name,args)=>{
   if(name==='admin_review_reclassify'){
     eq(args.p_classification_version,officeRecord.classificationVersion);
     eq(args.p_version,officeRecord.version);eq(args.p_revision,officeRecord.revision);eq(args.p_actor,id);
     writeCount++;
     officeRecord={...officeRecord,active:true,classificationVersion:1,version:'d'.repeat(64),
       facts:args.p_facts,category:args.p_facts.category,filters:args.p_filters,note:args.p_note};
   } else eq(name,'admin_review_classification_detail');
   return {data:officeRecord,error:null};
 }});
 globalThis.fetch=(_u,o={})=>classificationRequest(o.body?req(JSON.parse(o.body)):new Request(url),id,{
   authorize:async()=>({userId:id}),store:()=>officeStore});
 async function mountPortal(record,source){
   officeRecord=record; props.festival=source; states=[];refs=[];render();effects[0]();await settle();
 }
 await mountPortal(publishedFacts,mapo);
 eq(states[0].category,'');eq(states[1].category,'event');eq(writeCount,0);
 eq(states[1].eventStart,'2026-06-04');eq(states[1].eventEnd,'2026-12-23');
 eq(states[1].deadlineOn,'');eq(states[2].location.status,'unknown');eq(states[2].topic.status,'unknown');
 eq(states[2].schedule.value.occurrences[0].start.precision,'day');
 // Operator fills only the remaining fields. No category selection is needed to save.
 const editFacts=()=>nodes(render()).find(n=>n?.props?.idPrefix==='classification-');
 editFacts().props.onChange({...states[1],delivery:'offline'});
 const editEvent=()=>nodes(render()).find(n=>n?.props?.prefix==='classification');
 editEvent().props.onChange({...states[2],topic:{status:'known',value:'culture_arts'},location:sourceFilters.location});
 const beforeSwitch=structuredClone({facts:states[1],filters:states[2]});
 choose('program');eq(states[1].deadlineOn,'');choose('event');
 eq({facts:states[1],filters:states[2]},beforeSwitch);eq(writeCount,0);
 ok(editEvent().props.fields.includes('topic'));ok(editFacts().props.editableFields.includes('delivery'));
 await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});
 eq(writeCount,1);eq(officeRecord.category,'event');
 await mountPortal(officeRecord,mapo);eq(states[1],beforeSwitch.facts);eq(states[2],beforeSwitch.filters);eq(writeCount,1);
 // Synthetic periods and hours below exercise separation; they are not production readbacks.
 const sculpture=makeSource('2026-08-29 ~ 2026-11-30',{hours:'전시 상시 운영 / 체험 프로그램 11:00~17:00'});
 await mountPortal(publishedFacts,sculpture);
 const sculptureSchedule=structuredClone(states[2].schedule);
 eq(sculptureSchedule.value.occurrences,[{start:{value:'2026-08-29',precision:'day'},end:{value:'2026-11-30',precision:'day'}}]);
 choose('living');choose('event');eq(states[2].schedule,sculptureSchedule);
 const skating=makeSource('2026-12-18 ~ 2027-02-09',{venue:'서울광장 스케이트장',fee:'1,000원'});
 await mountPortal({...publishedFacts,sourceReasons:['portal_booking_unknown']},skating);
 eq(states[1].category,'event');eq(states[0].sourceReasons,['portal_booking_unknown']);
 for(const [e,category,d1] of [
   [{...mapo,periodConflict:true},'event',''],
   [{...mapo,fields:[...mapo.fields,{field:'period',value:'2026-07-01 ~ 2026-12-23'}]},'event',''],
   [makeSource('2026-02-30 ~ 2026-12-23'),'event',''],
   [{...mapo,facilityOnly:true},'',''],[{...mapo,category:'상설시설'},'',''],
   [{...mapo,revision:'f'.repeat(64)},'',''],[undefined,'','']
 ]){
   await mountPortal(publishedFacts,e);eq(states[1].category,category);eq(states[1].eventStart,d1);
 }
 eq(festivalDraft(programItem,mapo),programItem);
 const corrected={...officeRecord,category:'event',active:true,classificationVersion:1,
   facts:{...beforeSwitch.facts,eventStart:'2026-07-01',eventEnd:'2026-07-15'}};
 eq(festivalDraft(corrected,mapo),corrected);
 const dated={...publishedFacts,drafts:{event:{facts:{...publishedFacts.facts,category:'event',
   eventStart:'2026-07-10',eventEnd:'2026-07-12'},filters:classificationFilters('event',null)}}};
 await mountPortal(dated,mapo);eq(states[1].eventStart,'2026-07-10');eq(states[1].eventEnd,'2026-07-12');
 const savedEventFacts={...dated.drafts.event.facts,eventStart:'2026-08-02',eventEnd:'2026-08-07'};
 await mountPortal({...publishedFacts,category:'event',facts:savedEventFacts},mapo);
 eq(states[1].eventStart,'2026-08-02');eq(states[1].eventEnd,'2026-08-07');
 for(const source of [mapo,sculpture,skating]){
   const record={...publishedFacts,sourceReasons:['portal_booking_unknown']};
   await mountPortal(record,source);
   const range=[states[1].eventStart,states[1].eventEnd];
   if(source!==mapo){choose('program');choose('event');}
   editFacts().props.onChange({...states[1],delivery:'offline'});
   editEvent().props.onChange({...states[2],topic:{status:'known',value:'festival_exchange'},location:sourceFilters.location});
   await nodes(render()).find(n=>n?.type==='form').props.onSubmit({preventDefault(){}});
   await mountPortal(officeRecord,source);
   eq(states[0].active,true);eq([states[1].eventStart,states[1].eventEnd],range);eq(states[0].sourceReasons,record.sourceReasons);
 }
 eq(writeCount,4);delete props.festival;
 console.log(JSON.stringify({checks,syntheticOnly:true,externalConnections:0,result:'passed'}));
}finally{globalThis.fetch=originalFetch;globalThis.requestAnimationFrame=originalRAF;}
