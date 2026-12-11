'use client';
import {failureDetail,failureLines} from '@/app/lib/pc-worker/failure-detail';
import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import type {CandidateContent} from '@/app/lib/review/contracts';
import type {Offer} from '@/app/lib/review/assistance-facts';
import {eventTopics,programTopics} from '@/app/lib/contentFilters';
import {categories} from '@/app/lib/review/presentation';
import {workerSources} from '@/app/lib/pc-worker/contracts';
import {editAt} from './SeoulCandidateFindings';
import {readEditor} from '@/app/lib/review/body-editor';
import {primaryButton,secondaryButton} from './ReviewEditors';
import {restoreSelection} from '@/app/lib/review/body-editor-dom';
import {ChangePreview,CheckedPassage,IssueIntro,ManualPassage,verifiedFocus} from './QualityComparison';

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
type Result<T>={lastRun?:string;pending?:boolean;startAllowed?:boolean;legacyRecovery?:boolean;qualityFailure?:string|null;retryAllowed?:boolean;started:boolean;result:T[]|null;category?:string;version?:string};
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
const checks:Record<string,string>={
  covered:'이미 전달된 활동이므로 원래 문구를 유지해도 됩니다.',
  quote:'보존된 원문이나 확정값에서 인용 근거를 확인하지 못했습니다.',
  location_missing:'현재 본문에서 해당 문장을 찾지 못했습니다.',
  location_multiple:'같은 문장이 여러 위치에 있습니다. 해당 구역을 확인하세요.',
  source_missing:'이동할 기존 행을 확인하지 못했습니다.',
  destination_missing:'옮길 위치가 확인되지 않아 기존 행을 유지했습니다.',
  invalid_target:'목적지에 원문 근거가 없거나 위치 지정과 문장 교체가 섞였습니다.',
  section:'이동할 구역의 역할을 확인할 수 없습니다.',
  ambiguous:'연결할 두 위치를 한 쌍으로 특정할 수 없습니다.',
  payment_context:'입금 기한과 명의가 같은 신청 절차에 적용되는지 원문에서 확인하세요.',
  capacity_both:'개인·단체 정원이 모두 변경됩니다.',
  capacity_person:'개인 정원이 변경됩니다.',
  capacity_group:'단체 정원이 변경됩니다.',
  capacity_mapping:'개인·단체별 정원과 적용 단위를 수정안에서 구분할 수 없습니다.',
  grade_missing:'기존 학년 범위를 수정안에서 확인할 수 없습니다.',
  grade_range:'기존 학년 범위와 수정안의 범위가 다릅니다.',
  payment:'신청 기한·입금 대상·명의 조건이 모두 유지되는지 확인하세요.',
  photo:'촬영 제외 조건과 사전 요청의 관계를 확인할 수 없습니다.',
  material:'기존 재료 안내와 반출 제한의 적용 범위가 대응하는지 확인하세요.',
  window:'두 위치가 겹치거나 한 번에 안전하게 변경할 수 있는 범위를 벗어났습니다.',
  manual:'AI가 직접 확인을 요청했습니다.',
  empty:'적용할 문구가 반환되지 않았습니다.',
  unchanged:'제안 문구가 기존 문구와 같습니다.',
  instruction:'완성된 문장 대신 편집 지시가 반환됐습니다.',
  link:'기존 링크가 변경되거나 사라질 수 있습니다.',
  numbers:'수치 또는 대상별 정원·단위가 유지되는지 확인하세요.',
  cancellation:'취소 가능성이 확정적인 취소로 바뀌거나 조건이 사라질 수 있습니다.',
  obligation:'보호자·필수·권장 등 적용 조건이 유지되는지 확인하세요.',
  scope:'기존 조건과 적용 범위가 그대로 유지되는지 자동으로 확인하지 못했습니다.',
  priority:'수정안에서 기존 우선순위 표현을 확인하지 못했습니다. 누구에게 우선권이 있는지 유지하세요.',
  remaining:'수정안에서 잔여 인원이나 참여 범위를 제한하는 표현을 확인하지 못했습니다.',
  same_day:'수정안에서 당일 조건을 확인하지 못했습니다.',
  walk_in:'수정안에서 현장 조건을 확인하지 못했습니다.',
  prebook:'수정안에서 사전 신청·예약 조건을 확인하지 못했습니다.',
  booking_unit:'원문을 근거로 신청 단위만 안전하게 바꿀 수 있는지 확인하지 못했습니다.',
  evidence:'원문에서 사실 관계를 먼저 확인해야 합니다.',
};
const operationNames:Record<string,string>={manual:'직접 확인',move_from:'이동할 행',move_to:'이동할 위치',move_target:'목적지 지정',replace:'교체',insert_after:'추가',qualify:'조건 보완',delete_duplicate:'중복 정리'};
type Finding={guard?:{code:string;focus?:string;previous?:number;proposed?:number;operation:string;assessment:keyof typeof priorities};operation?:string;kind:'fact'|'evidence'|'style';issueKey?:string;comparison?:string;field:keyof CandidateContent;section:string;before:string;after:string;quote:string;reason:string};
function validSuggestion(f:Finding,value:string){
  if(f.guard||typeof value!=='string'||typeof f.after!=='string'||f.kind==='evidence'||!f.before?.trim()||value.indexOf(f.before)<0||value.indexOf(f.before)!==value.lastIndexOf(f.before))return false;
  if(f.operation==='relocate'&&(!f.after.trim()||!editsFor(value,f).length))return false;
  if(f.operation==='delete_duplicate'){
    const lines=value.split(/\r?\n/),i=lines.indexOf(f.before);
    const key=(line:string)=>line.replaceAll('**','').trim();
    return f.kind==='style'&&f.field.startsWith('content')&&!f.after&&i>=0&&/^- [^:：\n]{1,32}[:：].+$/u.test(f.before)
      &&[lines[i-1],lines[i+1]].some(line=>line&&key(line)===key(f.before));
  }
  return (!f.operation||['replace','qualify','insert_after','relocate'].includes(f.operation))
    &&!!f.after.trim()&&f.after.trim()!==f.before.trim()
    &&!(/^(?:수정안|수정 방향|수정 지시|修正案)[:：]|(?:수정|추가|삭제|변경|교체)해\s*주세요[.!]?$|(?:修正|変更)してください。?$/.test(f.after.trim()));
}

