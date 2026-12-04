'use client';
import {useEffect,useRef,useState} from 'react';
import type {ContentFilters} from '@/app/lib/contentFilters';
import {statusText as reviewStatus,aiStatusText} from '@/app/lib/review/presentation';
import {provinceLabels} from '@/app/lib/contentFilters';
import {locationReport,locationSources} from '@/app/lib/review/location-research';
import type {LocationListing,LocationReport} from '@/app/lib/review/location-research';
import {primaryButton,secondaryButton} from './ReviewEditors';

export async function locationRequest(body:unknown,request:typeof fetch=fetch){
  const response=await request('/api/admin/location-research',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data)throw Error(data?.code==='conflict'?'다른 저장으로 항목이 변경됐습니다. 최신 값을 확인하세요.':'요청 결과를 확인하지 못했습니다.');
  return data;
}

type Latest={status:string;aiStatus:string;revision:string;version:string;filterVersion:number;location:ContentFilters['location']};
type Finding={id:string;source:string;title:string;report?:LocationReport;origin?:string;message?:string;outcome?:string};
const reasonLabel=(code:string)=>({left_queue:'사실 검토 단계 종료',version_changed:'원문 또는 검토값 변경',location_not_editable:'지역 확정 또는 편집 제한',venue_unconfirmed:'개최 장소 근거 부족 또는 충돌',no_current_filter:'현재 저장 가능한 필터 없음',conflict:'다른 저장으로 버전 변경',not_found:'대상 없음',already_processed:'이미 처리됨'}[code]??'최신 상태 확인 필요');
const statusText={no_evidence:'행사장이나 공식 집결지의 주소가 어느 원문에 나와 있나요?',ambiguous:'서로 다른 장소나 지역이 나옵니다. 이 활동의 실제 개최지는 어디인가요?',error:'공식 페이지를 읽지 못했습니다. 원문의 장소 안내를 확인하세요.',suggested:''};

