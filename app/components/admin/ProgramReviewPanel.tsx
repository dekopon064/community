"use client";
import {sessionDecision} from "@/app/lib/review/seoul-session-decision";
import ProgramPeriodDecision from "./ProgramPeriodDecision";
import type { PeriodMap } from "@/app/lib/review/seoul-period-review";
import FilterReviewPanel from './FilterReviewPanel';
import ClassificationPanel from './ClassificationPanel';
import { ReviewReasonList, ReviewSourceReference } from './FactReviewContext';
import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import type {ProgramFacts,ProgramField,Period,ProgramCommand} from "@/app/lib/review/program-contract";
import {programItem} from "@/app/lib/review/program-store";
import {periodReasons,programReasonText} from "@/app/lib/review/program-contract";
import {canReconfirmProgramPeriods,buildProgramSave,displayProgramValue,displayProgramDate,programDateInput,periodLabels,programChoices,programLabels,programPatch,programInputFields,programValueMissing,preserveProgramDraft,reasonPatchFields} from "@/app/lib/review/program-ui";
import {ReviewStatus,ReviewValueRow} from './ReviewStates';
import {ReviewFailure} from "@/app/lib/review/contracts";
import {failureText,statusText} from "@/app/lib/review/presentation";
import {quickReasons} from "@/app/lib/review/trash";
import type {QuickReason} from "@/app/lib/review/trash";
import {OptionalReviewText,fieldClass,primaryButton,secondaryButton} from "./ReviewEditors";
type Item=ReturnType<typeof programItem>;
class Failure extends Error { constructor(code:string){super(code);} }
async function request(id:string,command?:(ProgramCommand & {reasonCode?:QuickReason;requestId?:string}),signal?:AbortSignal):Promise<Item>{
 const payload=command?.action==="exclude"?{action:"exclude",id,revision:command.revision,version:command.version,reasonCode:command.reasonCode??"custom",note:command.note,requestId:command.requestId}:command;
 const response=await fetch(command?.action==="exclude"?"/api/admin/review-trash":`/api/admin/program-review/${id}`,{credentials:"same-origin",cache:"no-store",signal,...(command?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}:{})});
 const data=await response.json().catch(()=>null);
 if(!response.ok)throw new Failure(data?.code??"unavailable");
 if(data?.mode!=="database"||data?.item?.schema!=="program-scope-v1-local"||data.item.id!==id)throw new Failure("unavailable");
 try{return programItem(data.item,id);}catch{throw new Failure("unavailable");}
}
function focus(node:HTMLElement|null){node?.focus({preventScroll:true});node?.scrollIntoView({block:"start"});}
function PeriodRead({periods}:{periods:Record<string,Period>}){return <dl className="grid gap-3 sm:grid-cols-2">{Object.entries(periodLabels).map(([key,label])=><div key={key}><dt className="font-semibold">{label}</dt><dd className="mt-1 break-words text-info-body">{displayProgramDate(periods[key])}{periods[key]?.precision==="day"?(key.endsWith("ENDDT")?" · 종료일 당일 포함":""):" · 한국 시간"}</dd></div>)}</dl>;}
function FactFields({facts,editable,disabled,onChange,reasons,prefix="program"}:{facts:ProgramFacts;editable:string[];disabled:boolean;onChange:(next:ProgramFacts)=>void;reasons:string[];prefix?:string}){
 const set=(key:ProgramField,value:ProgramFacts[ProgramField])=>onChange({...facts,[key]:value});
 return <div className="space-y-6">{Object.entries(programLabels).filter(([key])=>editable.includes(key)).map(([key,label])=>{
 const name=key as ProgramField,value=facts[name],id=`${prefix}-${key}`;
 if(["activity_evidence","residence_evidence","period_evidence"].includes(key))return <OptionalReviewText key={key} id={id} label={label} value={Array.isArray(value)?value.join("\n"):String(value)} onChange={next=>set(name,Array.isArray(value)?next.split("\n"):next)} disabled={disabled} maxLength={4000} help="필요하면 원문 인용을 보충합니다. 입력하지 않아도 실제 사실값으로 저장·판정합니다. 한 줄에 하나씩 입력합니다."/>;
 return <div key={key}><label className="block font-semibold" htmlFor={id}>{label}</label>
 {reasons.filter(r=>reasonPatchFields[r]?.includes(key)).map(r=><p key={r} className="mt-1 text-sm leading-6 text-info-body">{programReasonText[r]??"원문 확인이 필요합니다."}</p>)}

 {key==="activity_evidence"&&<p className="mt-1 text-sm leading-6 text-info-muted">기관 소재지가 아닌 실제 개최 장소를 확인해 주세요. 근거는 한 줄에 하나씩 입력합니다.</p>}
 {key==="residence_evidence"&&<p className="mt-1 text-sm leading-6 text-info-muted">온라인 참여 대상이 전국 또는 수도권을 포함하는지 확인해 주세요.</p>}
 {programChoices[key]?<select id={id} className={fieldClass} disabled={disabled} value={String(value)} onChange={e=>set(name,e.target.value)}>{Object.entries(programChoices[key]).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>:
 key==="application_methods"?<fieldset id={id} className="mt-2" disabled={disabled}><legend className="sr-only">신청 방법 선택</legend>{Object.entries({internet:"인터넷 예약",onsite:"현장 접수",phone:"전화 접수"}).map(([v,l])=><label key={v} className="mr-4 inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={(value as string[]).includes(v)} onChange={e=>set(name,e.target.checked?[...(value as string[]),v]:(value as string[]).filter(x=>x!==v))}/>{l}</label>)}</fieldset>:
 <><textarea id={id} className={fieldClass} disabled={disabled} rows={key==="description"?6:3} maxLength={key==="description"?60000:4000} value={Array.isArray(value)?value.join("\n"):String(value)} onChange={e=>set(name,Array.isArray(value)?e.target.value.split("\n"):e.target.value)} />{Array.isArray(value)&&<p className="mt-1 text-sm text-info-muted">한 줄에 하나씩 입력해 주세요.</p>}</>}
 </div>;})}
 {editable.includes("periods")&&<fieldset id={`${prefix}-periods`} tabIndex={-1} disabled={disabled} className="space-y-6"><legend className="mb-2 font-semibold">신청 기간과 운영 기간</legend><p className="text-sm leading-6 text-info-muted">한국 시간 기준입니다. 날짜만 명시됐다면 시간을 만들지 마세요. 종료 날짜는 해당일을 포함합니다.</p>
 {Object.entries(periodLabels).map(([key,label])=>{const periods=facts.periods as Record<string,Period>,p=periods[key];const precision=p.precision??"day";
 const update=(value:string,unit:string)=>set("periods",{...periods,[key]:{raw:value||null,value:value?(unit==="day"?value:`${value.length===16?value+":00":value}+09:00`):null,status:value?"ok":"missing",precision:value?unit:null}});
 return <div key={key} className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]"><div><label className="block font-semibold" htmlFor={`${prefix}-date-${key}`}>{label}</label><label className="sr-only" htmlFor={`${prefix}-precision-${key}`}>{label} 정밀도</label><select id={`${prefix}-precision-${key}`} className={fieldClass} value={precision} onChange={e=>{const v=programDateInput(p);update(e.target.value==="day"?v.slice(0,10):v.includes("T")?v.replace("+09:00",""):"",e.target.value);}}><option value="day">날짜만 명시</option><option value="second">시간까지 명시</option></select></div>
 <input id={`${prefix}-date-${key}`} className={fieldClass} type={precision==="day"?"date":"datetime-local"} step={precision==="second"?1:undefined} value={programDateInput(p)} onChange={e=>update(e.target.value,precision)}/></div>;})}</fieldset>}
 </div>;
}
function SavedProgramFacts({item,draft,onChange,disabled,onEditing}:{item:Item;draft:ProgramFacts;onChange:(v:ProgramFacts)=>void;disabled:boolean;onEditing:(v:boolean)=>void}){
 const [editing,setEditing]=useState<string|null>(null),[working,setWorking]=useState<ProgramFacts|null>(null),[version,setVersion]=useState("");
 const region=useRef<HTMLDetailsElement>(null);
 const stale=version!==item.version;
 const rows=[...Object.entries(programLabels),["periods","신청·운영 기간"]];
 const display=(facts:ProgramFacts,key:string)=>key==="periods"?Object.entries(periodLabels).map(([k,label])=>`${label}: ${displayProgramDate((facts.periods as Record<string,Period>)[k])}`).join("\n"):programValueMissing(facts[key as ProgramField])?"저장된 값 없음":displayProgramValue(key,facts[key as ProgramField]);
 function close(key:string){setEditing(null);setWorking(null);onEditing(false);requestAnimationFrame(()=>region.current?.querySelector<HTMLButtonElement>(`[data-edit-program="${key}"]`)?.focus());}
 return <details ref={region} className="my-5" onToggle={e=>{if(editing&&!e.currentTarget.open)e.currentTarget.open=true;}}><summary className="cursor-pointer py-3 font-semibold">저장된 사실값 확인·수정</summary><p className="mb-3 text-sm leading-6 text-info-muted">수정은 초안에 적용됩니다. 실제 저장은 아래 사실 저장·재평가에서 진행합니다.</p><dl>{rows.map(([key,label])=>{
 const changed=JSON.stringify(item.facts[key as ProgramField])!==JSON.stringify(draft[key as ProgramField]);
 const needed=!["activity_evidence","residence_evidence","period_evidence"].includes(key)&&item.result.reasons.some(reason=>reasonPatchFields[reason]?.includes(key));
 const confirmed=item.status==="resolved"&&item.result.decision==="in_scope"&&item.result.reasons.length===0;
 const empty=programValueMissing(item.facts[key as ProgramField]);
 return <ReviewValueRow key={key} label={label??key} value={display(item.facts,key)} changedValue={changed?display(draft,key):undefined} status={<ReviewStatus needed={needed} confirmed={confirmed} changed={changed}/>} action={!disabled&&item.editableFields.includes(key)?<button type="button" data-edit-program={key} aria-label={`${label} ${editing===key?"수정 취소":empty?"입력하기":"수정"}`} aria-expanded={editing===key} className={secondaryButton} disabled={editing!==null&&editing!==key} onClick={()=>{if(disabled||editing!==null&&editing!==key)return;if(editing===key){close(key);return;}setEditing(key);setWorking(structuredClone(draft));setVersion(item.version);onEditing(true);requestAnimationFrame(()=>{const input=document.getElementById(`program-saved-${key}`);const optional=input?.closest<HTMLDetailsElement>('[data-optional-review-input]');if(optional)optional.open=true;focus(input);});}}>{editing===key?"수정 취소":empty?"입력하기":"수정"}</button>:<span className="text-sm text-info-muted">읽기 전용</span>}>
 {editing===key&&working&&<div role="group" data-program-row={key} aria-label={`${label} 편집`} onKeyDown={e=>{if(e.key==="Escape"&&!disabled){e.preventDefault();e.stopPropagation();close(key);}}}><FactFields prefix="program-saved" facts={working} editable={[key]} disabled={disabled||stale} onChange={setWorking} reasons={item.result.reasons}/>{stale&&<p role="alert" className="mt-3 text-info-status">저장 버전이 변경됐습니다. 입력을 보존했습니다. 취소 후 최신 값을 확인해 주세요.</p>}<div className="mt-4 flex flex-wrap gap-3"><button type="button" className={primaryButton} disabled={disabled||stale} onClick={()=>{onChange({...draft,[key]:working[key as ProgramField]});close(key);}}>초안에 적용</button><button type="button" className={secondaryButton} disabled={disabled} onClick={()=>close(key)}>취소</button></div><p className="mt-3 text-sm text-info-muted">아직 서버에 저장하지 않습니다. 취소는 이 행의 편집만 취소합니다.</p></div>}
 </ReviewValueRow>;
 })}</dl></details>;
}
export default function ProgramReviewPanel({id,onBlocked,onResult,onFactOpened}:{id:string;onFactOpened?:(id:string, heading:HTMLElement|null)=>void;onBlocked:(blocked:boolean)=>void;onResult:(item:{id:string;status:string;source:{title:string};result:{reasons:string[]}})=>void}){
 const [item,setItem]=useState<Item|null>(null),[draft,setDraft]=useState<ProgramFacts|null>(null);
 const [filterBlocked,setFilterBlocked]=useState(false);
 const [factEditing,setFactEditing]=useState(false);
 const [operationBusy,setBusy]=useState(true),[error,setError]=useState(""),[notice,setNotice]=useState(""),[note,setNote]=useState(""),[excludeNote,setExcludeNote]=useState("");
 const [resolve,setResolve]=useState<string[]>([]),[confirm,setConfirm]=useState(false);
 const heading=useRef<HTMLHeadingElement>(null),message=useRef<HTMLDivElement>(null),sending=useRef(false),pendingRequest=useRef<{key:string;id:string}|null>(null);
 const [classificationBlocked,setClassificationBlocked]=useState(false),[savedClassification,setClassificationActive]=useState(false);
 const [participant,setParticipant]=useState(false),[verifySave,setVerifySave]=useState(false);
 const participation=item?.status==="open" ? item.participationReview : null;
 const classificationActive=savedClassification||Boolean(participation);
 const activityFilters=Boolean(item?.filterInfo&&item.result.reasons.some(code=>['activity_location_unknown','delivery_mode_unknown'].includes(code)));
 const dateCodes = item?.result.reasons.filter(r=>periodReasons.includes(r)) ?? [];
 const dateReview = Boolean(dateCodes.length && item?.status==="open" && item.editableFields.includes("periods") && !item.restoredReviewPending && !item.result.reasons.includes("ai_recheck_requested"));
 // Reasons represented by an already saved filter only need the filter panel.
 const reviewReasons = item?.reasonGuidance.filter(({ code }) => {
  if (participation && code==="program_purpose_unconfirmed") return false;
  if (dateReview && !classificationActive && dateCodes.includes(code)) return false;
  if (!activityFilters || !item.filterInfo) return true;
  if (code === "delivery_mode_unknown") return item.filterInfo.missing.includes("delivery");
  if (code === "activity_location_unknown") return item.filterInfo.missing.includes("location");
  return true;
 }) ?? [];
 const inputFields=item?programInputFields(item).filter(k=>!dateReview || !["periods","period_evidence"].includes(k)).filter(k=>!activityFilters||!['delivery_mode','activity_region','activity_evidence'].includes(k)):[];
 const dirty=Boolean(item&&draft&&Object.keys(programPatch(item.facts,draft,item.editableFields)).length);
 const dateDraft = Boolean(dateReview && item && draft && JSON.stringify(draft.periods)!==JSON.stringify(item.facts.periods));
 const otherDraft = Boolean(item && draft && Object.keys(programPatch(item.facts,draft,item.editableFields)).some(k=>k!=="periods"));
 const busy=operationBusy||filterBlocked||classificationBlocked;
 const unsaved=participant||dirty||factEditing||Boolean(note||excludeNote||resolve.length);
 const processed=item?.status!=="open";
 const session = draft && item?.result.reasons.includes("ai_recheck_requested")
   && item.editableFields.includes("description") && item.editableFields.includes("conditions") ? sessionDecision(draft) : null;
 function moveToField(key:string){if(activityFilters&&['delivery_mode','activity_region','activity_evidence'].includes(key)){const field=document.getElementById(key==='delivery_mode'?'review-filter-delivery':'review-filter-location');focus(field?.querySelector<HTMLElement>('select,input,button')??field);return;}const input=document.getElementById(`program-${key}`);if(input){const optional=input.closest<HTMLDetailsElement>('[data-optional-review-input]');if(optional)optional.open=true;focus(input);return;}const button=document.querySelector<HTMLButtonElement>(`[data-edit-program="${key}"]`);if(button&&!button.disabled){button.closest('details')?.setAttribute('open','');button.click();requestAnimationFrame(()=>{const input=document.getElementById(`program-saved-${key}`);const optional=input?.closest<HTMLDetailsElement>('[data-optional-review-input]');if(optional)optional.open=true;focus(input);});}}
 useEffect(()=>{onBlocked(busy||unsaved||confirm);return()=>onBlocked(false);},[busy,unsaved,confirm,onBlocked]);
 useEffect(()=>{if(!unsaved)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn);},[unsaved]);
 function accept(next:Item){setParticipant(false);setVerifySave(false);setItem(next);setDraft(structuredClone(next.facts));setNote("");setExcludeNote("");setResolve([]);setConfirm(false);}
 useEffect(()=>{const controller=new AbortController();request(id,undefined,controller.signal).then(next=>{accept(next);setError("");}).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Failure?e.message:"unavailable");}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});return()=>controller.abort();},[id]);
 const loadedId=item?.id;
 useEffect(()=>{if(loadedId){if(onFactOpened)onFactOpened(loadedId,heading.current);else focus(heading.current);}},[loadedId,onFactOpened]);
 useEffect(()=>{if(error||notice)focus(message.current);},[error,notice]);
 async function submit(command:ProgramCommand & {reasonCode?:QuickReason;requestId?:string}){if(sending.current)return;sending.current=true;setBusy(true);setError("");setNotice("");
 try{if(command.action==="exclude"){const key=JSON.stringify(command);if(pendingRequest.current?.key!==key)pendingRequest.current={key,id:crypto.randomUUID()};command={...command,requestId:pendingRequest.current.id};}
 const next=await request(id,command);accept(next);onResult(next);setNotice(command.action==="exclude"?"제외했습니다. 제외 시각부터 72시간 이내에 휴지통에서 복구할 수 있습니다.":command.periodDecision==="hold"?"기간 판단을 보류했습니다. 사실 확인에 남아 있습니다.":next.aiStatus==="queued"?"사실을 저장했습니다. AI 작업 대기로 이동했습니다.":"사실을 저장하고 다시 평가했습니다.");}
 catch(e){if(command.participationDecision)setVerifySave(true);setError(e instanceof Failure?e.message:"unavailable");setConfirm(false);}finally{sending.current=false;setBusy(false);}}
 async function reload(preserve=false) {
   if(sending.current)return;
   setBusy(true);setError("");
   try {
     const next=await request(id);
     if(preserve&&item&&draft){
       if(next.revision!==item.revision){
         setError("원문 버전이 달라 입력을 유지했습니다. 최신 내용으로 교체하기 전에 입력을 확인해 주세요.");
         return;
       }
       if(verifySave && next.version!==item.version && next.status==="open" && next.participationReview){
         setError("저장 버전이 달라 입력을 유지했습니다. 최신 내용을 불러온 뒤 원문을 다시 확인해 주세요.");
         return;
       }
       setVerifySave(false);
       if(verifySave && !next.participationReview){setParticipant(false);onResult(next);}
       setDraft(preserveProgramDraft(item.facts,draft,next.facts,item.editableFields));
       setItem(next);
       setNotice("최신 상태를 읽기로 확인했습니다. 입력은 유지하며 저장 요청은 보내지 않았습니다.");
     }else{
       accept(next);
       if(verifySave)onResult(next);
       setNotice("");
     }
   }catch(e){setError(e instanceof Failure?e.message:"unavailable");}
   finally{setBusy(false);}
 }
 const flagReasons=item?[...new Set([...item.facts.missing as string[],...item.facts.conflicts as string[]])].filter(code=>!(dateReview && dateCodes.includes(code))).filter(code=>reasonPatchFields[code]?.some(k=>item.editableFields.includes(k))):[];
 return <section aria-label="서울 예약 사실 검토" aria-busy={busy}>
 {(error||notice)&&<div ref={message} role={error?"alert":"status"} tabIndex={-1} className="mb-6 scroll-mt-36 border-y border-info-rule py-4 leading-7"><p className={error?"text-info-status":"text-info-body"}>{error?failureText[error]??error:notice}</p>
 {error&&<div className="mt-3 flex flex-wrap gap-3">{((unsaved||verifySave)&&!dateDraft)&&<button type="button" className={secondaryButton} disabled={operationBusy||filterBlocked||classificationBlocked||factEditing} onClick={()=>void reload(true)}>{verifySave?"최신 저장 상태 확인":"입력을 유지하고 저장 상태 확인"}</button>}<button type="button" className={secondaryButton} disabled={operationBusy||filterBlocked||classificationBlocked||factEditing} onClick={()=>void reload()}>{(unsaved)?"입력을 버리고 최신 내용 불러오기":"최신 내용 다시 확인"}</button>{["signed_out","forbidden"].includes(error)&&<Link prefetch={false} href="/ko/login?next=%2Fko%2Fadmin" className={secondaryButton}>로그인 상태 확인</Link>}</div>}</div>}
 {!item?<p role="status" className="py-6 text-info-muted">{busy?"서울 예약 항목을 불러오는 중입니다.":"항목을 불러오지 못했습니다."}</p>:<>
 <header className="border-b border-info-rule pb-5"><h2 ref={heading} data-fact-heading tabIndex={-1} className="scroll-mt-36 break-keep text-2xl font-bold leading-snug">{item.source.title}</h2><p className="mt-3 text-info-status">서울 공공서비스예약 · {statusText[item.status]}</p></header>
 <ClassificationPanel
  compactReference
  sourceFactPending={Boolean(participation)}
  sourceReasonLabel={code=>programReasonText[code]??item.reasonGuidance.find(r=>r.code===code)?.text??"추가 확인이 필요한 항목입니다"}
  key={id+item.version}
  id={id}
  disabled={operationBusy||unsaved||confirm}
  onBlocked={setClassificationBlocked}
  onActive={setClassificationActive}
  onSaved={async()=>{const next=await request(id);accept(next);onResult(next);}}
  overview={
   <>{dateReview && draft && !classificationActive && <ProgramPeriodDecision facts={item.facts} source={item.source.body} reasons={dateCodes} draft={draft.periods as PeriodMap}
     held={item.history.find(h=>h.fields.some(f=>f.startsWith("period:")))?.fields.includes("period:hold")??false}
     disabled={busy||confirm||factEditing||otherDraft||Boolean(note||excludeNote||resolve.length)}
     onChange={periods=>setDraft({...draft,periods})}
     onDecide={(periodDecision,periods)=>void submit({action:"save_facts",revision:item.revision,version:item.version,note:"",periodDecision,resolve:dateCodes,patch:{periods}})}/>}
   {session && draft && <section className="my-4 space-y-2" aria-label="이번 회차 일시 판단">
     <h4 className="font-semibold">전체 운영 안내의 종료 요일을 확인해 주세요</h4>
     <p>{session.conflict.line}</p><p>이번 회차 근거 · {session.session}</p>
     <p>회차 일시는 유지하고 전체 운영 종료일의 요일만 확인값에서 뺍니다. 적용할 문구는 다음과 같습니다.</p>
     <p>{session.conflict.corrected}</p>
     <button type="button" className={secondaryButton} disabled={busy||confirm||factEditing||processed}
       onClick={()=>{
         setDraft({...draft,...session.patch});
         if (!note.trim()) setNote("이번 회차 일시 사용 · "+session.session+" · 전체 운영 종료일의 충돌 요일만 제외");
       }}>이번 회차 일시 사용 · 초안에 적용</button>
     <button type="button" className={secondaryButton} disabled={busy||confirm||factEditing||processed}
       onClick={()=>moveToField("description")}>직접 수정</button>
     <p>보류하려면 재검토 상태를 유지하세요. 적용한 확인값은 사실 저장 후 다음 작업에 사용됩니다.</p>
   </section>}
   {participation && <section className="my-5 space-y-3" aria-label="프로그램 참여 대상">
     {participation==="supported" ? <p>저장된 신청 주체와 원문에서 참가자 모집이 확인됩니다.</p>
       : <><h3 className="font-bold">이 공고에서 모집하는 사람은 체험 참가자인가요, 진행할 강사인가요?</h3>
         <p>신청 주체 · {displayProgramValue("application_actor",item.facts.application_actor)}</p>
         <p className="border-l-2 pl-3">원문 제목 · {item.source.title}</p>
         <details><summary>모집 안내 원문 보기</summary><blockquote className="whitespace-pre-wrap">{item.source.title}{"\n"}{item.source.body}</blockquote></details>
         {participation==="provider_review" ? <p>강사·운영기관 모집 근거가 있습니다. 원문에서 확인한 뒤 아래 제외 절차를 이용하거나 사람 검토에 남겨 주세요.</p>
           : <label className="block"><input type="checkbox" checked={participant} disabled={busy||verifySave||confirm} onChange={e=>setParticipant(e.target.checked)}/> 원문에서 참가자·수강생 모집을 확인했습니다</label>}</>}
     {participation!=="provider_review" && <button type="button" className={primaryButton}
       disabled={busy||verifySave||confirm||dirty||factEditing||Boolean(note||excludeNote||resolve.length)||participation==="review"&&!participant}
       onClick={()=>void submit({action:"save_facts",revision:item.revision,version:item.version,note:"",patch:{},resolve:[],participationDecision:participation==="supported"?"evidence":"participant"})}>사실 저장·재평가</button>}
     {verifySave&&<p role="status">저장 결과를 다시 확인해 주세요. 최신 상태 조회는 저장을 실행하지 않습니다.</p>}
   </section>}
   <ReviewReasonList>
     {reviewReasons.map(({code,text})=>{
      const shownInFilters=activityFilters&&["activity_location_unknown","delivery_mode_unknown"].includes(code);
      const fields=(reasonPatchFields[code]??[]).filter(k=>item.editableFields.includes(k));
      return <li key={code} className="py-4">
       <p className="font-semibold leading-7">{text}</p>
       {!shownInFilters && (!classificationActive && fields.length ? (
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-sm leading-6">
         {fields.map(k=><a key={k} href={k==="periods"?"#program-periods":"#program-"+k} onClick={e=>{e.preventDefault();moveToField(k);}} className="min-h-11 py-2 underline underline-offset-4">{k==="periods"?"신청·운영 기간":programLabels[k as ProgramField]} 입력</a>)}
        </p>
       ) : code!=="restored_review_pending"&&code!=="ai_recheck_requested"&&(
        <p className="mt-2 text-sm leading-6 text-info-muted">{classificationActive ? "저장된 분류와 원문을 대조해 주세요." : "현재 입력으로 해결할 수 없는 사유입니다. 원문과 별도 확인이 필요합니다."}</p>
       ))}
      </li>;
     })}
   </ReviewReasonList></>
  }
  reference={
   <ReviewSourceReference
    url={item.source.url}
    body={item.source.body}
    confirmedUrl={typeof item.facts.official_url==="string"?item.facts.official_url:null}
    emptyBody="저장된 본문이 없습니다. 공식 원문을 확인해 주세요."
   />
  }
 />


 {item.filterInfo&&!processed&&!classificationActive&&<FilterReviewPanel compactTop key={item.filterInfo.filterVersion} id={id} version={item.version} info={item.filterInfo} reviewFields={activityFilters?['delivery','location']:[]} disabled={operationBusy||unsaved||confirm} onBlocked={setFilterBlocked} onSaved={async()=>{const next=await request(id);accept(next);onResult(next);setNotice("필터를 저장하고 사실 판정을 갱신했습니다. 남은 확인사항은 아래 결과에서 확인해 주세요.");}}/>}
 {!classificationActive&&draft&&<SavedProgramFacts item={item} draft={draft} onChange={setDraft} disabled={busy||confirm||processed||dateDraft} onEditing={setFactEditing}/>}

 {!processed&&!classificationActive&&draft&&!dateDraft&&(item.restoredReviewPending||inputFields.length>0||dirty||Boolean(note)||resolve.length>0)&&<form onSubmit={e=>{e.preventDefault();if(busy||confirm||factEditing)return;try{void submit(buildProgramSave(item,draft,note,resolve));}catch(error){setError(error instanceof ReviewFailure?Object.values(error.fields)[0]??"invalid_input":"invalid_input");}}}>
 {inputFields.length>0&&<>
 <h3 className="mb-2 text-lg font-bold">확인한 사실 입력</h3><p className="mb-6 text-sm leading-6 text-info-muted">확인할 문제에 관련된 값만 입력합니다. 선택한 사실값으로 저장·재판정하며 원문 인용과 추가 메모는 선택 입력입니다.</p>
 <FactFields facts={draft} editable={inputFields} disabled={busy||confirm||factEditing} onChange={setDraft} reasons={item.result.reasons}/>
 {inputFields.includes("periods")&&<PeriodRead periods={item.facts.periods as Record<string,Period>}/>}
 </>}
 {flagReasons.filter(code=>!activityFilters||!['delivery_mode_unknown','activity_location_unknown'].includes(code)).length>0&&<fieldset disabled={busy||confirm} className="mt-7"><legend className="font-semibold">확인한 사실로 해소한 부족·충돌 사유</legend><p className="mt-1 text-sm leading-6 text-info-muted">사실을 보충하고 해당 충돌을 확인한 경우만 선택하세요. 저장 후 서버가 다시 판정합니다.</p>{flagReasons.filter(code=>!activityFilters||!['delivery_mode_unknown','activity_location_unknown'].includes(code)).map(code=><label key={code} className="mt-2 flex min-h-11 items-start gap-3 leading-7"><input className="mt-2 size-5 shrink-0" type="checkbox" checked={resolve.includes(code)} onChange={e=>setResolve(e.target.checked?[...resolve,code]:resolve.filter(c=>c!==code))}/><span>{programReasonText[code]}</span></label>)}</fieldset>}
 <div className="mt-7"><OptionalReviewText id="program-note" label="추가 메모" value={note} onChange={setNote} disabled={busy||confirm} help="수정 이력에 남길 설명이 있을 때만 입력합니다. 담당자·시각·변경 항목은 자동 기록됩니다."/></div>
 {unsaved&&<p className="mt-4 text-info-status">아직 저장하지 않은 입력이 있습니다. 저장하거나 수정을 취소한 뒤 다른 항목으로 이동해 주세요.</p>}
 <div className="my-6 flex flex-wrap gap-3"><button type="submit" className={primaryButton} disabled={busy||confirm||factEditing||(!dirty&&!item.restoredReviewPending&&!canReconfirmProgramPeriods(item,resolve))}>{classificationBlocked?"분류 검토 중…":busy?"저장 중…":"사실 저장·재평가"}</button>{unsaved&&<button type="button" className={secondaryButton} disabled={busy||factEditing} onClick={()=>{accept(item);setError("");}}>수정 취소</button>}</div>
 </form>}
 <p className="mb-6 text-sm leading-6 text-info-muted">사실 저장은 AI를 실행하지 않습니다.</p>
 <p className="mb-6 text-info-body">현재 접수 상태: {displayProgramValue("source_status",item.facts.source_status)}</p>
 {!processed&&<section className="mt-8 border-t border-info-rule pt-5"><h3 className="font-bold">빠른 제외</h3><p className="mt-2 text-sm leading-6 text-info-muted">사유를 자동 기록하고 휴지통으로 이동합니다. 72시간 이내에 복구할 수 있습니다.</p><div className="my-4 flex flex-wrap gap-3">{Object.entries(quickReasons).map(([code,label])=><button type="button" key={code} className={secondaryButton} disabled={busy||confirm||unsaved} onClick={()=>void submit({action:"exclude",revision:item.revision,version:item.version,note:"",reasonCode:code as QuickReason})}>{label} · 제외</button>)}</div><h3 className="font-bold">기타 사유로 제외</h3><p className="mt-2 text-info-muted">외국인 자격 불가 사실로 바꾸지 않고 제외 사유를 기록합니다.</p><label htmlFor="program-exclude" className="mt-4 block font-semibold">제외 사유</label><textarea id="program-exclude" className={fieldClass} rows={3} maxLength={4000} disabled={busy||confirm} value={excludeNote} onChange={e=>setExcludeNote(e.target.value)}/><button type="button" className={`${secondaryButton} mt-4`} disabled={busy||dirty||Boolean(note)||Boolean(resolve.length)||!excludeNote.trim()||confirm} onClick={()=>setConfirm(true)}>사유를 남기고 제외</button>
 {confirm&&<div role="group" aria-label="제외 최종 확인" className="mt-5 border-y border-info-rule py-5"><p className="whitespace-pre-wrap break-words">이 항목을 제외할까요? 기록할 사유: {excludeNote}</p><div className="mt-4 flex flex-wrap gap-3"><button type="button" className={primaryButton} disabled={busy} onClick={()=>void submit({action:"exclude",revision:item.revision,version:item.version,note:excludeNote})}>확인하고 제외</button><button type="button" className={secondaryButton} disabled={busy} onClick={()=>setConfirm(false)}>돌아가기</button></div></div>}</section>}
 </>}
 </section>;
}
