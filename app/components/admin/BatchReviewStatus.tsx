'use client';
import {useEffect,useState} from 'react';
import type {WorkerRun} from '@/app/lib/pc-worker/contracts';
import {failureLines} from '@/app/lib/pc-worker/failure-detail';
import labels from '@/app/lib/pc-worker/failure-labels.json';
import {secondaryButton} from './ReviewEditors';

type Row={job:string;item:string;title:string;status:string;candidate:string|null;quality:'complete'|'incomplete'|'unknown'};
export function BatchReviewStatus({run,onOpen}:{run:WorkerRun;onOpen?:(id:string)=>void}){
  const [rows,setRows]=useState<Row[]|null>(null),[refresh,bump]=useState(0);
  const [status,setStatus]=useState('저장 기록 조회 중');
  const {processed_items:processed=0,unprocessed:remaining=0,completed=0,failed=0}=run.counts;
  useEffect(()=>{
    const controller=new AbortController();
    const anchor=run.failures?.[0];
    async function load(){
      try{
        const response=await fetch('/api/admin/review-assistance',{method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json'},signal:controller.signal,
          body:JSON.stringify({kind:'batch_status',jobs:run.jobIds??null,anchor:anchor?.sourceItemId??null,sequence:anchor?.sequence??0,processed,remaining})});
        if(!response.ok)throw Error();
        const data:Row[]|null=await response.json();
        if(!Array.isArray(data)||run.jobIds&&data.length!==run.jobIds.length)throw Error();
        if(!run.jobIds&&(data.slice(0,processed).filter(r=>r.candidate).length!==completed||
          data.slice(0,processed).filter(r=>r.status==='failed').length!==failed||
          run.failures?.some(f=>data[f.sequence-1]?.item!==f.sourceItemId)))throw Error();
        if(!controller.signal.aborted){setRows(data);setStatus('');}
      }catch{if(!controller.signal.aborted){setRows(null);setStatus('이번 실행과 저장 기록을 대조할 수 없습니다.');}}
    }
    void load();return ()=>controller.abort();
  },[run,refresh,processed,remaining,completed,failed]);
  const candidates=(rows??[]).slice(0,processed).filter(r=>r.candidate);
  const reviewed=candidates.filter(r=>r.quality==='complete').length;
  const unknown=candidates.filter(r=>r.quality==='unknown').length;
  const translations=(run.failures??[]).filter(f=>f.terminationConfirmed&&['translation','japanese_validation'].includes(f.detail.stage));
  const stopped=(run.state==='stopped'||run.state==='unknown')&&processed>0?rows?.[processed-1]:undefined;
  const failedStage=run.failures?.find(row=>row.sequence===processed)?.stopStage;
  const stage=run.code.startsWith('quality_')?'후보 저장 후 품질 검수':failedStage?labels.stage[failedStage]:'당시 중단 단계 미기록';
  return <section aria-label="후보 및 검수 결과" className="space-y-3">
    {status&&<p role="status">{status}</p>}
    {rows&&<>
      <h4 className="font-semibold">후보 생성 {completed}건 (품질 검수 완료 {reviewed}건 · 미완료 {candidates.length-reviewed-unknown}건{unknown>0&&` · 현재 버전 점검 기록 없음 ${unknown}건`}) · 번역 실패 {translations.length}건 · 미처리 {remaining}건</h4>
      {!run.jobIds&&<p>이전 실행은 실패 순번과 같은 시간대의 저장 기록을 대조했습니다. 대기 상태는 현재 조회값입니다.</p>}
      {stopped&&<p role="status">마지막 처리 글 · {stopped.title} · {stage}</p>}
      {candidates.filter(r=>r.quality!=='complete').map(r=><p key={r.job}>{r.title} · {r.quality==='unknown'?'현재 버전 점검 기록 없음':'품질 검수 미완료'}{!run.jobIds&&r.quality==='incomplete'&&' · 당시 세부 사유 미기록'}{' '}
        <button type="button" className={secondaryButton} disabled={!onOpen} onClick={()=>onOpen?.(r.candidate!)}>저장된 후보 열기</button></p>)}
      {translations.map(f=><details key={f.sequence}><summary>{rows.find(r=>r.item===f.sourceItemId)?.title??f.title} · 번역 실패 근거</summary>
        {failureLines(f.detail).map((line,i)=><p key={i}>{line}</p>)}</details>)}
      {remaining>rows.slice(processed).length&&<p>미처리 {remaining}건의 글을 현재 대기 기록에서 특정할 수 없습니다. AI 작업 대기 목록에서 확인하세요.</p>}
      {rows.slice(processed).map(r=><p key={r.job}>{r.title} · {run.jobIds?'이번 실행 미처리':'현재 대기 목록 대조'} · {({queued:'AI 대기',claimed:'작업 중',completed:'처리 완료',failed:'실패',cancelled:'취소'} as Record<string,string>)[r.status]??'상태 확인 필요'}</p>)}
    </>}
    <button type="button" className={secondaryButton} onClick={()=>bump(n=>n+1)}>최신 저장 기록 확인</button>
  </section>;
}
