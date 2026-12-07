import type { PortalReview } from './portalReading';

type TimeQuote = { source:string; quote:string; value:string; start:string; end:string; poster?:number; offset:number; raw:string; text:string };
type Activity = { name:string; day:string; quotes:TimeQuote[]; occurrences:TimeQuote[]; corroborated:boolean };
const clock = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)\s*[~～–-]\s*([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;
const date = /(?:(\d{4})\s*[./년-]\s*)?(\d{1,2})\s*[./월-]\s*(\d{1,2})(?:일|\.)?(?:\s*\([월화수목금토일]\))?\s*[:：]?$/;
const frequency = /(?:매일|평일|주말|[월화수목금토일]요일)\s*[:：]?$/;
const genericHours=/^(?:운영\s*시간|일시|시간)$/;
const referenceName=(name:string)=>name.replace(/\s+행사$/,'');

function extract(text:string, source:string, year:string, anchors:Activity[], poster?:number) {
  const rows:{name:string;day:string;label:string;time:TimeQuote}[]=[];
  let cursor=0;
  for(const match of text.matchAll(clock)){
    const section=text.slice(cursor,match.index).split(/[|;●•]|(?<!\d)\/|\/(?!\d)/).at(-1)?.trim()??'';
    const prefix=section.split(/[\n·]/).filter(part=>part.trim()).at(-1)?.trim()??'';
    cursor=match.index+match[0].length;
    const d=date.exec(prefix), weekday=frequency.exec(prefix)?.[0].replace(/[\s:：]+$/,'');
    const day=d?[d[1]||year,d[2].padStart(2,'0'),d[3].padStart(2,'0')].join('-'):weekday??'';
    const rawName=prefix.replace(date,'').replace(frequency,'').replace(/[:：·\s]+$/,'').replace(/^[\s:：·-]+/,'').trim();
    let name=rawName;
    const start=match[1].padStart(2,'0')+':'+match[2], end=match[3].padStart(2,'0')+':'+match[4];
    if(anchors.length && day){
      const candidates=anchors.filter(a=>a.day===day);
      const heading=section.slice(0,section.length-prefix.length).trim().replace(/[·\s]+$/,'').split(/[\n·]/).at(-1)?.trim()??'';
      const subject=genericHours.test(rawName)?heading:rawName;
      const named=candidates.filter(a=>subject===a.name||subject===referenceName(a.name)||subject.endsWith(' '+referenceName(a.name)));
      if(named.length===1)name=named[0].name;
      // A general daily operating-hours line can corroborate a single named
      // daily activity with the same start. Never choose between two activities.
      else if(rawName.match(/^운영\s*시간$/)&&weekday&&candidates.length===1&&candidates[0].quotes[0].start===start&&
        (!heading||/^(?:운영|행사|개최)\s*기간\s*[:：]/.test(heading)))name=candidates[0].name;
      else if(genericHours.test(rawName))continue;
    }
    // Only use an explicitly named activity. Prose, notices and application windows
    // cannot establish that two times describe the same activity.
    if(!/^[가-힣A-Za-z][가-힣A-Za-z0-9 ]{0,29}$/.test(name)||genericHours.test(name)||/신청|접수|문의|마감|행사 시간|운영\s*시간/.test(name))continue;
    const label=[name,d?.[0]??weekday].filter(Boolean).join(' ');
    rows.push({name,day,label,time:{source,quote:prefix+' '+match[0],value:label+' '+start+'~'+end,start,end,poster,
      offset:match.index,raw:match[0],text}});
  }
  return rows;
}

// A mixed schedule has no single festival-wide clock. Compare explicitly scoped
// ranges across sources; defer incomplete or ambiguous parsing to the normal review.
export function scopedFestivalHours(review:PortalReview, description:string[], posters:string[], year?:string){
  if(year===undefined){
    const dates=review.festival?.fields.find(f=>f.field==='period')?.value.match(/\d{4}-\d{2}-\d{2}/g)??[];
    const years=new Set(dates.map(date=>date.slice(0,4)));
    year=years.size===1?dates[0]?.slice(0,4)??'':'';
  }
  const basic=review.festival?.fields.filter(f=>f.field==='hours').map(f=>f.value)??[];
  const activities=new Map<string,Activity>();
  const entries=[...basic.map(text=>({text,source:'기본 정보',poster:undefined})),
    ...description.map(text=>({text,source:'상세 본문',poster:undefined})),
    ...posters.map((text,poster)=>({text,source:'포스터 대체문구 '+(poster+1),poster}))];
  if(!basic.length)return null;
  for(const {text,source,poster} of entries){
    const anchors=source==='기본 정보'?[]:[...activities.values()].filter(a=>a.quotes[0].source==='기본 정보');
    const spans=extract(text,source,year,anchors,poster);
    const clocks=text.match(/(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/g)?.length??0;
    if((source==='기본 정보'&&!spans.length)||clocks!==spans.length*2)return null;
    for(const {name,day,time} of spans){
      const key=name.replace(/\s+/g,'')+'|'+day;
      const existing=activities.get(key)??{name,day,quotes:[],occurrences:[],corroborated:false};
      if(source!=='기본 정보'&&existing.quotes[0]?.source==='기본 정보')existing.corroborated=true;
      if(!existing.quotes.some(q=>q.start===time.start&&q.end===time.end))existing.quotes.push(time);
      existing.occurrences.push(time);
      activities.set(key,existing);
    }
  }
  for(const row of activities.values()){
    if(!row.day&&[...activities.values()].some(other=>other.name===row.name&&other.day))return null;
  }
  return [...activities.values()];
}