type DraftEdit={at:number;before:string;after:string};
function editsFor(value:string,f:Finding):DraftEdit[]{
  const at=value.indexOf(f.before);
  if(f.operation!=='relocate')return [{at,before:f.before,after:f.after}];
  // The worker preserves every interior line. Keep it outside the edit and preview.
  const old=f.before.split('\n'),next=f.after.split('\n');
  const middle=old.slice(1,-1);
  if(old.length<2||next.length!==old.length-1)return [];
  const first=old[0],last=old[old.length-1],end=at+f.before.length-last.length;
  const fromTop=middle.every((s,i)=>next[i]===s);
  const fromBottom=middle.every((s,i)=>next[i+1]===s);
  if(fromTop===fromBottom){
    // Adjacent lines have no intervening text. Only a labelled condition
    // with a single direction is a reliable boundary.
    const label=/^[-*•]\s*\**(?:참가 조건|参加条件)\**[:：]/u;
    if(middle.length||label.test(first)===label.test(last))return [];
    return label.test(first)?[{at,before:first+'\n',after:''},{at:end,before:last,after:next[0]}]
      :[{at:end-1,before:'\n'+last,after:''},{at,before:first,after:next[0]}];
  }
  return fromTop?[{at,before:first+'\n',after:''},{at:end,before:last,after:next[next.length-1]}]
    :[{at:end-1,before:'\n'+last,after:''},{at,before:first,after:next[0]}];
}

function composeDraft(value:string,rows:Finding[]){
  const edits:DraftEdit[]=[];
  for(const row of rows){
    if(!validSuggestion(row,value)||row.operation==='delete_duplicate')return null;
    const parts=editsFor(value,row);
    if(!parts.length)return null;
    edits.push(...parts);
  }
  let limit=value.length;
  for(const edit of edits.sort((a,b)=>b.at-a.at)){
    if(edit.at+edit.before.length>limit)return null;
    value=value.slice(0,edit.at)+edit.after+value.slice(edit.at+edit.before.length);
    limit=edit.at;
  }
  return value;
}

