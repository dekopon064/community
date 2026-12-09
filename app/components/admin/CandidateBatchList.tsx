'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {workerSources} from '../../lib/pc-worker/contracts';
import {AiProgressCard} from './AiRunProgress';
import {primaryButton,secondaryButton} from './ReviewEditors';
import {useCandidateBatchWorker} from './PcWorkerPanel';

type Row={lastRun?:string;retryAllowed?:boolean;retained?:boolean;id:string;title:string;sourceName:string;version:string;quality:'ready'|'complete'|'unknown'|'incomplete'|'unavailable';fact:boolean;manual:boolean;style:boolean};
function token(row:Row){return row.version+":"+(row.lastRun??"");}
function eligible(row:Row){return row.quality==="ready"||Boolean(row.retryAllowed&&row.lastRun);}
type Step={recheck?:boolean;id:string;title:string;version:string;state:keyof typeof stepText};
const stepText={waiting:'접수 대기',checking:'점검 중',completed:'점검 완료',failed:'점검 미완료',skipped:'상태 변경으로 건너뜀',unknown:'결과 확인 필요',unprocessed:'미처리'};
const key='machimoa.candidate-quality.batch';
const endpoint='/api/admin/review-assistance';
async function read<T>(url:string,init?:RequestInit):Promise<T>{
  const response=await fetch(endpoint+url,{cache:'no-store',...init});
  if(!response.ok)throw Error('unavailable');
  return response.json();
}
function summary(row:Row){
  if(row.retained&&row.quality==='incomplete')return '재점검 실패 · 기존 결과 유지';
  if(row.quality==='complete'){
    const findings=[row.fact&&'사실 차이',row.manual&&'근거 확인 필요',row.style&&'표현 개선'].filter(Boolean);
    return findings.join(' · ')||'점검 완료 · 지적 없음';
  }
  return {ready:'AI 점검 전',unknown:'점검 결과 확인 필요',incomplete:'점검 실패',unavailable:'개별 상태 확인'}[row.quality];
}
function priority(row:Row){return row.fact?0:row.manual?1:row.style?2:3;}

