"use client";
import { createContext,useContext,useEffect,useRef,useState } from 'react';
import type { ReactNode } from 'react';
import {BatchReviewStatus} from './BatchReviewStatus';
import {TranslationRetryPanel, retryHistoryKey} from './TranslationRetryPanel';
import {RunFailures} from './RunFailures';
import {AdviceBatch} from './ReviewAssistance';
import SuitabilityPanel from './SuitabilityPanel';
import type {SuitabilityRow} from '@/app/lib/review/suitability';
import {AiRunProgress} from './AiRunProgress';
import { PcWorkerClient } from '@/app/lib/pc-worker/client';
import type { PcWorkerView } from '@/app/lib/pc-worker/client';
import { workerSources,workerCatalog } from '@/app/lib/pc-worker/contracts';
import type { WorkerCommand,WorkerRun } from '@/app/lib/pc-worker/contracts';
import { fieldClass,primaryButton,secondaryButton } from './ReviewEditors';
const stateText={running:'처리 중',completed:'완료',partial:'일부 실패',failed:'실패',stopped:'처리 중단',unknown:'결과 확인 필요',auth_required:'Pro 인증 확인 필요'};
const countText:Record<string,string>={scanned:'조회',target:'선별',existing_skipped:'기존 중복',new_saved:'신규 저장',
  review_waiting:'사람 검토 대기',ai_waiting:'AI 대기',held:'응답 보류',failed:'실패',invalid_id_count:'잘못된 식별값',status_excluded:'상태 제외',
  audience_excluded:'대상 제외',request_count:'HTTP 요청',requests:'HTTP 요청',selected:'선택',completed:'후보 생성',
  unavailable_skipped:'현재 처리 불가·건너뜀',state_skipped:'상태 건너뜀',state_unknown:'결과 불명',unprocessed:'미처리',
  other_source:'다른 수집원',eligible:'실행 가능',inserted:'신규',updated:'갱신',unchanged:'변경 없음',excluded:'제외',created:'신규',skipped:'건너뜀',total:'전체',duplicates:'중복',review:'사람 검토',ai:'AI 대기',
  discovered:'목록 발견',new:'신규 발견',known:'기존 확인',closed_skipped:'마감 제외',processed:'상세 처리',pending_remaining:'상세 미처리',carried_selected:'이전 미처리 선택',list_pages:'목록 페이지',selected_sources:'선택 수집원',completed_sources:'완료 수집원',unprocessed_sources:'미처리 수집원',processed_items:'진행',chunks_total:'전체 묶음',chunks_done:'완료 묶음',snapshot_read_pages:'목록 확인'};
const errorText:Record<string,string>={signed_out:'관리자 로그인 상태를 다시 확인해 주세요.',forbidden:'운영자 권한을 확인해 주세요.',
  wrong_origin:'허용된 관리자 페이지에서 연결해 주세요.',worker_busy:'PC에서 다른 작업을 처리하고 있습니다.',
  connection_expired:'PC 연결이 만료됐습니다. 다시 연결해 주세요.',invalid_capability:'실행기와 관리자 서버의 프로젝트·연결 설정을 확인해 주세요.',
  result_unknown:'실행 결과를 확인하지 못했습니다. 다시 실행하지 않고 최신 상태만 조회합니다.',
  worker_unavailable:'PC 연결을 확인하지 못했습니다. 실행기와 브라우저의 로컬 네트워크 접근 허용 상태를 확인해 주세요.'};