function MovePreview({parts}:{parts:DraftEdit[]}){
  const [remove,target]=parts;
  return <div className="border-l-2 pl-3">
    <p>함께 정리할 행 · {remove.before.trim()}</p>
    {target.before!==target.after&&<p>현재 문장 · {target.before}</p>}
    <p>{target.before===target.after?'유지할 문장':'옮긴 뒤 문장'} · {target.after}</p>
  </div>;
}

export function qualityPatch(saved:CandidateContent,current:CandidateContent,f:Finding,applied:Finding[]=[]){
  const value=current[f.field];
  const original=saved[f.field];
  if(!validSuggestion(f,original))return null;
  if(original!==value){
    // Only replay this review's verified, disjoint edits. Never rebase onto manual typing.
    const prior=applied.filter(row=>row.field===f.field);
    if(!f.field.startsWith('content')||!prior.length||composeDraft(original,prior)!==value)return null;
    const summary=f.field==='contentKo'?current.summaryKo:current.summaryJa;
    if(summary&&editsFor(original,f).some(e=>summary.includes(e.before.trim())))return null;
    const combined=composeDraft(original,[...prior,f]);
    return combined===null?null:{...current,[f.field]:combined};
  }
  const replace=(text:string)=>{
    if(f.operation!=='delete_duplicate')return text.replace(f.before,()=>f.after);
    const index=text.indexOf(f.before),end=index+f.before.length;
    return text.slice(0,index)+text.slice(end).replace(/^\r?\n/,'');
  };
  const next={...current,[f.field]:replace(value)};
  const suffix=f.field.endsWith('Ko')?'Ko':'Ja';
  const summary=('summary'+suffix) as keyof CandidateContent,body=('content'+suffix) as keyof CandidateContent;
  if(f.field===summary&&current[body].includes(current[summary])){
    if(current[body]!==saved[body]||current[body].split(current[summary]).length!==2)return null;
    next[body]=current[body].replace(current[summary],()=>next[summary]);
  }else if(f.field===body&&current[summary].includes(f.before)){
    if(f.operation==='delete_duplicate')return null;
    if(current[summary]!==saved[summary]||current[summary].split(f.before).length!==2)return null;
    next[summary]=replace(current[summary]);
  }
  return next;
}
type SchedulePatch={field:'contentJa';before:string;after:string;korean:string;quote:string;reason:string};
type TranslationCheck={kind:'translation';assessment?:'fact';detail:unknown;anchor?:{line:number;column?:number};possibleLines?:number[];needsSource?:boolean;quote?:string;patch?:SchedulePatch};
async function verifyCheck(id:string,version:string,lastRun?:string){
  if(!lastRun)return;
  const current=await request('?'+new URLSearchParams({kind:'quality',id,version}));
  if(current?.lastRun!==lastRun||current.pending)throw Error('stale check');
}
type EditableDraft={lastRun?:string;id:string;version:string;saved:CandidateContent;content:CandidateContent;change:(c:CandidateContent)=>void;locked:boolean};