export default function CandidateBatchList({children,revision,locked,open,current}:{children:ReactNode;revision:string;locked:boolean;open:(id:string,source:string)=>void;current?:string}){
  const worker=useCandidateBatchWorker();
  const [rows,setRows]=useState<Row[]|null>(null),[error,setError]=useState(false);
  const [selected,setSelected]=useState<Record<string,string>>({}),[page,setPage]=useState(0);
  const [first,setFirst]=useState(false),[run,setRun]=useState(()=>typeof window==='undefined'?'':sessionStorage.getItem(key)||''),[steps,setSteps]=useState<Step[]>([]);
  const [notice,setNotice]=useState(''),[preparing,setPreparing]=useState(false),[statusError,setStatusError]=useState(false);
  const [refresh,setRefresh]=useState(0),busy=useRef(false),master=useRef<HTMLInputElement>(null);
  const reload=useCallback(()=>setRefresh(n=>n+1),[]);
  useEffect(()=>{
    let live=true;
    read<Row[]>('?kind=quality_batch').then(data=>{
      if(!Array.isArray(data))throw Error();
      if(live){setRows(data);setError(false);}
    }).catch(()=>{if(live)setError(true);});
    return ()=>{live=false;};
  },[refresh,revision]);
  useEffect(()=>{
    window.addEventListener('review-assistance-finished',reload);
    return ()=>window.removeEventListener('review-assistance-finished',reload);
  },[reload]);
  const activeRun=worker.batch?.requestId===run?worker.batch:undefined;
  useEffect(()=>{
    if(!run)return;
    let live=true,timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const data=await read<Step[]>('?kind=quality_batch&run='+run);
        if(!Array.isArray(data))throw Error();
        if(live){setSteps(data);setStatusError(false);}
        if(live&&data.some(s=>['waiting','checking'].includes(s.state))&&(!activeRun||activeRun.state==='running'))
          timer=setTimeout(poll,1800);
      }catch{if(live)setStatusError(true);}
    }
    void poll();return ()=>{live=false;clearTimeout(timer);};
  },[run,activeRun,refresh]);
  const available=(rows??[]).filter(eligible);
  const ready=available.filter(r=>r.quality==='ready');
  const failed=available.filter(r=>r.quality==='incomplete');
  const chosen=available.filter(r=>selected[r.id]===token(r));
  const initial=chosen.filter(r=>r.quality==='ready').length;
  const all=ready.length>0&&initial===ready.length;
  useEffect(()=>{if(master.current)master.current.indeterminate=initial>0&&!all;},[initial,all]);
  function toggleInitial(){
    setSelected(previous=>{
      const next={...previous};
      for(const row of ready){
        if(all)delete next[row.id];
        else next[row.id]=token(row);
      }
      return next;
    });
  }
  function selectRows(items:Row[]){setSelected(Object.fromEntries(items.map(r=>[r.id,token(r)])));}
  async function start(){
    if(busy.current||!worker.available||locked||error||!chosen.length)return;
    busy.current=true;setPreparing(true);setNotice('');
    const id=crypto.randomUUID();
    try{
      const result=await read<{run:string}>('',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'quality_batch',run:id,items:chosen.map(({id,title,version,lastRun})=>({id,title,version,lastRun}))})});
      if(result.run!==id)throw Error();
      sessionStorage.setItem(key,id);setSteps(chosen.map(r=>({...r,state:'waiting'})));setRun(id);
      worker.start(id);setSelected({});
    }catch{setNotice('점검 접수를 확인하지 못했습니다. 최신 상태를 확인해 주세요.');}
    finally{busy.current=false;setPreparing(false);}
  }
  const sorted=first?[...(rows??[])].sort((a,b)=>priority(a)-priority(b)):(rows??[]);
  const last=Math.max(0,Math.ceil(sorted.length/25)-1),offset=Math.min(page,last)*25;
  const done=steps.filter(s=>!['waiting','checking','unknown','unprocessed'].includes(s.state)).length;
  const uncertain=worker.uncertain||activeRun?.state==='unknown';
  const freeze=locked||preparing||activeRun?.state==='running';
  return <div className="min-w-0 space-y-3">
    {error&&<p role="status">점검 대상 조회 실패 <button className="underline" onClick={reload}>다시 확인</button></p>}
    {rows===null?children:<>
      <p>전체 {rows.length}건 · <strong>점검 가능 {available.length}건</strong> · 상태 확인 필요 {rows.length-available.length}건</p>
      <p className="text-sm">점검 전 {ready.length}건 · 점검 완료 {available.length-ready.length-failed.length}건 · 점검 실패 {failed.length}건</p>
      <label className="flex items-center gap-2"><input ref={master} type="checkbox" disabled={freeze||error||!ready.length} checked={all} onChange={toggleInitial}/>모든 페이지의 점검 전 후보 전체 선택</label>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="underline" disabled={freeze||error||!available.length} onClick={()=>selectRows(available)}>점검 가능한 후보 전체 선택</button>
        {failed.length>0&&<button type="button" className="underline" disabled={freeze||error} onClick={()=>selectRows(failed)}>실패한 {failed.length}건만 선택</button>}
        <button type="button" className="underline" disabled={freeze||!chosen.length} onClick={()=>selectRows([])}>선택 해제</button>
      </div>
      <p role="status" className="text-sm">모든 페이지 · 처음 점검 {initial}건 · 재점검 {chosen.length-initial}건</p>
      {chosen.length>initial&&<p className="text-sm">재점검은 저장된 한·일 후보를 그대로 두고 최신 기준으로 AI를 다시 호출합니다.</p>}
      <button className={primaryButton} disabled={freeze||error||!chosen.length||!worker.available} onClick={start}>선택한 {chosen.length}건 AI 점검</button>
      {!worker.connected&&<p className="text-sm">점검하려면 상단에서 PC 실행기를 연결하세요.</p>}
      {notice&&<p role="status">{notice}</p>}
      {run&&<AiProgressCard title={uncertain?'후보 AI 점검 · 결과 확인 필요':activeRun?.state==='running'?'후보 AI 점검 중':activeRun&&activeRun.state!=='completed'?'후보 AI 점검 · 처리 결과':'후보 AI 점검'} confirmed={done} total={steps.length} moving={false} tone="text-info-body" summary={activeRun?.code==='quality_provider_stop'?'PC 실행기의 인증과 사용량 한도를 확인하세요.':'저장된 후보 버전의 점검 결과입니다.'}>
        {statusError&&<p>글별 상태 조회 실패</p>}
        {worker.error&&steps.some(s=>s.state==='waiting'||s.state==='checking')&&<p>PC 실행 상태를 확인할 수 없습니다. 상단의 PC 연결 상태를 확인하세요.</p>}
        <button className="underline" onClick={()=>{reload();if(worker.connected)worker.refresh();}}>점검 상태 다시 확인</button>
        <ul className="mt-2 space-y-2">{steps.map(s=>{
          const row=rows.find(r=>r.id===s.id&&r.version===s.version);
          const state=uncertain&&s.state==='checking'?'결과 확인 필요':
            s.recheck&&s.state==='completed'?'재점검 완료':
            s.recheck&&s.state==='failed'&&row?.retained?'재점검 실패 · 기존 결과 유지':stepText[s.state];
          return <li key={s.id} className="break-words">{s.title} · {state}
            {s.state==='completed'&&row?.quality==='complete'&&<><span> · {summary(row)}</span>
              {row.fact&&<button className="ml-1 underline" disabled={locked} onClick={()=>open(row.id,row.sourceName)}>사실 차이 검토</button>}</>}</li>;
        })}</ul>
      </AiProgressCard>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={first} onChange={e=>{setFirst(e.target.checked);setPage(0);}}/>사실 차이 있는 글부터 보기</label>
      <ul className="divide-y divide-info-rule border-y border-info-rule">{sorted.slice(offset,offset+25).map(row=><li key={row.id} className="flex items-start gap-2 py-3">
        {eligible(row)&&<input aria-label={row.title+' 점검 대상으로 선택'} type="checkbox" className="mt-1.5" disabled={freeze||error} checked={selected[row.id]===token(row)} onChange={e=>setSelected(old=>({...old,[row.id]:e.target.checked?token(row):''}))}/>}
        <button className="min-w-0 break-words text-left" disabled={locked} aria-current={current===row.id?'true':undefined} onClick={()=>open(row.id,row.sourceName)}>
          <strong className="block">{row.title}</strong><span className="block text-sm">{summary(row)}</span><span className="text-sm text-info-muted">{workerSources[row.sourceName]??row.sourceName}</span>
        </button></li>)}</ul>
      {last>0&&<div className="flex flex-wrap gap-2"><button className={secondaryButton} disabled={!offset} onClick={()=>setPage(offset/25-1)}>이전 목록</button><button className={secondaryButton} disabled={offset/25>=last} onClick={()=>setPage(offset/25+1)}>다음 목록</button></div>}
    </>}
  </div>;
}
