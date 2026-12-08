"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {reasonText} from '@/app/lib/review/presentation';
import {failureDetail,failureLines} from '@/app/lib/pc-worker/failure-detail';
import type {WorkerRun} from '@/app/lib/pc-worker/contracts';
import {primaryButton,secondaryButton} from './ReviewEditors';

type Row={quality?:string|null;differences?:{field:string;before:string|null;after:string|null}[];missing?:string[];jobId:string;sourceItemId:string;sourceName:string;title:string;attempt:string|null;reason:string;detail:unknown;candidate:string|null};
type Result={jobId:string;title:string;state:string;reason:string|null;candidate:string|null;detail:unknown};
const endpoint='/api/admin/review-assistance';
const historyKey='machimoa.translation-retry.last-run';
const reasons:Record<string,string>={
  source_changed:'원문 버전이 달라졌습니다.',facts_changed:'실패 당시와 현재의 확정 사실이 다릅니다.',
  facts_needed:'현재 필수 사실 또는 검토 상태를 확인해 주세요.',active:'이미 대기하거나 실행 중인 작업이 있습니다.',
  excluded:'제외된 글입니다.',permission:'수집원 권한을 확인해 주세요.',other_failure:'실패 원인과 PC 인증·한도를 확인해 주세요.',
  scope_unknown:'당시 기록으로 이 글의 번역 오류와 공통 호출 오류를 구분할 수 없습니다.',
  stage_unconfirmed:'번역 단계의 개별 실패인지 확인할 기록이 부족합니다.',version_unknown:'당시 사실 버전을 확인할 수 없습니다.',
  unconfirmed:'이전 시도의 종료 또는 저장 결과를 확인할 수 없습니다.',candidate:'저장된 후보가 있습니다.',
  attempt_changed:'선택한 뒤 다른 시도가 기록됐습니다.',eligibility_changed:'실행 직전 작업 상태가 바뀌었습니다.'
};
const states:Record<string,string>={completed:'후보 생성 완료',failed:'다시 실패',skipped:'상태 변경으로 건너뜀',
  running:'처리 중',unknown:'결과 확인 필요',unprocessed:'미처리'};