function TranslationFinding({finding,id,version,saved,content,change,locked,lastRun}:EditableDraft&{finding:TranslationCheck}){
  const [notice,setNotice]=useState(''),[kept,keep]=useState(false),[checking,setChecking]=useState(false);
  const live=useRef<{content:CandidateContent;locked:boolean}|null>(null),pending=useRef(false);
  useLayoutEffect(()=>{live.current={content,locked};return ()=>{live.current=null;};},[content,locked]);
  let detail:ReturnType<typeof failureDetail>;
  try{detail=failureDetail(finding.detail);}catch{return <li>저장된 번역 검사 근거의 형식을 확인해 주세요.</li>;}
  const p=finding.patch,field=detail.location?.field==='title_ja'||detail.location?.field==='title'?'titleJa':'contentJa';
  const patchFor=(draft:CandidateContent)=>p&&draft.contentKo===saved.contentKo&&qualityPatch(saved,draft,{...p,kind:'fact',section:'운영 시간'});
  const canApply=Boolean(patchFor(content));
  const applied=p&&saved.contentJa!==content.contentJa&&saved.contentJa.replace(p.before,()=>p.after)===content.contentJa;
  async function apply(){
    if(locked||pending.current||!canApply||kept)return;
    pending.current=true;setChecking(true);
    try{
      const r=await fetch('/api/admin/review/candidates/'+id,{credentials:'same-origin',cache:'no-store'});
      if(!r.ok)throw Error();
      await verifyCheck(id,version,lastRun);
      const {item}=await r.json();
      if(!live.current)return;
      const next=patchFor(live.current.content);
      if(item?.id!==id||item.status!=='pending'||item.version!==version||!next||live.current.locked){
        setNotice('후보 버전 또는 편집값이 달라졌습니다. 현재 문장을 확인해 주세요.');return;
      }
      change({...live.current.content,contentJa:next.contentJa});setNotice('');
    }catch{if(live.current)setNotice('최신 후보 버전을 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.');}
    finally{pending.current=false;if(live.current)setChecking(false);}
  }
  const lines=saved[field].split('\n');
  const anchor=finding.anchor?.line??(typeof detail.location?.line==="number"?detail.location.line:undefined);
  function jump(line?:number){
    const currentLines=content[field].split('\n');
    if(field==='contentJa'&&line&&lines[line-1]&&currentLines[line-1]===lines[line-1]){
      const start=currentLines.slice(0,line-1).reduce((n,v)=>n+v.length+1,0);
      const column=finding.anchor?.column;
      const leaf=readEditor(content[field],'ja').leaves.find(l=>l.end>start&&l.start<=start+lines[line-1].length&&(!column||l.column===column-1));
      const root=document.getElementById(field),area=root?.querySelector('textarea');
      if(area){area.focus();area.setSelectionRange(leaf?.start??start,leaf?.end??start+lines[line-1].length);area.scrollIntoView({block:'center'});return;}
      const span=leaf&&root?.querySelector<HTMLElement>('[data-editor-leaf="'+leaf.id+'"]');
      if(span){span.focus();span.scrollIntoView({block:'center'});return;}
    }
    editAt(field,saved[field]===content[field]?(p?.before??detail?.jaExcerpt??null):null);
  }
  const ambiguous=detail.reason==='ambiguous';
  const evidence=failureLines(detail);
  return <li className="my-3 min-w-0 space-y-2 break-words border-l-2 pl-3">
    <h5 className="font-semibold">{p?.reason??(ambiguous?'대응 일정 확인 필요':evidence[0])}</h5>
    {p?<><blockquote>공식 원문 · 운영 시간<br/>{p.quote}</blockquote><p>한국어 후보 · {p.korean}</p>
      <p>현재 일본어 · {p.before}</p><p>수정 후 일본어 · {p.after}</p></>:
      <>{finding.quote&&<blockquote>공식 원문 · 운영 시간<br/>{finding.quote}</blockquote>}{finding.needsSource&&<p>원문에서 같은 활동의 종료 시각을 확정할 수 없습니다. 근거를 확인하고 문장을 편집하세요.</p>}{ambiguous&&<p>비교할 활동 또는 시간대를 특정하기 어렵습니다. 근거를 대조한 뒤 편집하세요.</p>}
        {evidence.slice(1).filter(l=>!l.includes('(ai_schema_error)')).map((l,i)=><p key={i}>{l}</p>)}</>}
    <div className="flex flex-wrap gap-2">{p&&<>
      <button type="button" className={secondaryButton} disabled={locked||checking||!canApply||kept} onClick={apply}>이 수정안 적용</button>
      <button type="button" className={secondaryButton} disabled={locked||checking||applied} aria-pressed={kept} onClick={()=>keep(!kept)}>{kept?'현재 문구 유지 선택됨':'현재 문구 유지'}</button></>}
      {finding.possibleLines?.length?finding.possibleLines.map(n=><button key={n} type="button" className={secondaryButton} disabled={locked} onClick={()=>jump(n)}>일본어 {n}행 편집</button>):
      <button type="button" className={secondaryButton} disabled={locked} onClick={()=>jump(anchor)}>{anchor||p||detail.jaExcerpt?'해당 문장 편집':'일본어 입력란 열기'}</button>}
    </div>
    {applied&&<p role="status">초안에 적용됨 · 비공개 저장 전</p>}{notice&&<p role="status">{notice}</p>}
    <details><summary>검사 상세 보기</summary>{evidence.map((l,i)=><p key={i}>{l}</p>)}</details>
  </li>;
}
const comparisonLabels:Record<string,string>={
  summary_omission:'한국어 요약에서 누락',summary_change:'한국어 요약에서 변경',
  translation_change:'일본어 번역에서 변경',
};
const priorities={fact:'사실 수정 필요',evidence:'원문 근거 확인 필요',style:'선택적 표현 개선'} as const;
const issueOrder=['fact','evidence','style'] as const;
const jumpLabels={fact:'사실 수정',evidence:'원문 확인',style:'표현 개선'};