export default function LocationResearchPanel({refreshKey,disabled,onBusy,onSaved,onOpenReview}:{onOpenReview:(id:string,source:string)=>void;refreshKey:string;disabled:boolean;onBusy:(busy:boolean)=>void;onSaved:()=>void}){
  const [opened,setOpened]=useState(false),[refresh,setRefresh]=useState(0);
  const [targets,setTargets]=useState<string[]>([]),[selected,setSelected]=useState<string[]>([]);
  const [findings,setFindings]=useState<Finding[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const sending=useRef(false);
  const [omitted,setOmitted]=useState<string[]>([]);
  const [unprocessed,setUnprocessed]=useState<string[]>([]);
  const [latest,setLatest]=useState<Record<string,Latest|string>>({});
  const [showSummary,setShowSummary]=useState(false);
  const controls=useRef<HTMLElement>(null);
  const [uncertain,setUncertain]=useState(new Set<string>());
  const [answer,setAnswer]=useState<{key:string;data:LocationListing|null}|null>(null);
  const listKey=refreshKey+'/'+refresh;
  const listing=answer?.key===listKey?answer.data:null;
  const listError=answer?.key===listKey&&!answer.data;
  useEffect(()=>{
    if(!opened || answer?.key===listKey)return;
    let current=true;
    locationRequest({action:'list'}).then(data=>{
      if(!Number.isSafeInteger(data.total)||!Array.isArray(data.targets)||!Array.isArray(data.questions))throw Error();
      if(current){setAnswer({key:listKey,data});setTargets(ids=>ids.filter(id=>data.targets.some((row:{id:string})=>row.id===id)));}
    }).catch(()=>{if(current)setAnswer({key:listKey,data:null});});
    return ()=>{current=false;};
  },[opened,listKey,answer?.key]);
  useEffect(()=>{onBusy(busy);return()=>onBusy(false);},[busy,onBusy]);
  useEffect(()=>{if(!busy&&!selected.length)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[busy,selected.length]);
  const available=listing?.targets??[];
  const activeTargets=available.filter(t=>targets.includes(t.id)&&!uncertain.has(t.id));
  const applicable=findings.filter(row=>row.report?.items[0].evidence&&!row.outcome&&!uncertain.has(row.id));
  const locked=disabled||busy;
  const resultsRef=useRef<HTMLHeadingElement>(null);
  function toggle(ids:string[],id:string,checked:boolean){return checked?[...ids,id]:ids.filter(x=>x!==id);}
  async function investigate(){
    if(locked||sending.current||!activeTargets.length)return;
    sending.current=true;setBusy(true);setError('');
    const rows:Finding[]=[];
    try{
      for(const target of activeTargets){
        setNotice('개최 지역 조사 중 · '+(rows.length+1)+' / '+activeTargets.length+'건');
        const data=await locationRequest({action:'investigate',target});
        const row:Finding={id:target.id,title:target.title,source:target.source};
        if(data.skipped)row.message='건너뜀 · '+reasonLabel(data.skipped);
        else{
          const report=locationReport(data.report);
          if(report.items.length!==1||report.items[0].snapshot.id!==target.id)throw Error('조사 결과의 항목을 확인하지 못했습니다.');
          row.report=report;row.origin=data.origin;
        }
        rows.push(row);
      }
    }catch{setError('조사가 중단됐습니다. 완료한 결과를 아래에서 확인하세요.');}
    finally{
      // Discard earlier proposals for every requested row, including interrupted ones.
      const ids=new Set(activeTargets.map(t=>t.id));
      setFindings(old=>[...rows,...old.filter(r=>!ids.has(r.id))]);
      setSelected([]);setOmitted([]);setUnprocessed([]);setShowSummary(false);
      setNotice('조사 완료 '+rows.filter(r=>r.report).length+'건 · 건너뜀 '+rows.filter(r=>r.message).length+'건 · 미처리 '+(ids.size-rows.length)+'건');
      if(rows.some(r=>r.message))setRefresh(n=>n+1);
      sending.current=false;setBusy(false);
      requestAnimationFrame(()=>resultsRef.current?.focus());
    }
  }

  async function apply(ids:string[],individual=false){
    if(locked||sending.current||!ids.length)return;
    const proposals=applicable.filter(row=>ids.includes(row.id));
    if(!proposals.length)return;
    sending.current=true;setBusy(true);setError('');setNotice('');
    let saved=0,done=0,skipped=0,failed=0,unknown=0;
    try{
      for(const row of proposals){
        let outcome:string;
        try{
          const data=await locationRequest({action:'apply',report:row.report,ids:[row.id]});
          const r=data.results?.[0];
          if(data.batchId!==row.report?.batchId||data.results?.length!==1||r?.id!==row.id||typeof data.stopped!=='boolean')throw Error();
          if(r.status==='saved'){outcome='반영 완료';saved++;}
          else if(r.status==='skipped'){outcome='건너뜀 · '+reasonLabel(r.code);skipped++;}
          else if(r.status==='failed'){outcome='반영 실패';failed++;}
          else throw Error();
          setFindings(old=>old.map(f=>f.id===row.id?{...f,outcome}:f));done++;
          setSelected(old=>old.filter(id=>id!==row.id));
          if(data.stopped){setError('처리가 중단됐습니다. 남은 항목을 확인하세요.');break;}
        }catch{
          unknown++;setUncertain(old=>new Set(old).add(row.id));
          setFindings(old=>old.map(f=>f.id===row.id?{...f,outcome:'반영 결과 확인 필요'}:f));
          setSelected(old=>old.filter(id=>id!==row.id));done++;
          setError('저장 응답을 확인하지 못해 중단했습니다. 해당 글의 최신 개최 지역을 확인하세요.');break;
        }
      }
    }finally{
      setNotice('최근 반영 요청 · 반영 완료 '+saved+'건 · 건너뜀 '+skipped+'건'+(failed?' · 반영 실패 '+failed+'건':'')+(unknown?' · 결과 확인 필요 '+unknown+'건':'')+' · 미처리 '+(proposals.length-done)+'건');
      setUnprocessed(proposals.slice(done).map(row=>row.id));
      setRefresh(n=>n+1);if(saved)onSaved();
      if(individual)requestAnimationFrame(()=>document.getElementById('location-outcome-'+ids[0])?.focus());
      sending.current=false;setBusy(false);
    }
  }
  const omittedRows=applicable.filter(row=>omitted.includes(row.id));
  function choose(ids:string[]){
    setOmitted(previous=>[...new Set([...previous,...selected.filter(id=>!ids.includes(id))])].filter(id=>!ids.includes(id)));
    setSelected(ids);
  }
  async function readLatest(row:Finding){
    if(sending.current||locked)return;
    sending.current=true;setBusy(true);
    try{
      const data:Latest=await locationRequest({action:'latest',id:row.id,source:row.source});
      setLatest(old=>({...old,[row.id]:data}));
    }catch{setLatest(old=>({...old,[row.id]:'최신 값을 조회하지 못했습니다. 저장 결과는 확인이 필요합니다.'}));}
    finally{sending.current=false;setBusy(false);}
  }
  function openButton(id:string,source:string){
    return <button type="button" disabled={locked} className={secondaryButton} onClick={()=>onOpenReview(id,source)}>이 글 검토 열기</button>;
  }
  const toolbar='my-3 flex flex-wrap items-center gap-x-4 gap-y-2';
  const attention=findings.filter(row=>unprocessed.includes(row.id)||(row.outcome&&row.outcome!=='반영 완료')||row.message);
  const multiple=findings.length>1 && applicable.length>0;
  const questions=findings.filter(row=>row.report && row.report.items[0].status!=='suggested' && !row.outcome);
  const questionIds=new Set(questions.map(row=>row.id));
  const otherRows=findings.filter(row=>!questionIds.has(row.id));
  const pending=attention.filter(row=>!uncertain.has(row.id)).length;
  const saved=findings.filter(row=>row.outcome==='반영 완료').length;
  const summary=[
    saved && '지역 반영 완료 '+saved+'건',
    questions.length && '원문 확인 필요 '+questions.length+'건',
    applicable.length && '반영 가능 '+applicable.length+'건',
    uncertain.size && '저장 결과 불명 '+uncertain.size+'건',
    pending && '처리 확인 '+pending+'건',
  ].filter(Boolean).join(' · ');
  const panel=useRef<HTMLDetailsElement>(null);
  function renderRow(row:Finding){
    const item=row.report?.items[0],e=item?.evidence,current=latest[row.id];
    if(row.outcome==='반영 완료'&&e) return <li key={row.id} id={'location-row-'+row.id} className="break-words py-2">
      <details data-review-result><summary id={'location-outcome-'+row.id} className="cursor-pointer break-keep py-2">
        {row.title} · {provinceLabels[e.province]} {e.district} · <span>반영 완료</span>
      </summary><p>{e.place}</p><blockquote className="whitespace-pre-line">{e.excerpt}</blockquote>
        <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-block py-2 underline">원문에서 확인 · {row.origin}</a></details></li>;
    return <li key={row.id} id={'location-row-'+row.id} tabIndex={-1} className="space-y-2 break-words py-4"><h4 className="break-words font-semibold">{row.title}</h4>
      {e?<><p><strong>{provinceLabels[e.province]} · {e.district}</strong> · {e.place}</p>
        <blockquote className="whitespace-pre-line break-words border-l-2 border-info-rule pl-3">{e.excerpt}</blockquote>
        <a className="inline-flex min-h-11 items-center underline" href={e.url} target="_blank" rel="noopener noreferrer">원문에서 확인 · {row.origin}<span className="sr-only"> (새 창)</span></a>
        {!row.outcome&&<div className={toolbar}>{multiple&&<label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" disabled={locked} checked={selected.includes(row.id)} onChange={ev=>choose(toggle(selected,row.id,ev.target.checked))}/>반영할 지역 선택<span className="sr-only"> · {row.title}</span></label>}
          <button type="button" disabled={locked} className={secondaryButton} aria-label={'이 글만 반영 · '+row.title} onClick={()=>void apply([row.id],true)}>이 글만 반영</button></div>}</>:<p>{row.message??(item&&statusText[item.status])}</p>}
      {!e&&item&&openButton(row.id,row.source)}
      {row.outcome&&<p role="status" id={'location-outcome-'+row.id} tabIndex={-1}>{row.outcome}</p>}
      {uncertain.has(row.id)&&<button type="button" disabled={locked} className={secondaryButton} onClick={()=>void readLatest(row)}>최신 저장값 확인</button>}
      {current&&<div role="status">{typeof current==='string'?current:<>
        <p>현재 개최 지역 · {current.location.value?.scope==='nationwide'?'전국':current.location.value?.venues.map(v=>[provinceLabels[v.province],v.district,v.facility].filter(Boolean).join(' ')).join(', ')||'미확인'}</p>
        <p>{reviewStatus[current.status]??current.status} · {aiStatusText[current.aiStatus]??current.aiStatus} · 필터 버전 {current.filterVersion}</p>
        <details><summary>조회한 원문·검토 버전</summary><p>{current.revision}</p><p>{current.version}</p></details>
        <p>현재 저장값을 조회했습니다. 이전 요청의 처리 결과는 확인이 필요합니다.</p></>}</div>}
      </li>;
  }
  return <><details ref={panel} data-review-result onToggle={e=>{if(e.target===e.currentTarget)setOpened(e.currentTarget.open);}} className="my-6 border-y border-info-rule py-3">
    <summary className="cursor-pointer py-3"><strong className="text-lg">개최 지역 조사</strong>{summary&&<span className="ml-2 inline-block">{summary}</span>}</summary>
    {listing?<p className="my-2 flex flex-wrap items-baseline gap-x-3"><span>사실 확인 {listing.total}건 중 <strong>조사 가능 {available.length}건</strong></span></p>:listError?<p role="alert">조사 가능 건수를 확인하지 못했습니다.</p>:<p role="status">조사 대상을 확인하는 중입니다.</p>}
    {listing&&available.length>0&&<details open={!findings.length} className="my-3">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">조사할 글 선택</summary>
      <div className={toolbar}>
        <button type="button" className="min-h-11 underline" disabled={locked} onClick={()=>setTargets(available.filter(t=>!uncertain.has(t.id)).map(t=>t.id))}>조사할 글 전체 선택</button>
        <button type="button" className="min-h-11 underline" disabled={locked||!activeTargets.length} onClick={()=>setTargets([])}>선택 해제</button>
        <button type="button" className={primaryButton} disabled={locked||!activeTargets.length} onClick={()=>void investigate()}>선택한 {activeTargets.length}건 조사</button>
      </div>
      <fieldset disabled={locked}><legend className="sr-only">조사할 글</legend><ul className="divide-y divide-info-rule">{available.map(item=><li key={item.id}><label className="flex min-h-11 items-start gap-3 py-2">
        <input className="mt-1 size-5 shrink-0" type="checkbox" disabled={uncertain.has(item.id)} checked={targets.includes(item.id)} onChange={e=>setTargets(toggle(targets,item.id,e.target.checked))}/>
        <span className="min-w-0 break-words">{item.title}<span className="block text-sm text-info-muted">{locationSources[item.source as keyof typeof locationSources]}</span></span>
      </label></li>)}</ul></fieldset>
    </details>}
    {listing&&!available.length&&<p>지금 조사할 글이 없습니다.</p>}
    {!!listing?.questions.length&&<details className="my-2"><summary className="min-h-11 cursor-pointer py-2">장소를 원문에서 확인할 글 {listing.questions.length}건</summary><ul>{listing.questions.map(q=><li className="my-2" key={q.id}><strong>{q.title}</strong><p>{q.question}</p>{openButton(q.id,q.source)}</li>)}</ul></details>}
    <button type="button" className="min-h-11 text-sm underline" disabled={locked} onClick={()=>setRefresh(n=>n+1)}>{listError?'다시 조회':'조사 대상 새로 확인'}</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {findings.length>0&&<section className="my-4 border-t border-info-rule pt-3" aria-label="조사 결과">
      <h3 className="font-semibold" tabIndex={-1} ref={resultsRef}>조사 결과</h3>
      {multiple&&<a href="#location-selection" className="sr-only focus:not-sr-only focus:underline">반영할 제안 선택 요약으로 이동</a>}
      <div className={multiple?'md:grid md:grid-cols-[minmax(0,1fr)_17rem] md:gap-6':''}>
      <div className="min-w-0"><ul className="min-w-0 divide-y divide-info-rule" onFocusCapture={event=>{
        const el=event.target,bar=controls.current;
        if(!bar||!el.matches(':focus-visible')||!window.matchMedia('(max-width: 767px)').matches)return;
        const bottom=el.getBoundingClientRect().bottom,top=bar.getBoundingClientRect().top;
        if(bottom>top&&top<innerHeight)window.scrollBy(0,bottom-top+12);
      }}>{otherRows.map(renderRow)}</ul>
      {questions.length>0&&<details key="source-questions" data-review-result className="border-t border-info-rule">
        <summary className="cursor-pointer py-3 font-semibold">원문 확인 필요 {questions.length}건 보기</summary>
        <ul className="divide-y divide-info-rule">{questions.map(renderRow)}</ul></details>}
      </div>{multiple&&<aside id="location-selection" tabIndex={-1} ref={controls} aria-label="반영할 제안 선택 요약" className="sticky bottom-0 z-10 max-h-[48dvh] overflow-y-auto border-t border-info-rule bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))] md:top-4 md:bottom-auto md:max-h-[85dvh] md:self-start md:border md:p-4">
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-5 shrink-0" disabled={locked||!applicable.length} checked={applicable.length>0&&selected.length===applicable.length}
            ref={input=>{if(input)input.indeterminate=selected.length>0&&selected.length<applicable.length;}}
            onChange={event=>choose(event.target.checked?applicable.map(row=>row.id):[])}/>반영 가능한 제안 전체 선택
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2"><strong aria-live="polite">선택 {selected.length} / {applicable.length}건</strong>
          <button className={primaryButton} disabled={locked||!selected.length} onClick={()=>void apply(selected)}>선택한 {selected.length}건 반영</button></div>
        {!!omittedRows.length&&<>
          <button className="min-h-11 underline md:hidden" aria-expanded={showSummary} aria-controls="location-omitted" onClick={()=>setShowSummary(!showSummary)}>선택 해제 {omittedRows.length}건 · 제목 {showSummary?'접기':'보기'}</button>
          <div id="location-omitted" className={showSummary?'block':'hidden md:block'}><p className="hidden pt-2 font-semibold md:block">선택 해제 {omittedRows.length}건</p>
            <ul>{omittedRows.map(row=><li key={row.id} className="break-words">{row.title}</li>)}</ul></div></>}
        {!!attention.length&&<details><summary className="min-h-11 cursor-pointer py-2">처리 확인 {attention.length}건</summary>
          <ul>{attention.map(row=><li key={row.id}><a className="inline-block py-2 underline" href={'#location-row-'+row.id}>{row.title} · {row.outcome??row.message??'미처리'}</a></li>)}</ul></details>}
      </aside>}</div>
    </section>}
  </details>
    {!opened&&findings.filter(row=>uncertain.has(row.id)).map(row=><button type="button" key={row.id} disabled={locked} className={secondaryButton} onClick={()=>{
      if(panel.current)panel.current.open=true;
      void readLatest(row);
      requestAnimationFrame(()=>document.getElementById('location-row-'+row.id)?.focus());
    }}>{row.title} · 최신 저장값 확인</button>)}
  </>;
}
