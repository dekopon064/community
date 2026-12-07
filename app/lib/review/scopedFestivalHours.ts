import type { PortalReview } from './portalReading';

type TimeQuote = { source:string; quote:string; value:string; start:string; end:string; poster?:number };
type Activity = { name:string; day:string; quotes:TimeQuote[] };
const clock = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)\s*[~～–-]\s*([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;
const date = /(?:(\d{4})\s*[./년-]\s*)?(\d{1,2})\s*[./월-]\s*(\d{1,2})(?:일|\.)?(?:\s*\([월화수목금토일]\))?/;
const frequency = /매일|평일|주말|[월화수목금토일]요일/;

function extract(text:string, source:string, year:string, poster?:number) {
  const rows:{name:string;day:string;label:string;time:TimeQuote}[]=[];
  let cursor=0;
  for(const match of text.matchAll(clock)){
    const prefix=text.slice(cursor,match.index).split(/[\n|;●•]|(?<!\d)\/|\/(?!\d)/).at(-1)?.trim()??'';
    cursor=match.index+match[0].length;
    const d=date.exec(prefix), weekday=frequency.exec(prefix)?.[0];
    const day=d?[d[1]||year,d[2].padStart(2,'0'),d[3].padStart(2,'0')].join('-'):weekday??'';
    const name=prefix.replace(date,'').replace(frequency,'').replace(/[:：·\s]+$/,'').replace(/^[\s:：·-]+/,'').trim();
    // Only use an explicitly named activity. Prose, notices and application windows
    // cannot establish that two times describe the same activity.
    if(!/^[가-힣A-Za-z][가-힣A-Za-z0-9 ]{0,29}$/.test(name)||/신청|접수|문의|마감|행사 시간|운영시간|운영 시간/.test(name))continue;
    const start=match[1].padStart(2,'0')+':'+match[2], end=match[3].padStart(2,'0')+':'+match[4];
    const label=[name,d?.[0]??weekday].filter(Boolean).join(' ');
    rows.push({name,day,label,time:{source,quote:prefix+' '+match[0],value:label+' '+start+'~'+end,start,end,poster}});
  }
  return rows;
}

// A mixed schedule has no single festival-wide clock. Compare explicitly scoped
// ranges across sources; defer incomplete or ambiguous parsing to the normal review.
export function scopedFestivalHours(review:PortalReview, description:string[], posters:string[], year:string){
  const basic=review.festival?.fields.filter(f=>f.field==='hours').map(f=>f.value)??[];
  const activities=new Map<string,Activity>();
  const entries=[...basic.map(text=>({text,source:'기본 정보',poster:undefined})),
    ...description.map(text=>({text,source:'상세 본문',poster:undefined})),
    ...posters.map((text,poster)=>({text,source:'포스터 대체문구 '+(poster+1),poster}))];
  if(!basic.length)return null;
  for(const {text,source,poster} of entries){
    const spans=extract(text,source,year,poster);
    const clocks=text.match(/(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/g)?.length??0;
    if((source==='기본 정보'&&!spans.length)||clocks!==spans.length*2)return null;
    for(const {name,day,time} of spans){
      const key=name.replace(/\s+/g,'')+'|'+day;
      const existing=activities.get(key)??{name,day,quotes:[]};
      if(!existing.quotes.some(q=>q.start===time.start&&q.end===time.end))existing.quotes.push(time);
      activities.set(key,existing);
    }
  }
  for(const row of activities.values()){
    if(!row.day&&[...activities.values()].some(other=>other.name===row.name&&other.day))return null;
  }
  return [...activities.values()];
}