function groupFindings(result:(Finding|TranslationCheck)[],saved:CandidateContent){
  const groups=new Map<string,{kind:keyof typeof priorities;label?:string;rows:(Finding|TranslationCheck)[]}>();
  result.forEach((finding,index)=>{
    // Older receipts can contain guarded or incomplete optional operations.
    // Always decide against the saved version so unsaved typing never hides a finding.
    if(finding.kind==='style'&&!qualityPatch(saved,saved,finding))return;
    const kind=finding.kind==='translation'?(finding.patch||finding.assessment==='fact'?'fact':'evidence'):finding.kind;
    // Only a new check explicitly linking the same grounded issue may group languages.
    const key=finding.kind!=='translation'&&finding.issueKey
      ?JSON.stringify([kind,finding.comparison,finding.issueKey,finding.quote]):String(index);
    const group=groups.get(key)??{kind,label:finding.kind==='translation'?undefined:comparisonLabels[finding.comparison??''],rows:[]};
    group.rows.push(finding);
    groups.set(key,group);
  });
  return [...groups.entries()];
}

function EditorialFinding({finding:f,shared,showReason,id,version,saved,content,change,locked,lastRun,applied,record}:EditableDraft&{finding:Finding;shared:boolean;showReason:boolean;applied:Finding[];record:(f:Finding)=>void}){
  const [kept,keep]=useState(false),[notice,setNotice]=useState('');
  const live=useRef<EditableDraft|null>(null),pending=useRef(false);
  useLayoutEffect(()=>{live.current={id,version,saved,content,change,locked};return ()=>{live.current=null;};},[id,version,saved,content,change,locked]);
  async function apply(){
    if(pending.current||locked||kept)return;
    pending.current=true;
    try{
      const res=await fetch('/api/admin/review/candidates/'+id,{credentials:'same-origin',cache:'no-store'});
      if(!res.ok)throw Error();
      await verifyCheck(id,version,lastRun);
      const {item}=await res.json(),current=live.current;
      if(!current)return;
      const next=qualityPatch(saved,current.content,f,applied);
      if(current.id!==id||current.version!==version||item?.id!==id||item.status!=='pending'||item.version!==version||current.locked||!next){
        setNotice('후보 버전 또는 편집값이 달라졌습니다. 현재 문장을 확인해 주세요.');return;
      }
      record(f);current.change(next);setNotice('초안에 적용했습니다.');
    }catch{if(live.current)setNotice('최신 후보 버전을 확인할 수 없습니다.');}
    finally{pending.current=false;}
  }
  const applicable=validSuggestion(f,saved[f.field]);
  const focus=verifiedFocus(f,saved[f.field]);
  const sameEdit=(row:Finding)=>row.field===f.field&&row.before===f.before&&row.after===f.after&&row.operation===f.operation;
  const used=applied.some(sameEdit)&&composeDraft(saved[f.field],applied.filter(row=>row.field===f.field))===content[f.field];
  const conflict=applicable&&!used&&!qualityPatch(saved,content,f,applied);
  const move=applicable&&f.operation==='relocate'?editsFor(saved[f.field],f):[];
  function editFinding(){
    if(f.before&&content[f.field].split(f.before).length===2){
      // The visual editor strips list markers and emphasis from textContent.
      if(f.field==='contentKo'||f.field==='contentJa'){
        const body=content[f.field],start=body.indexOf(f.before),end=start+f.before.length;
        const model=readEditor(body,f.field==='contentKo'?'ko':'ja');
        const at=focus?start+f.before.indexOf(focus):start;
        const leaf=model.leaves.find(l=>l.start<=at&&l.end>at)??model.leaves.find(l=>l.start<end&&l.end>start);
        const target=leaf&&document.getElementById(f.field)?.querySelector<HTMLElement>('[data-editor-leaf="'+leaf.id+'"]');
        if(target){
          const text=target.innerText,index=text.indexOf(focus);
          if(focus&&index>=0&&index===text.lastIndexOf(focus))restoreSelection(target,index,index+focus.length);
          else target.focus();
          target.scrollIntoView({block:'center'});return;
        }
        const area=document.getElementById(f.field)?.querySelector('textarea');
        if(focus&&area&&area.value===body){area.focus();area.setSelectionRange(at,at+focus.length);area.scrollIntoView({block:'center'});return;}
      }
      editAt(f.field,f.before);
      return;
    }
    if(f.field==='contentKo'||f.field==='contentJa'){
      const model=readEditor(content[f.field],f.field==='contentKo'?'ko':'ja');
      const heading=f.section.replace(/^\[|\]$/g,'');
      const section=model.segments.find(segment=>segment.heading===heading);
      const leaf=section?.blocks.flatMap(block=>block.leaves)[0];
      const root=document.getElementById(f.field);
      const target=leaf&&root?.querySelector<HTMLElement>('[data-editor-leaf="'+leaf.id+'"]');
      if(target){target.focus();target.scrollIntoView({block:'center'});return;}
      if(section){editAt(f.field,'['+heading+']');return;}
    }
    editAt(f.field,null);
  }
  const lang=f.field.endsWith('Ko')?'ko':'ja';
  const verify=f.kind==='evidence';
  const manual=!applicable&&!verify&&f.guard?.code!=='covered';
  const guidance=manual&&!!f.before&&!f.before.includes('|');
  const state=used?'초안 적용 완료':kept?'현재 문구 유지':verify?'원문 확인 필요':conflict?'초안 확인 필요':
    manual?'직접 편집 필요':applicable?'수정안 적용 가능':'기존 문구 확인';
  return <div className="min-w-0 space-y-2 border-t border-info-rule pt-3">
    <div className="flex flex-wrap items-baseline gap-x-3">
      <h6 className="font-bold">{lang==='ko'?'한국어':'일본어'} · {f.section}</h6>
      <span className={'text-sm font-semibold '+(manual&&!kept||conflict?'text-info-status':used?'text-emerald-800':'text-info-body')}>{state}</span>
    </div>
    {showReason&&!guidance&&<p className="break-keep text-sm leading-6 text-info-body">{f.reason}</p>}
    {guidance?<ManualPassage note={f} lang={lang} focus={focus} shared={shared}/>:move.length?<MovePreview parts={move}/>:applicable&&f.operation!=='delete_duplicate'
      ?<ChangePreview before={f.before} after={f.after} lang={lang}/>
      :<>{f.before&&<CheckedPassage body={saved[f.field]} note={f} lang={lang}/>}
        {applicable&&<p>제안 · 바로 옆에 같은 내용이 있는 중복 행 한 줄 삭제</p>}</>}
    {manual&&!f.guard&&<p className="text-sm text-info-status">자동 적용할 수 있는 수정안이 없습니다.</p>}
    {f.guard&&checks[f.guard.code]&&(!verify||f.guard.code!=='evidence')&&<details className="text-sm text-info-body">
      <summary className="cursor-pointer py-3 font-semibold">{manual?'자동 적용할 수 없는 이유':'수정안 확인이 필요한 이유'}</summary>
      <p>{checks[f.guard.code]}{['capacity_person','capacity_group'].includes(f.guard.code)
        &&Number.isInteger(f.guard.previous)&&Number.isInteger(f.guard.proposed)
        &&<> 기존 {f.guard.previous}명 → 제안 {f.guard.proposed}명</>}</p>
      <p>AI 판단 · {priorities[f.guard.assessment]} · {operationNames[f.guard.operation]} ({f.guard.code})</p>
    </details>}
    {conflict&&f.kind!=='style'&&<p role="status">현재 초안과 수정 위치가 겹치거나 편집값이 달라졌습니다. 해당 문장을 확인하세요.</p>}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {applicable&&<button type="button" className={primaryButton+' w-full @sm:w-auto'} disabled={locked||kept||!qualityPatch(saved,content,f,applied)} onClick={apply}>수정안 초안에 적용</button>}
      {f.kind!=='style'&&<button type="button" className={manual?secondaryButton:'min-h-11 font-semibold underline underline-offset-4'} disabled={locked} onClick={editFinding}>{f.before?'해당 문장 편집':'해당 구역 편집'}</button>}
      <button type="button" className="min-h-11 text-info-body underline underline-offset-4 aria-pressed:font-bold" disabled={locked||used} aria-pressed={kept} onClick={()=>keep(!kept)}>{kept?'현재 문구 유지 선택됨':'현재 문구 유지'}</button>
    </div>
    {kept&&<p className="text-sm text-info-muted" role="status">이 화면에서만 유지됩니다. 저장된 내용은 바뀌지 않습니다.</p>}
    {notice&&(used||notice!=='초안에 적용했습니다.')&&<p role="status">{notice}</p>}
  </div>;
}

