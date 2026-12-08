"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {AiProgressCard} from './AiRunProgress';
import {reasonText} from '@/app/lib/review/presentation';
import {failureDetail,failureLines} from '@/app/lib/pc-worker/failure-detail';
import type {WorkerRun} from '@/app/lib/pc-worker/contracts';
import {primaryButton,secondaryButton} from './ReviewEditors';

type Row={quality?:string|null;differences?:{field:string;before:string|null;after:string|null}[];missing?:string[];jobId:string;sourceItemId:string;sourceName:string;title:string;attempt:string|null;reason:string;detail:unknown;candidate:string|null};
type Result={jobId:string;title:string;state:string;reason:string|null;candidate:string|null;detail:unknown};
const endpoint='/api/admin/review-assistance';
export const retryHistoryKey='machimoa.translation-retry.last-run';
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
function RetryProgress({run,requestedCount,results,submitting,uncertain,disabled,onCandidate}:{
  run?:WorkerRun;requestedCount?:number;results:Result[];submitting:boolean;uncertain:boolean;disabled:boolean;onCandidate?:(id:string)=>void;
}){
  const count=(state:string)=>results.filter(row=>row.state===state).length;
  const total=requestedCount ?? (results.length || run?.counts.selected);
  const created=count('completed'),failed=count('failed'),skipped=count('skipped'),unknown=count('unknown');
  const confirmed=created+failed+skipped;
  const final=total!==undefined && total>0 && confirmed===total;
  const waiting=submitting && !uncertain;
  const interrupted=run && ['stopped','auth_required','failed'].includes(run.state);
  const needsCheck=!final && (uncertain || unknown>0 || run?.state==='unknown' || (!run && !submitting)
    || (run && run.state!=='running' && !interrupted));
  const active=run?.state==='running' && !needsCheck && !final;
  const status=waiting?'접수 확인 중':interrupted ? (run.state==='auth_required'?'PC 인증 확인 필요':'처리 중단') : final?'처리 완료':
    needsCheck?'결과 확인 필요':'처리 중';
  const summary=[
    results.length>0 && `후보 생성 ${created}건`,results.length>0 && `다시 실패 ${failed}건`,
    skipped>0 && `건너뜀 ${skipped}건`,unknown>0 && `결과 불명 ${unknown}건`,
    (final || interrupted || needsCheck) && results.length>0 && `미처리 ${count('unprocessed')}건`
  ].filter(Boolean).join(' · ');
  return <section aria-label="번역 재실행 진행">
    <AiProgressCard title={`번역 재실행${total===undefined?'':' '+total+'건'} · ${status}`}
      total={total} confirmed={confirmed} moving={Boolean(waiting || (active && total===undefined))}
      countLabel={total===undefined?undefined:`${total}건 중 ${confirmed}건 처리 완료`}
      tone={needsCheck || interrupted?'text-info-status':'text-info-body'} summary={summary}>
      {run?.code==='common_failure'&&<p>공통 장애로 중단했습니다. PC 인증과 사용량 한도를 확인해 주세요.</p>}
      {results.map(row=><div key={row.jobId} className="mt-2 min-w-0 border-t border-info-rule pt-2 break-words">
        <p>{row.title} · {row.state==='running'&&(needsCheck||interrupted)?'결과 확인 필요':active&&row.state==='unprocessed'?'순서 대기':states[row.state]}</p>
        {row.reason&&<p>{reasons[row.reason]}</p>}
        {row.state==='failed'&&<Evidence detail={row.detail}/>}
        {row.candidate&&<button type="button" className={secondaryButton} disabled={disabled} onClick={()=>onCandidate?.(row.candidate!)}>저장된 후보 열기</button>}
      </div>)}
    </AiProgressCard>
  </section>;
}