const initial:PcWorkerView={connection:'off',sending:false,busy:false,unknown:false,run:null,error:''};
type Control={view:PcWorkerView;runs:Partial<Record<WorkerCommand['kind'],WorkerRun>>;connect:()=>void;refresh:()=>void;run:(command:WorkerCommand,preparedId?:string)=>void};
const WorkerContext=createContext<Control|null>(null);
function useWorker(){const value=useContext(WorkerContext);if(!value)throw Error('pc_worker_context_required');return value;}
export function PcWorkerProvider({children}:{children:ReactNode}){
  const [view,setView]=useState(initial),[runs,setRuns]=useState<Control['runs']>({});
  const client=useRef<PcWorkerClient|null>(null);
  useEffect(()=>{const value=new PcWorkerClient(next=>{setView(next);if(next.run){const run=next.run;setRuns(old=>({...old,[run.command.kind]:run}));}});client.current=value;return()=>{value.dispose();client.current=null;};},[]);
  useEffect(()=>{
    if(view.connection!=='ready'||view.run?.state!=='running'||view.unknown)return;
    const timer=setInterval(()=>void client.current?.refresh(),2000);return()=>clearInterval(timer);
  },[view.connection,view.run?.state,view.unknown]);
  useEffect(()=>{
    if(view.run&&['fact_advice','ai','quality_retry','quality_batch','translation_retry'].includes(view.run.command.kind)&&view.run.state!=='running')
      window.dispatchEvent(new Event('review-assistance-finished'));
  },[view.run]);
  return <WorkerContext.Provider value={{view,runs,connect:()=>void client.current?.connect(),refresh:()=>void client.current?.refresh(),run:(command,id)=>void client.current?.run(command,id)}}>{children}</WorkerContext.Provider>;
}
function locked(view:PcWorkerView,disabled:boolean){return disabled||view.sending||view.busy||view.unknown||view.connection!=='ready';}
export function useCandidateBatchWorker(){
  const {view,runs,run,refresh}=useWorker();
  return {refresh,error:view.error,available:!locked(view,false), connected:view.connection==='ready', uncertain:view.unknown,
    batch:runs.quality_batch, start:(id:string)=>run({source:'all',kind:'quality_batch',limit:'all'},id)};
}
export function QualityRetryControl({children}:{children:(start?: (id:string)=>void)=>ReactNode}){
  const {view,run}=useWorker();
  return children(locked(view,false)?undefined:id=>run({source:'all',kind:'quality_retry',limit:'all'},id));
}
export default function PcWorkerPanel({disabled=false,showFactAdvice=false,reviewRevision,onSuitabilityMoved}:{disabled?:boolean;showFactAdvice?:boolean;reviewRevision?:number;onSuitabilityMoved?:(rows:SuitabilityRow[])=>void}){
  const {view,runs,connect,refresh,run}=useWorker();const [source,setSource]=useState('all');
  return <div className="mb-6 border-y border-info-rule py-4">
    <section aria-label="PC 연결" className="space-y-3">
      <p className="max-w-3xl text-sm leading-6 text-info-body">실행기를 켠 같은 PC의 브라우저에서 수동으로 실행합니다. 휴대폰에서는 이 PC에 직접 연결할 수 없습니다.</p>
      <div className="flex flex-wrap items-center gap-3"><p role="status" className="font-semibold text-info-body">{view.connection==='connecting'?'PC 연결 확인 중…':view.connection==='ready'?view.unknown?'PC 작업 결과 확인 필요':view.busy?'PC 작업 처리 중':'PC 연결됨':'PC 실행기를 연결해 주세요'}</p>
        <button type="button" className={secondaryButton} disabled={view.sending} onClick={connect}>{view.connection==='ready'?'PC 다시 연결':'PC 연결'}</button>
        {view.connection==='ready'&&<button type="button" className={secondaryButton} disabled={view.sending} onClick={refresh}>최신 실행 상태 확인</button>}
      </div>
      {view.error&&<p role="alert" className="leading-7 text-info-status">{errorText[view.error]??errorText.worker_unavailable}</p>}
    </section>
    <section aria-label="수집" className="mt-5 space-y-3 border-t border-info-rule pt-4">
      <h2 className="font-semibold">수집</h2>
      <div className="flex flex-wrap items-end gap-3"><label className="block min-w-0 flex-1 text-sm font-semibold">수집원<select className={fieldClass} value={source} disabled={view.sending||view.busy} onChange={e=>setSource(e.target.value)}><option value="all">전체 수집원</option>{workerCatalog.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select></label>
        <button type="button" className={primaryButton} disabled={locked(view,disabled)} onClick={()=>run({source,kind:'collect',limit:1})}>수집 실행</button></div>
      <p className="text-sm leading-6 text-info-muted">선택한 수집원을 1회 수집합니다. 전체는 아래 순서대로 실행하며, 실패·응답 불명에서는 남은 수집을 중단합니다. 수집만으로 AI를 실행하지 않습니다.</p>
      <ul className="space-y-1 text-sm leading-6 text-info-muted">{workerCatalog.filter(row=>source==='all'||row.id===source).map(row=><li key={row.id}>{row.label}: {row.collectionHint}</li>)}</ul>
      {disabled&&<p className="text-sm text-info-status">편집·저장 중인 내용을 먼저 정리해 주세요.</p>}
      {view.awaitingRun?.kind==='collect'
        ? <p role="status">{view.unknown?'수집 결과 불명 · 최신 실행 상태 확인':'수집 요청 확인 중'}</p>
        : <RunResult run={runs.collect} uncertain={view.unknown&&view.run?.command.kind==='collect'}/>}
    </section>
    <SuitabilityPanel locked={locked(view,disabled)} disabled={disabled || view.busy || view.sending || view.unknown} run={runs.suitability} reviewRevision={reviewRevision} aiRun={runs.ai} onMoved={onSuitabilityMoved}
      start={id=>run({source:"all",kind:"suitability",limit:"all"},id)}/>
    {showFactAdvice&&<AdviceBatch locked={locked(view,disabled)} start={id=>run({source:'all',kind:'fact_advice',limit:'all'},id)}
      status={runs.fact_advice?stateText[runs.fact_advice.state]+' · 제안 결과 '+(runs.fact_advice.counts.completed??0)+'건':undefined}/>}
  </div>;
}
export function PcAiRunPanel({disabled=false,onReviewCandidates,onOpenCandidate,onFacts}:{disabled?:boolean;onReviewCandidates:()=>void;onOpenCandidate?:(id:string)=>void;onFacts?:(id:string,source:string)=>void}){
  const {view,runs,run}=useWorker();const [limit,setLimit]=useState<WorkerCommand['limit']>(1);
  const [preparingRetry,setPreparingRetry]=useState(false);
  const [retry,setRetry]=useState<{id:string;total?:number}|null>(null);
  useEffect(()=>{
    const timer=setTimeout(()=>{
      const id=sessionStorage.getItem(retryHistoryKey);
      if(id)setRetry({id});
    },0);
    return ()=>clearTimeout(timer);
  },[]);
  function selectRetry(id:string,total:number){
    sessionStorage.setItem(retryHistoryKey,id);
    setRetry({id,total});
  }
  function startOrdinary(){
    sessionStorage.removeItem(retryHistoryKey);
    setRetry(null);
    run({source:'all',kind:'ai',limit});
  }
  const awaiting = view.awaitingRun?.kind === 'ai';
  const staleRunning = runs.ai?.state === 'running' &&
    (view.connection === 'off' || view.run?.requestId !== runs.ai.requestId);
  const uncertain = awaiting ? view.unknown : staleRunning || (view.unknown && !view.awaitingRun && view.run?.command.kind === 'ai');
  return <section aria-label="AI 실행" className="my-5 space-y-3 border-y border-info-rule py-4">
    <h3 className="font-semibold">AI 실행</h3>
    <div className="flex flex-wrap items-end gap-3"><label className="block text-sm font-semibold">AI 처리 건수<select className={fieldClass} value={limit} disabled={view.sending||view.busy} onChange={e=>setLimit(e.target.value==='all'?'all':Number(e.target.value))}>{[1,5,10,25].map(value=><option key={value} value={value}>{value}</option>)}<option value="all">전체</option></select></label>
      <button type="button" className={primaryButton} disabled={preparingRetry||locked(view,disabled)} onClick={startOrdinary}>AI 실행</button></div>
    <TranslationRetryPanel enabled={!locked(view,disabled)} connected={view.connection==='ready'} disabled={disabled}
      requestId={retry?.id} requestedCount={retry?.total} onRequest={selectRetry} onPreparing={setPreparingRetry}
      run={runs.translation_retry} connectingRun={view.sending && view.awaitingRun?.kind==='translation_retry'} uncertain={view.unknown}
      start={id=>run({source:'all',kind:'translation_retry',limit:'all'},id)} onCandidate={onOpenCandidate} onFacts={onFacts}>
      <AiRunProgress run={awaiting ? undefined : runs.ai} awaiting={awaiting} uncertain={uncertain}
        disabled={disabled} onReviewCandidates={onReviewCandidates}/>
    </TranslationRetryPanel>
    <p className="max-w-3xl text-sm leading-6 text-info-muted">선택한 건수까지 처리합니다. 숫자 선택은 대기 목록 첫 25건에서, 전체는 시작 시 확인한 실행 가능한 항목을 고정해 25건씩 처리합니다. 실행 중 새 항목은 추가하지 않습니다. 건별 요약·번역은 각각 최대 1회, 비공개 후보를 저장합니다. 번역 점검은 AI 결과 후보 검토에서 글을 선택하고 ‘이 후보 AI 점검’을 누르면 시작합니다.</p>
    <p className="text-sm leading-6 text-info-muted">개별 항목의 오류는 재시도 없이 실패로 저장한 뒤 다음 항목을 처리합니다. 개별 응답 불명은 보류 저장이 확인되면 다음 항목으로 넘어갑니다. 공통 장애나 처리·저장 결과를 확인할 수 없는 경우에는 전체 실행을 중단합니다.</p>
    {view.connection!=='ready'&&<p className="text-sm text-info-status">검토 관리 상단에서 PC를 먼저 연결해 주세요.</p>}
    {disabled&&<p className="text-sm text-info-status">편집·저장 중인 내용을 먼저 정리해 주세요.</p>}
    {!retry&&!awaiting&&runs.ai&&runs.ai.state!=='running'&&(runs.ai.counts.selected??0)>0&&<BatchReviewStatus key={runs.ai.requestId} run={runs.ai} onOpen={disabled?undefined:onOpenCandidate}/>}
    {!retry&&!awaiting&&<RunResult run={runs.ai} uncertain={uncertain}/>}
  </section>;
}
function resultState(result:Pick<WorkerRun,"state"|"counts">){
  return result.state==='partial' && result.counts.held && !result.counts.failed?'보류 포함 완료':stateText[result.state];
}
function Counts({counts}:{counts:Record<string,number>}){
  return <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm text-info-body">{Object.entries(counts).map(([key,value])=>countText[key]&&<li key={key}>{countText[key]} {value}{key.endsWith('_sources')||key.startsWith('chunks_')?'개':['list_pages','snapshot_read_pages'].includes(key)?'페이지':['requests','request_count'].includes(key)?'회':'건'}</li>)}</ul>;
}
export function RunResult({run,uncertain=false}:{run?:WorkerRun;uncertain?:boolean}){
  if(!run)return null;
  const {kind,source}=run.command;
  const showSavedTotal=source==='all' && run.state==='completed' &&
    run.sourceResults?.every(row=>row.state==='completed' && row.counts.new_saved!==undefined);
  const counts=kind==='collect'&&run.sourceResults?.length?Object.fromEntries(Object.entries(run.counts)
    .filter(([key])=>key.endsWith('_sources') || (key==='new_saved' && showSavedTotal))):run.counts;
  const detail = <section aria-label={`최근 ${kind==='collect'?'수집':'AI'} 실행 결과`} aria-live="polite" className="border-t border-info-rule pt-4">
    <h3 className="font-semibold">{kind==='ai'?'AI 실행 상세':run.command.source==='all'?'전체 수집원':workerSources[run.command.source]} · {uncertain?stateText.unknown:resultState(run)}</h3>
    {run.state==='auth_required'?<p className="mt-2 text-sm leading-6 text-info-status">기존 Pro 로그인 경로에서 인증을 확인해 주세요. 이 화면에서는 로그인을 자동으로 열거나 AI를 다시 호출하지 않습니다.</p>:<Counts counts={counts}/>}
    {!!run.sourceResults?.length&&<ul className="mt-3 space-y-3">{run.sourceResults.map(row=><li key={row.source}><p className="text-sm font-semibold">{workerSources[row.source]} · {resultState(row)}</p><Counts counts={row.counts}/></li>)}</ul>}
    {kind==='ai'&&<RunFailures run={run}/>}
    {run.code==='queue_snapshot_changed'&&<p className="mt-2 text-sm leading-6 text-info-status">대상 확인 중 목록이 바뀌어 AI를 시작하지 않았습니다. 최신 목록을 확인한 뒤 새 실행을 요청해 주세요.</p>}
    {run.code==='queue_snapshot_invalid'&&<p className="mt-2 text-sm leading-6 text-info-status">대기 목록의 페이지·식별값을 확인하지 못해 AI를 시작하지 않았습니다.</p>}
    {run.code==='queue_snapshot_limit'&&<p className="mt-2 text-sm leading-6 text-info-status">대기 목록 확인의 안전 범위를 넘어 AI를 시작하지 않았습니다. 일부만 처리한 것을 전체 완료로 표시하지 않습니다.</p>}
    {run.code.startsWith('quality_')&&<p className="mt-2 text-sm text-info-status">후보 저장 후 품질 검수 단계에서 중단됐습니다. {run.code==='quality_provider_stop'?'PC 실행기의 인증과 사용량 한도를 확인하세요.':run.code==='quality_storage_unknown'?'저장 응답을 확인하지 못했습니다. 후보에서 최신 검수 기록을 확인하세요.':run.code==='quality_item'?'후보에서 점검 사유를 확인한 뒤 품질 검수만 다시 실행할 수 있습니다.':'호출 결과를 확인하지 못했습니다. 후보에서 최신 검수 기록을 확인하세요.'}</p>}
    {run.code==='common_failure'&&<p className="mt-2 text-sm leading-6 text-info-status">실행이 중단됐습니다. 항목별 진단과 저장된 후보의 품질 검수 상태를 확인하세요.</p>}
    {run.code==='contract_unavailable'&&<p className="mt-2 text-sm leading-6 text-info-status">실행기의 연결 설정과 AI_PROVIDER=chatgpt_plan 설정을 확인해 주세요. 다른 API로 전환하지 않았습니다.</p>}
    {run.code==='retry_registered'&&<p className="mt-2 text-sm leading-6 text-info-status">기존 worker가 재시도 상태를 반환해 이번 실행을 중단했습니다. 같은 항목을 다시 호출하지 않습니다.</p>}
    <p className="mt-2 text-sm leading-6 text-info-muted">검토 목록은 기존 새로고침으로 확인해 주세요. 실행 기록이 없다는 표시만으로 이전 작업 완료를 판단하지 마세요.</p>
  </section>;
  if(kind!=='collect' || (run.state==='running' && !uncertain)) return detail;
  const rows=run.sourceResults ?? [];
  const expected=workerCatalog.filter(row=>source==='all'||row.id===source);
  const complete=expected.every(entry=>rows.some(row=>row.source===entry.id && row.state==='completed'));
  const issues=[run,...rows];
  const problems:string[]=[];
  if(uncertain||issues.some(row=>row.state==='unknown'||row.counts.state_unknown>0)) problems.push('수집 결과 불명');
  if(issues.some(row=>row.state==='stopped')) problems.push('수집 중단');
  if(issues.some(row=>row.counts.failed>0||row.state==='failed'||row.state==='partial')) problems.push('수집 실패 포함');
  if(issues.some(row=>row.counts.unprocessed_sources>0||row.counts.unprocessed>0||row.counts.pending_remaining>0)) problems.push('미처리 항목 있음');
  if(rows.some(row=>(row.counts.requests??row.counts.request_count)===0)) problems.push('HTTP 요청 0회인 수집원 있음');
  const saved=rows.every(row=>row.counts.new_saved!==undefined)?rows.reduce((sum,row)=>sum+row.counts.new_saved,0):undefined;
  let summary='수집 완료 여부 확인 필요 · 최신 실행 상태 확인';
  if(problems.length){
    summary=[...problems,problems.includes('수집 결과 불명')?'최신 실행 상태 확인':'수집원별 상세 확인'].join(' · ');
  }else if(complete && run.state==='completed'){
    summary='수집 완료'+(saved===undefined?' · 신규 건수 미확인':' · 신규 '+saved+'건');
  }else if(run.state==='auth_required'){
    summary='수집 인증 확인 필요 · PC 연결 확인';
  }
  return <details key={run.requestId} data-review-result className="border-t border-info-rule">
    <summary className="cursor-pointer py-3 font-semibold">{summary} · 상세 보기</summary>{detail}
  </details>;
}