export function CandidateQuality({source,id,version,saved,content,change,locked,retry}:{source?:string|null;retry?:(run:string)=>void;id:string;version:string;saved:CandidateContent;content:CandidateContent;change:(c:CandidateContent)=>void;locked:boolean}){
  const {response,loaded,error,reload}=useAdvice<Finding|TranslationCheck>('quality',id,version);
  const groups=groupFindings(response?.result??[],saved);
  const panelId=useId();
  const sections=issueOrder.map(kind=>({kind,items:groups.filter(([,g])=>g.kind===kind)})).filter(s=>s.items.length);
  const stamp=JSON.stringify([id,version,response?.lastRun]);
  const [history,setHistory]=useState<{stamp:string;rows:Finding[]}>({stamp:'',rows:[]});
  const applied=history.stamp===stamp?history.rows:[];
  function record(f:Finding){
    const rows=applied.filter(row=>row.field!==f.field||content[f.field]!==saved[f.field]);
    setHistory({stamp,rows:[...rows,f]});
  }
  const retrying=useRef(false);
  const [retryNotice,notify]=useState('');
  const canRequest=loaded&&!error&&!response?.pending&&(response?.retryAllowed||response?.startAllowed);
  const dirty=JSON.stringify(content)!==JSON.stringify(saved);
  async function retryReview(){
    if(!retry||locked||dirty||retrying.current||!canRequest)return;
    retrying.current=true;
    try{
      const run=crypto.randomUUID();
      const receipt=await request('',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'quality_retry',id,version,run,lastRun:response?.lastRun})});
      if(receipt.run!==run)throw Error();
      retry(run);
      notify('');
    }catch{notify('후보 버전과 최신 검수 상태를 확인해 주세요.');}
    finally{retrying.current=false;reload();}
  }
  return <section tabIndex={-1} aria-label="후보 품질 검수" className="my-5 space-y-3 border-y py-4">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <h3 className="text-lg font-bold">후보 품질 검수</h3>
    {response?.result?<p role="status">{error?'최신 점검 기록 조회 실패':response.pending?'재점검 진행 중 또는 결과 확인 필요 · 기존 결과 유지':response.qualityFailure?'재점검 실패 · 기존 결과 유지':'AI 점검 완료'}</p>:<p role="status">{error?'품질 검수 기록 조회 실패':!loaded?'품질 검수 기록 조회 중':response?.startAllowed?'후보 생성 완료 · AI 점검 전':'후보 생성 완료 · 현재 버전 품질 검수 미완료'}</p>}
    </div>
    {sections.length>1&&<nav aria-label="점검 결과 바로가기" className="flex flex-wrap gap-x-4 text-sm font-semibold">
      {sections.map(({kind,items})=><button key={kind} type="button" aria-controls={panelId+kind} className="min-h-11 underline underline-offset-4" onClick={()=>{
        const target=document.getElementById(panelId+kind);
        if(target instanceof HTMLDetailsElement)target.open=true;
        target?.focus({preventScroll:true});
        target?.scrollIntoView({block:'start'});
      }}>{jumpLabels[kind]} {items.length}건</button>)}
    </nav>}
      {response?.qualityFailure&&<p>{response.qualityFailure==='unanchored_quality_review'?'검수 제안과 원문 인용이 일치하지 않습니다.':response.qualityFailure==='invalid_review'?'검수 응답 형식을 확인해 주세요.':response.qualityFailure==='provider_stop'?'PC 실행기의 인증과 사용량 한도를 확인하세요.':'검수에 필요한 원문 근거를 확인해 주세요.'}</p>}
      {loaded&&!error&&!response&&<p>현재 후보 버전의 점검에 필요한 원문·확정 사실 기록을 확인할 수 없습니다.</p>}
      {canRequest&&dirty&&<p>편집 중인 내용을 비공개 저장한 뒤 해당 버전을 점검하세요.</p>}
      {!response?.result&&response?.started&&!response.qualityFailure&&!response.legacyRecovery&&<p>검수 시작 기록이 있고 완료 결과가 없습니다. 최신 기록을 확인하세요.</p>}
      {response?.legacyRecovery&&<p>이전 검수는 결과 불명으로 기록돼 있습니다. 이전 실행 종료가 확인되어 이 후보의 품질 검수만 한 번 요청할 수 있습니다.</p>}
      {response?.result&&canRequest&&!dirty&&retry&&<p className="text-sm text-info-muted">재점검 결과가 저장될 때까지 기존 결과를 유지합니다.</p>}
      {response?.result&&!response.pending&&!error&&!canRequest&&<p>현재 후보 버전과 원문·확정 사실을 확인해 주세요. 재점검할 수 없는 상태입니다.</p>}
      {canRequest&&!retry&&<p className="text-sm text-info-muted">AI 점검을 실행하려면 상단에서 PC 연결과 작업 상태를 확인하세요.</p>}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {canRequest&&<button type="button" className={secondaryButton} disabled={locked||!retry||dirty} onClick={retryReview}>{response?.startAllowed?'이 후보 AI 점검':response?.result?'이 후보 AI 다시 점검':response?.legacyRecovery?'품질 검수 1회 다시 요청':'품질 검수만 다시 실행'}</button>}
        <button type="button" className="min-h-11 px-2 font-semibold underline underline-offset-4" onClick={reload}>검수 결과 다시 확인</button>
      </div>
      {retryNotice&&<p role="status">{retryNotice}</p>}
      {response?.result&&<>
      {!groups.length&&<p>{response.pending||response.qualityFailure?'기존 결과 · 지적 없음':'점검 완료 · 지적 없음'}</p>}
      {groups.length>0&&groups.every(([,group])=>group.kind==='evidence')&&
        <p>적용 가능한 수정안 0건 · 원문 근거를 확인해 주세요.</p>}
      {sections.map(({kind,items})=>{
        const title=priorities[kind]+' '+items.length+'건';
        const body=items.map(([key,group])=>{
          const notes=group.rows.filter((row):row is Finding=>row.kind!=='translation');
          const shared=notes.some(f=>f.field.endsWith('Ko'))&&notes.some(f=>f.field.endsWith('Ja'));
          return <article key={(response.lastRun??'')+key} className="@container min-w-0 space-y-3 border-b border-info-rule py-4 wrap-anywhere">
            {notes.length>0&&<IssueIntro notes={notes} shared={shared} label={group.label} verify={kind==='evidence'} source={source}/>}
            <div className={kind==='evidence'&&notes.length===2?'grid gap-4 @2xl:grid-cols-2':'space-y-4'}>
              {group.rows.map((f,i)=>f.kind==='translation'?<ul key={i}><li>한·일 번역 대조 결과</li><TranslationFinding finding={f} {...{id,version,saved,content,change}} locked={locked||!!response.pending} lastRun={response.lastRun}/></ul>:
                <EditorialFinding key={i} finding={f} shared={shared} showReason={i>0&&f.reason!==notes[0].reason} applied={applied} record={record} {...{id,version,saved,content,change}} locked={locked||!!response.pending} lastRun={response.lastRun}/>)}
            </div>
          </article>;
        });
        return kind==='style'?<details key={kind} id={panelId+kind} tabIndex={-1} className="scroll-mt-24"><summary className="cursor-pointer py-3 font-semibold text-info-body">{title}</summary>{body}</details>:
          <section key={kind} id={panelId+kind} tabIndex={-1} aria-label={title} className="mt-5 scroll-mt-24">
            <h4 className={kind==='fact'?'border-l-4 border-rose-700 bg-rose-50 px-3 py-2 font-bold text-rose-950':'border-l-4 border-amber-600 bg-amber-50 px-3 py-2 font-bold text-amber-950'}>{title}</h4>
            {body}
          </section>;
      })}</>}
  </section>;
}