function Evidence({detail}:{detail:unknown}){
  if(!detail)return <p>당시 세부 사유 미기록</p>;
  let lines;
  try{lines=failureLines(failureDetail(detail));}catch{return <p>실패 근거 형식을 확인해 주세요.</p>;}
  return <><p>{lines[0]}</p><details><summary>실패 근거 보기</summary>{lines.slice(1).map((line,i)=><p key={i}>{line}</p>)}</details></>;
}
async function request<T>(url:string,options?:RequestInit):Promise<T>{
  const res=await fetch(url,{cache:'no-store',credentials:'same-origin',...options});
  if(!res.ok)throw Error('unavailable');
  return res.json();
}
export function TranslationRetryPanel({enabled,connected,run,start,onCandidate,onFacts,disabled=false}:{
  enabled:boolean;connected:boolean;run?:WorkerRun;start:(id:string)=>void;disabled?:boolean;
  onCandidate?:(id:string)=>void;onFacts?:(id:string,source:string)=>void;
}){
  const [rows,setRows]=useState<Row[]|null>(null),[selected,setSelected]=useState<string[]>([]);
  const [results,setResults]=useState<Result[]>([]),[runId,setRunId]=useState('');
  const [error,setError]=useState(''),[sending,setSending]=useState(false);
  const guard=useRef(false),sequence=useRef(0);
  const refresh=useCallback(async(id:string)=>{
    const seq=++sequence.current;
    try{
      const [list,result]=await Promise.all([
        request<Row[]>(endpoint+'?kind=translation_retry'),
        id?request<Result[]|null>(endpoint+'?kind=translation_retry&run='+encodeURIComponent(id)):Promise.resolve(null)
      ]);
      if(seq!==sequence.current)return;
      setRows(list);setResults(result??[]);setError('');
      setSelected(old=>old.filter(a=>list.some(row=>row.reason==='ready'&&row.attempt===a)));
    }catch{if(seq===sequence.current)setError('최신 실행 상태를 확인하지 못했습니다.');}
  },[]);
  useEffect(()=>{
    const timer=setTimeout(()=>{const id=sessionStorage.getItem(historyKey)??'';setRunId(id);void refresh(id);},0);
    const requests=sequence;
    return ()=>{clearTimeout(timer);requests.current++;};
  },[refresh]);
  useEffect(()=>{
    if(!run)return;
    const timer=setTimeout(()=>void refresh(runId),0);
    return ()=>clearTimeout(timer);
  },[run,runId,refresh]);
  const ready=(rows??[]).filter(row=>row.reason==='ready'&&row.attempt);
  async function submit(chosen:Row[]){
    if(guard.current||!enabled||!chosen.length)return;
    guard.current=true;setSending(true);
    const id=crypto.randomUUID();
    try{
      sessionStorage.setItem(historyKey,id);setRunId(id);setResults([]);
      await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'translation_retry',run:id,items:chosen.map(r=>({job:r.jobId,attempt:r.attempt}))})});
      start(id);
    }catch{setError('재실행 요청의 접수 여부를 확인해 주세요.');}
    finally{guard.current=false;setSending(false);}
  }
  const pending=sending||!enabled||Boolean(error);
  return <section className="my-4 space-y-3 border-y border-info-rule py-4" aria-label="실패한 번역 재실행">
    <h3 className="font-semibold">{rows?'재실행 가능한 실패 '+ready.length+'건':'재실행 가능한 실패 확인 중'}</h3>
    <button type="button" className={secondaryButton} onClick={()=>void refresh(runId)}>최신 상태 확인</button>
    {error&&<p role="alert">{error}</p>}
    {!connected&&ready.length>0&&<p>재실행하려면 검토 관리 상단에서 PC를 연결해 주세요.</p>}
    {ready.length>0&&<div className="flex flex-wrap items-center gap-3">
      <label><input type="checkbox" checked={selected.length===ready.length} ref={node=>{if(node)node.indeterminate=selected.length>0&&selected.length<ready.length;}}
        onChange={e=>setSelected(e.target.checked?ready.map(r=>r.attempt!):[])}/> 재실행 가능한 글 전체 선택</label>
      <button type="button" className={primaryButton} disabled={pending||!selected.length}
        onClick={()=>void submit(ready.filter(r=>selected.includes(r.attempt!)))}>선택한 {selected.length}건 다시 실행</button>
    </div>}
    {rows?.map(row=><article key={row.jobId} className="min-w-0 space-y-2 border-t border-info-rule py-3 break-words">
      {row.reason==='ready'&&row.attempt?<label className="font-semibold"><input type="checkbox" checked={selected.includes(row.attempt)}
        onChange={e=>setSelected(old=>e.target.checked?[...old,row.attempt!]:old.filter(id=>id!==row.attempt))}/> {row.title}</label>:<h4>{row.title}</h4>}
      <Evidence detail={row.detail}/>
      {row.reason==='ready'?<button type="button" className={secondaryButton} disabled={pending} onClick={()=>void submit([row])}>이 글 다시 실행</button>:
        <><p>{reasons[row.reason]} {row.quality==='incomplete'&&'품질 검수 미완료 · 후보에서 검수 상태를 확인하세요.'}</p>
          {row.differences?.map(d=><p key={d.field}>{d.field} · {d.before??'미입력'} → {d.after??'미입력'}</p>)}
          {[...new Set(row.missing??[])].map(code=><p key={code}>{reasonText(code).title}</p>)}
          {row.candidate?<button type="button" className={secondaryButton} disabled={disabled} onClick={()=>onCandidate?.(row.candidate!)}>저장된 후보 열기</button>:
          ['source_changed','facts_changed','facts_needed'].includes(row.reason)&&<button type="button" className={secondaryButton} disabled={disabled} onClick={()=>onFacts?.(row.sourceItemId,row.sourceName)}>사실 검토 열기</button>}</>}
    </article>)}
    {runId&&<section aria-label="이번 재실행 결과" aria-live="polite"><h4 className="font-semibold">이번 재실행 결과</h4>
      {!results.length&&run?.requestId!==runId&&<p>PC 실행 기록 확인 전 · 최신 상태를 확인해 주세요.</p>}
      {run?.requestId===runId&&<p>{run.state==='running'?'처리 중':run.state==='auth_required'?'PC 인증 확인 필요':run.state==='unknown'?'결과 확인 필요':run.state==='stopped'?(run.code==='common_failure'?'공통 장애로 중단 · PC 인증과 사용량 한도를 확인해 주세요.':'처리 중단 · 최신 상태를 확인해 주세요.'):run.state==='failed'?'실패 · 글별 결과를 확인해 주세요.':''}</p>}
      {results.map(r=><div key={r.jobId} className="border-t border-info-rule py-2"><p>{r.title} · {r.state==='running'&&run?.requestId===runId&&run.state==='unknown'?'결과 확인 필요':states[r.state]}</p>
        {r.reason&&<p>{reasons[r.reason]}</p>}{r.state==='failed'&&<Evidence detail={r.detail}/>}
        {r.candidate&&<button type="button" disabled={disabled} onClick={()=>onCandidate?.(r.candidate!)}>저장된 후보 열기</button>}</div>)}
    </section>}
  </section>;
}
