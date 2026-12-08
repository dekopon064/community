'use client';
import {useEffect,useRef,useState} from 'react';
import type {CandidateContent} from '@/app/lib/review/contracts';
import type {Offer} from '@/app/lib/review/assistance-facts';
import {eventTopics,programTopics} from '@/app/lib/contentFilters';
import {categories} from '@/app/lib/review/presentation';
import {workerSources} from '@/app/lib/pc-worker/contracts';
import {editAt} from './SeoulCandidateFindings';
import {secondaryButton} from './ReviewEditors';

const endpoint='/api/admin/review-assistance';
async function request(path:string,init?:RequestInit){
  const r=await fetch(endpoint+path,{credentials:'same-origin',cache:'no-store',...init});
  if(!r.ok)throw Error('read_failed');
  return r.json();
}
type Target={id:string;source:string;title:string;version:string};
export function AdviceBatch({locked,start,status}:{locked:boolean;start:(id:string)=>void;status?:string}){
  const [targets,setTargets]=useState<Target[]|null>(null),[selected,select]=useState<string[]>([]);
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const sending=useRef(false);
  async function inspect(){
    if(sending.current)return;
    sending.current=true;setBusy(true);
    try{const {items}=await request('');setTargets(items);select([]);setMessage('');}
    catch{setMessage('대상을 조회하지 못했습니다.');}finally{sending.current=false;setBusy(false);}
  }
  async function begin(){
    if(sending.current||locked||!targets||!selected.length||selected.length>100)return;
    sending.current=true;setBusy(true);
    try{
      const run=crypto.randomUUID();
      const items=targets.filter(t=>selected.includes(t.id)).map(({id,version})=>({id,version}));
      const receipt=await request('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({run,items})});
      if(receipt.run!==run)throw Error();
      start(run);setTargets(null);select([]);setMessage('');
    }catch{setMessage('대상·버전 확인이 필요합니다. 다시 조회해 주세요.');}
    finally{sending.current=false;setBusy(false);}
  }
  return <section className="my-5 space-y-3 border-t pt-4" aria-label="미확인 사실 입력 제안">
    <button type="button" className={secondaryButton} disabled={busy} onClick={inspect}>미확인 사실 입력 제안</button>
    {targets&&<><p>적합성 점검을 거친 사람 사실 review 중 새 제안 대상 {targets.length}건. 검토를 계속할 글을 선택하세요.</p>
      {targets.length>0&&<div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" disabled={busy} checked={selected.length===targets.length}
            ref={node=>{if(node)node.indeterminate=selected.length>0&&selected.length<targets.length;}}
            onChange={e=>select(e.target.checked?targets.map(t=>t.id):[])}/>
          새 제안 대상 전체 선택
        </label>
        <button type="button" className={secondaryButton} disabled={locked||busy||!selected.length||selected.length>100} onClick={begin}>선택한 {selected.length}건 입력 제안 실행</button>
      </div>}
      {selected.length>100&&<p role="status">한 번에 100건까지 실행할 수 있습니다. 일부 글의 선택을 해제해 주세요.</p>}
      {targets.map(t=><label key={t.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" disabled={busy} checked={selected.includes(t.id)} onChange={e=>select(ids=>e.target.checked?[...ids,t.id]:ids.filter(id=>id!==t.id))}/>{t.title} · {workerSources[t.source]}</label>)}</>}
    <p role="status">{message||status}</p>
  </section>;
}
type Result<T>={legacyRecovery?:boolean;qualityFailure?:string|null;retryAllowed?:boolean;started:boolean;result:T[]|null;category?:string;version?:string};
export function useAdvice<T>(kind:string,id:string,version:string){
  const [loaded,set]=useState<{url:string;data:Result<T>|null}|null>(null),[error,fail]=useState(false),[refresh,bump]=useState(0);
  const url='?'+new URLSearchParams({kind,id,version});
  useEffect(()=>{
    if(!id||!version)return;
    const controller=new AbortController();
    const reload=()=>bump(n=>n+1);
    window.addEventListener('review-assistance-finished',reload);
    request(url,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted){set({url,data});fail(false);}})
      .catch(()=>{if(!controller.signal.aborted)fail(true);});
    return ()=>{controller.abort();window.removeEventListener('review-assistance-finished',reload);};
  },[url,id,version,refresh]);
  return {response:loaded?.url===url?loaded.data:null,loaded:loaded?.url===url,error,reload:()=>bump(n=>n+1)};
}
const labels:Record<string,string>={...categories,...programTopics,...eventTopics,event_program:'행사·프로그램',policy_reference:'정책 참고자료',living_guide:'생활 안내',onsite:'오프라인',offline:'오프라인',online:'온라인',mixed:'온·오프라인',hybrid:'온·오프라인',children:'어린이',nationwide:'전국',specific:'특정 지역',eligible:'신청 가능',ineligible:'신청 불가',fixed:'마감일 있음',none:'정해진 마감 없음',closed:'마감',news:'소식',introduction:'공간 소개'};
export function offerLabel(row:Offer) {
  if(row.field==='filter:application'||row.field==='filter:schedule')return row.quote;
  return row.field==='filter:audience'&&row.value==='other'?'어린이 이외':labels[row.value]??row.value;
}
export function FactAdvice({advice,category,missing,label,apply,jump,disabled}:{advice:ReturnType<typeof useAdvice<Offer>>;category:string;missing:string[];label:(key:string)=>string;apply:(offers:Offer[])=>void;jump:(key:string)=>void;disabled:boolean}){
  const {response,error,reload}=advice;
  const [selected,select]=useState<string[]>([]);
  if(error)return <button type="button" className={secondaryButton} onClick={reload}>입력 제안 다시 조회</button>;
  if(!response||response.category!==category)return null;
  if(!response.result)return <p role="status">미확인 사실 입력 제안 결과 확인 필요</p>;
  const rows=response.result.filter(row=>missing.includes(row.field));
  const checked=rows.filter(row=>row.value&&selected.includes(row.field));
  if(!rows.length)return null;
  return <section aria-label="필드별 입력 제안" className="my-4 space-y-3"><h4 className="font-semibold">필드별 입력 제안</h4>
    {rows.map(row=><div key={row.field} className="min-w-0 break-words border-l-2 pl-3">
      <button type="button" className="underline min-h-11" onClick={()=>jump(row.field)} disabled={disabled}>{label(row.field)} 입력란</button>
      {row.value?<><label className="flex items-center gap-2"><input type="checkbox" disabled={disabled} checked={selected.includes(row.field)} onChange={e=>select(v=>e.target.checked?[...v,row.field]:v.filter(k=>k!==row.field))}/>{offerLabel(row)}</label>
      <blockquote>{row.quote}</blockquote><p>{row.where}</p>
      <button type="button" className={secondaryButton} disabled={disabled} onClick={()=>apply([row])}>이 제안 초안에 적용</button></>:<p>{row.question}</p>}
    </div>)}
    {rows.filter(r=>r.value).length>1&&<button type="button" className={secondaryButton} disabled={disabled||!checked.length} onClick={()=>apply(checked)}>선택한 제안 초안에 적용</button>}
  </section>;
}
type Finding={kind:'fact'|'style';field:keyof CandidateContent;section:string;before:string;after:string;quote:string;reason:string};
export function qualityPatch(saved:CandidateContent,current:CandidateContent,f:Finding){
  const value=current[f.field];
  if(!f.after||saved[f.field]!==value||!f.before||value.split(f.before).length!==2)return null;
  const replace=(text:string)=>text.replace(f.before,()=>f.after);
  const next={...current,[f.field]:replace(value)};
  const suffix=f.field.endsWith('Ko')?'Ko':'Ja';
  const summary=('summary'+suffix) as keyof CandidateContent,body=('content'+suffix) as keyof CandidateContent;
  if(f.field===summary&&current[body].includes(current[summary])){
    if(current[body]!==saved[body]||current[body].split(current[summary]).length!==2)return null;
    next[body]=current[body].replace(current[summary],()=>next[summary]);
  }else if(f.field===body&&current[summary].includes(f.before)){
    if(current[summary]!==saved[summary]||current[summary].split(f.before).length!==2)return null;
    next[summary]=replace(current[summary]);
  }
  return next;
}
export function CandidateQuality({id,version,saved,content,change,locked,retry}:{retry?:(run:string)=>void;id:string;version:string;saved:CandidateContent;content:CandidateContent;change:(c:CandidateContent)=>void;locked:boolean}){
  const {response,loaded,error,reload}=useAdvice<Finding>('quality',id,version);
  const [kept,keep]=useState<number[]>([]);
  const retrying=useRef(false);
  const [retryNotice,notify]=useState('');
  async function retryReview(){
    if(!retry||locked||retrying.current||!response?.retryAllowed)return;
    retrying.current=true;
    try{
      const run=crypto.randomUUID();
      const receipt=await request('',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'quality_retry',id,version,run})});
      if(receipt.run!==run)throw Error();
      retry(run);
      notify('품질 검수 요청 · 최신 기록에서 결과를 확인하세요.');
    }catch{notify('후보 버전과 최신 검수 상태를 확인해 주세요.');}
    finally{retrying.current=false;reload();}
  }
  return <section aria-label="후보 품질 검수" className="my-5 space-y-3 border-y py-4">
    <h3 className="font-semibold">후보 품질 검수</h3>
    {!response?.result?<><p role="status">{error?'품질 검수 기록 조회 실패':!loaded?'품질 검수 기록 조회 중':'후보 생성 완료 · 현재 버전 품질 검수 미완료'}</p>
      {response?.qualityFailure&&<p>{response.qualityFailure==='unanchored_quality_review'?'검수 제안과 원문 인용이 일치하지 않습니다.':response.qualityFailure==='invalid_review'?'검수 응답 형식을 확인해 주세요.':response.qualityFailure==='provider_stop'?'PC 실행기의 인증과 사용량 한도를 확인하세요.':'검수에 필요한 원문 근거를 확인해 주세요.'}</p>}
      {response?.started&&!response.qualityFailure&&!response.legacyRecovery&&<p>검수 시작 기록이 있고 완료 결과가 없습니다. 최신 기록을 확인하세요.</p>}
      {response?.legacyRecovery&&<p>이전 검수는 결과 불명으로 기록돼 있습니다. 이전 실행 종료가 확인되어 이 후보의 품질 검수만 한 번 요청할 수 있습니다.</p>}
      {response?.retryAllowed&&!retry&&<p>관리자 화면 상단에서 PC 실행기 연결과 진행 중인 작업을 확인하세요.</p>}
      {response?.retryAllowed&&<button type="button" className={secondaryButton} disabled={locked||!retry||JSON.stringify(content)!==JSON.stringify(saved)} onClick={retryReview}>{response.legacyRecovery?'품질 검수 1회 다시 요청':'품질 검수만 다시 실행'}</button>}
      <button type="button" className={secondaryButton} onClick={reload}>검수 결과 다시 확인</button>
      {retryNotice&&<p role="status">{retryNotice}</p>}</>:<>
      {!response.result.length&&<p>이 버전에서 추가로 제안된 문구가 없습니다.</p>}
      {(['fact','style'] as const).map(kind=>{
        const rows=response.result!.map((f,i)=>({f,i})).filter(x=>x.f.kind===kind);
        return rows.length>0&&<div key={kind}><h4 className="font-semibold">{kind==='fact'?'게시 전에 확인할 사실 차이':'선택 가능한 표현 개선'}</h4>
        {rows.map(({f,i})=>{const patch=qualityPatch(saved,content,f);
          return <div key={i} className="my-3 space-y-1 break-words"><p>{f.field.endsWith('Ko')?'한국어':'일본어'} · {f.section} · {f.reason}</p>
            {f.quote&&<blockquote>근거 · {f.quote}</blockquote>}<p>검수한 문장 · {f.before}</p>{f.after&&<p>제안 · {f.after}</p>}
            <div className="flex flex-wrap gap-2"><button type="button" className={secondaryButton} disabled={locked} onClick={()=>editAt(f.field,content[f.field]===saved[f.field]?f.before:null)}>해당 문장 편집</button>
            {f.after&&<button type="button" className={secondaryButton} disabled={locked||kept.includes(i)||!patch} onClick={()=>patch&&change(patch)}>수정안 초안에 적용</button>}
            <button type="button" className={secondaryButton} disabled={locked} aria-pressed={kept.includes(i)} onClick={()=>keep(v=>v.includes(i)?v.filter(key=>key!==i):[...v,i])}>{kept.includes(i)?'현재 문구 유지 선택됨':'현재 문구 유지'}</button></div></div>;})}</div>;
      })}</>}
  </section>;
}
