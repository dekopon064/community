import {useMemo} from 'react';
import {readEditor} from '@/app/lib/review/body-editor';

const clock = /(?<!\d)\d{1,2}:\d{2}(?!\d)/g;
const quoted = /[‘“「『"']([^’”」』"'\n]{1,42})[’”」』"']/g;
function mentioned(reason: string) {
  return [...Array.from(reason.matchAll(quoted), m => m[1]), ...(reason.match(clock) ?? [])];
}

// Highlight literal spans in the stored assessment. Never infer a corresponding translation.
function Marked({text, reason}: {text: string; reason: string}) {
  const words = mentioned(reason);
  if (!words.length) return text;
  const tokens = words.map(word => word.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'));
  return text.split(new RegExp('('+tokens.join('|')+')', 'u')).map((part,i) => i%2
    ? <mark key={i} className="bg-amber-100 font-bold text-amber-950">{part}</mark> : part);
}

type Note = {section:string; before:string; reason:string; quote:string; field:string; guard?:{focus?:string;code:string}};
const displayText=(value:string)=>value.replace(/\\(?=\r?\n)/g,'');

// Older diagnostics recorded only a guard, not which words were disputed.
// Do not infer a Japanese expression from the Korean text or a rejected edit.
export function verifiedFocus(note:Note,body:string){
  const word=note.guard?.focus;
  if(!word||typeof word!=='string'||word.length>42||!word.trim()||!note.before||
     body.indexOf(note.before)<0||body.indexOf(note.before)!==body.lastIndexOf(note.before)||
     note.before.indexOf(word)<0||note.before.indexOf(word)!==note.before.lastIndexOf(word))return '';
  return word;
}

export function ManualPassage({note,lang,focus,shared}:{note:Note;lang:string;focus:string;shared:boolean}){
  const at=focus?note.before.indexOf(focus):-1;
  const missing=!focus&&note.guard?.code==='scope';
  return <div className="grid gap-3 @2xl:grid-cols-2 @2xl:gap-7">
    <div className="min-w-0">
      <p className="mb-1 text-sm font-semibold text-info-body">점검한 문장</p>
      <p lang={lang} className="whitespace-pre-wrap leading-7">{at<0?displayText(note.before):<>
        {displayText(note.before.slice(0,at))}<mark className="bg-amber-100 font-bold text-amber-950">{focus}</mark>{displayText(note.before.slice(at+focus.length))}
      </>}</p>
    </div>
    <div className="min-w-0">
      <p className="mb-1 text-sm font-semibold text-info-body">수정 방향</p>
      <p className="break-keep leading-7">{missing
        ?(shared?'위 공통 근거와 대조해 같은 조건으로 읽히도록 고쳐 주세요.':'원문과 대조해 차이가 있는 부분만 고쳐 주세요.')
        :note.reason}</p>
      {!focus&&<p className="mt-1 text-sm leading-6 text-info-muted">점검 기록에서 문제 표현을 한 곳으로 특정할 수 없습니다.</p>}
    </div>
  </div>;
}
export function IssueIntro({notes, shared, label, verify, source}: {
  notes: Note[]; shared:boolean; label?: string; verify: boolean; source?: string | null;
}) {
  const first = notes[0];
  const focus = [...new Set(mentioned(first.reason).filter(w=>first.before?.includes(w)))];
  const subject = focus.length && focus.length<=3 ? '‘'+focus.join(' · ')+'’' : '';
  const fold = !!first.quote && (first.quote.split('\n').length>3 || first.quote.length>240);
  const quote = <blockquote className="whitespace-pre-wrap border-l-2 border-info-rule pl-3 leading-6 text-info-body">
    <Marked text={first.quote} reason={first.reason}/>
  </blockquote>;
  const caption=shared?'한·일 공통 근거':'점검 근거';
  return <header className="space-y-2 break-keep">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h5 className="text-lg font-bold">{first.section || '점검한 문구'}{subject && ' · '+subject}{verify && ' 확인'}</h5>
      {shared&&<span className="text-sm font-semibold text-info-body">{verify?'한·일 공통 확인':label?'한·일 공통 문제':'한·일 공통 제안'}</span>}
      {label && <span className="text-sm text-info-muted">발생 단계 · {label}</span>}
    </div>
    <p className="max-w-[80ch] leading-7"><Marked text={first.reason} reason={first.reason}/></p>
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      {first.quote && (fold
        ? <details className="min-w-0"><summary className="cursor-pointer py-3 text-sm font-semibold">{caption} 전체 보기</summary>{quote}</details>
        : <div className="space-y-1 py-1 text-sm"><p className="font-semibold text-info-body">{caption}</p>{quote}</div>)}
      {verify && source && <a className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4" href={source} target="_blank" rel="noopener noreferrer">공식 원문 확인 (새 창)</a>}
    </div>
  </header>;
}

// Display only. Draft changes always use the original strings and version checks.
function changes(before:string,after:string,lang:string) {
  if(!Intl.Segmenter || before.length+after.length>4000)return [before,after];
  const segmenter = new Intl.Segmenter(lang,{granularity:'word'});
  const split = (text:string) => Array.from(segmenter.segment(text), x=>x.segment);
  const a=split(before), b=split(after);
  if(a.length*b.length>40000)return [before,after];
  const lengths=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  for(let i=a.length-1;i>=0;i--) for(let j=b.length-1;j>=0;j--){
    lengths[i][j]=a[i]===b[j]?1+lengths[i+1][j+1]:Math.max(lengths[i+1][j],lengths[i][j+1]);
  }
  const left=new Set<number>(),right=new Set<number>();
  for(let i=0,j=0;i<a.length && j<b.length;){
    if(a[i]===b[j]){left.add(i++);right.add(j++);}
    else if(lengths[i+1][j]>=lengths[i][j+1])i++;
    else j++;
  }
  function highlight(parts:string[],same:Set<number>,added:boolean){
    return parts.map((part,i)=>same.has(i)||!part.trim()?part:added
      ? <ins key={i} className="bg-emerald-50 font-semibold text-emerald-950 decoration-emerald-600 underline-offset-4">{part}</ins>
      : <del key={i} className="bg-rose-50 text-rose-950 decoration-rose-500/70">{part}</del>);
  }
  return [highlight(a,left,false),highlight(b,right,true)];
}

export function ChangePreview({before,after,lang}: {before:string;after:string;lang:string}){
  const [oldText,newText]=useMemo(()=>changes(displayText(before),displayText(after),lang),[before,after,lang]);
  return <div className="grid gap-4 @2xl:grid-cols-2 @2xl:gap-7">
    <div className="min-w-0">
      <p className="mb-1 text-sm font-semibold text-info-body">현재 문장</p>
      <p lang={lang} className="whitespace-pre-wrap leading-7 [&:lang(ko)]:break-keep">{oldText}</p>
    </div>
    <div className="min-w-0">
      <p className="mb-1 text-sm font-semibold text-info-body">수정안</p>
      <p lang={lang} className="whitespace-pre-wrap leading-7 [&:lang(ko)]:break-keep">{newText}</p>
    </div>
  </div>;
}

// Render the candidate's own uniquely located table only. Never rebuild source columns.
export function CheckedPassage({body,note,lang}: {body:string;note:Note;lang:string}){
  const {before,reason}=note;
  const rows=useMemo(()=>{
    const start=body.indexOf(before);
    if(!before.includes('|')||start<0||start!==body.lastIndexOf(before)||before.includes('\n'))return;
    const {leaves}=readEditor(body,lang);
    const hit=leaves.find(l=>l.table && l.start>=start && l.end<=start+before.length);
    if(!hit?.table)return;
    const table:string[][]=[];
    for(const cell of leaves.filter(l=>l.table===hit.table)){
      if(cell.row===undefined || cell.row>8 || cell.column===undefined || cell.column>1)return;
      (table[cell.row]??=[]).push(cell.raw);
    }
    if(table[0] && table.every(row=>row.length===2))return table;
  },[body,before,lang]);
  if(!rows)return <p lang={lang} className="whitespace-pre-wrap leading-7"><Marked text={before} reason={reason}/></p>;
  return <table lang={lang} className="w-full table-fixed text-left text-sm leading-6 tabular-nums">
    <caption className="pb-1 text-left font-semibold text-info-muted" lang="ko">점검 당시 후보 표</caption>
    <thead><tr>{rows[0].map((cell,i)=><th key={i} scope="col" className={i?'py-1':'w-1/3 py-1'}>{cell}</th>)}</tr></thead>
    <tbody>{rows.slice(1).map(([name,value],i)=><tr key={i} className="border-t border-info-rule">
      <th scope="row" className="py-1 pr-2 font-medium">{name}</th>
      <td className="py-1"><Marked text={value} reason={reason}/></td>
    </tr>)}</tbody>
  </table>;
}