export function TranslationRetryPanel({enabled,connected,run,start,onCandidate,onFacts,disabled=false,
  requestId,requestedCount,onRequest,onPreparing,uncertain,connectingRun,children}:{
  enabled:boolean;connected:boolean;run?:WorkerRun;start:(id:string)=>void;disabled?:boolean;
  requestId?:string;requestedCount?:number;onRequest:(id:string,total:number)=>void;onPreparing:(value:boolean)=>void;uncertain:boolean;connectingRun:boolean;children:ReactNode;
  onCandidate?:(id:string)=>void;onFacts?:(id:string,source:string)=>void;
}){
  const [rows,setRows]=useState<Row[]|null>(null),[selected,setSelected]=useState<string[]>([]);
  const [report,setReport]=useState<{id:string;rows:Result[]}|null>(null);
  const results=report?.id===requestId ? report?.rows??[] : [];
  const currentRun=run?.requestId===requestId ? run : undefined;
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
      setRows(list);setReport({id,rows:result??[]});setError('');
      setSelected(old=>old.filter(a=>list.some(row=>row.reason==='ready'&&row.attempt===a)));
    }catch{if(seq===sequence.current)setError('최신 실행 상태를 확인하지 못했습니다.');}
  },[]);
  useEffect(()=>{
    const timer=setTimeout(()=>void refresh(requestId??''),0);
    const requests=sequence;
    return ()=>{clearTimeout(timer);requests.current++;};
  },[requestId,run,refresh]);
  const ready:Row[]=[],attention:Row[]=[],history=new Map<string,Row[]>();
  const readyItems=new Set<string>();
  for(const row of rows??[]){
    const key=row.sourceName+'/'+row.sourceItemId;
    if(row.reason==='ready'&&row.attempt){
      if(!readyItems.has(key)){ready.push(row);readyItems.add(key);}
    }else if(row.reason==='excluded'||row.reason==='candidate'&&row.quality!=='incomplete'){
      const entries=history.get(key);
      if(entries)entries.push(row);else history.set(key,[row]);
    }else if(row.reason!=='active'||!results.some(result=>result.jobId===row.jobId&&result.state==='running')){
      attention.push(row);
    }
  }
  async function submit(chosen:Row[]){
    if(guard.current||!enabled||!chosen.length)return;
    guard.current=true;setSending(true);onPreparing(true);
    const id=crypto.randomUUID();
    try{
      ++sequence.current;onRequest(id,chosen.length);setReport(null);
      await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'translation_retry',run:id,items:chosen.map(r=>({job:r.jobId,attempt:r.attempt}))})});
      start(id);
    }catch{setError('재실행 요청의 접수 여부를 확인해 주세요.');}
    finally{guard.current=false;setSending(false);onPreparing(false);}
  }
  const pending=sending||!enabled||Boolean(error);
  function renderRow(row:Row){return <article key={row.jobId} className="min-w-0 space-y-2 border-t border-info-rule py-3 break-words">
      {row.reason==='ready'&&row.attempt?<label className="font-semibold"><input type="checkbox" checked={selected.includes(row.attempt)}
        onChange={e=>setSelected(old=>e.target.checked?[...old,row.attempt!]:old.filter(id=>id!==row.attempt))}/> {row.title}</label>:<h4>{row.title}</h4>}
      <Evidence detail={row.detail}/>
      {row.reason==='ready'?<button type="button" className={secondaryButton} disabled={pending} onClick={()=>void submit([row])}>이 글 다시 실행</button>:
        <><p>{reasons[row.reason]} {row.quality==='incomplete'&&'품질 검수 미완료 · 후보에서 검수 상태를 확인하세요.'}</p>
          {row.differences?.map(d=><p key={d.field}>{d.field} · {d.before??'미입력'} → {d.after??'미입력'}</p>)}
          {[...new Set(row.missing??[])].map(code=><p key={code}>{reasonText(code).title}</p>)}
          {row.candidate?<button type="button" className={secondaryButton} disabled={disabled} onClick={()=>onCandidate?.(row.candidate!)}>저장된 후보 열기</button>:
          ['source_changed','facts_changed','facts_needed'].includes(row.reason)&&<button type="button" className={secondaryButton} disabled={disabled} onClick={()=>onFacts?.(row.sourceItemId,row.sourceName)}>사실 검토 열기</button>}</>}
    </article>;}
  return <>
    {requestId?<RetryProgress run={currentRun} requestedCount={requestedCount} results={results}
      submitting={sending||connectingRun} uncertain={uncertain||Boolean(error)} disabled={disabled} onCandidate={onCandidate}/>:children}
    <section className="my-4 space-y-3 border-y border-info-rule py-4" aria-label="실패한 번역 재실행">
    <h3 className="font-semibold">{rows?'지금 재실행 가능한 글 '+ready.length+'건':'재실행 가능한 실패 확인 중'}</h3>
    <button type="button" className={secondaryButton} onClick={()=>void refresh(requestId??'')}>최신 상태 확인</button>
    {error&&<p role="alert">{error}</p>}
    {!connected&&ready.length>0&&<p>재실행하려면 검토 관리 상단에서 PC를 연결해 주세요.</p>}
    {ready.length>0&&<div className="flex flex-wrap items-center gap-3">
      <label><input type="checkbox" checked={selected.length===ready.length} ref={node=>{if(node)node.indeterminate=selected.length>0&&selected.length<ready.length;}}
        onChange={e=>setSelected(e.target.checked?ready.map(r=>r.attempt!):[])}/> 재실행 가능한 글 전체 선택</label>
      <button type="button" className={primaryButton} disabled={pending||!selected.length}
        onClick={()=>void submit(ready.filter(r=>selected.includes(r.attempt!)))}>선택한 {selected.length}건 다시 실행</button>
    </div>}
    {ready.map(renderRow)}
    {attention.length>0&&<section aria-label="확인 필요"><h4 className="font-semibold">확인 필요 {attention.length}건</h4>
      {attention.map(renderRow)}</section>}
    {history.size>0&&<details><summary>처리 이력 {history.size}건</summary>
      {Array.from(history,([key,entries])=>entries.length===1?renderRow(entries[0]):<details key={key}>
        <summary>{entries[0].title} · 기록 {entries.length}건</summary>{entries.map(renderRow)}</details>)}
    </details>}
    </section>
  </>;
}
