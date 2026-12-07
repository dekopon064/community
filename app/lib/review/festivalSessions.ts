import {portalSource, type PortalReview} from './portalReading';
import type {FestivalSessionNotice} from './contracts';
import {scopedFestivalHours} from './scopedFestivalHours';

const dayPattern=/(?<!\d)(?:(\d{4})\s*[.년/-]\s*)?(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)(?:일|\.)?(?:\s*\([월화수목금토일]\))?/g;
const clockPattern=/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?:\s*[~～–-]\s*([01]?\d|2[0-3]):([0-5]\d))?(?!\d)/g;
type Evidence={source:string;quote:string;poster?:number};
type Occurrence=Evidence & {name:string;day:string;venue:string;start:string;end:string;offset:number;raw:string;text:string};
const normalize=(s:string)=>s.replace(/[.ㆍ·]/g,'·').replace(/\s+/g,' ').trim();
const venuePattern=/^\s*[,·]?\s*([가-힣A-Za-z0-9]+(?:\s+[A-Za-z0-9가-힣]+){0,2}?\s*(?:공연장|연습실|무대|광장|로비|체험실))(?=\s|[.,]|$)/;

// A caption can be separated from its date by descriptive prose. Only retain
// a distinct heading, never that prose or the preceding session's location.
function heading(prefix:string){
  const titled=[...prefix.matchAll(/(?:^|[\n;|●•]|[.!?]\s+)\s*([가-힣A-Za-z][가-힣A-Za-z0-9 .ㆍ·-]{0,45}?)\s*\([^()\n]+\)|(?:^|\s)([가-힣A-Za-z]+(?:[.ㆍ·][가-힣A-Za-z]+)+)\s*\([^()\n]+\)/g)].at(-1);
  if(titled&&!/[\n;|●•]\s*\S|[0-9]:[0-9]/.test(prefix.slice(titled.index+titled[0].length).trim()))return (titled[1]||titled[2]).trim();
  const line=prefix.trim().split(/[\n;|●•]|[.!?]\s+/).at(-1)?.trim().replace(/[:：]\s*$/,'')??'';
  if(!line||line.length>60||/신청|접수|문의|마감|운영\s*기간/.test(line))return '';
  if(/^[가-힣A-Za-z][\w가-힣 .·ㆍ〈〉《》-]{0,58}$/.test(line)&&!venuePattern.test(line))return line;
  return '';
}

function sessionDay(match:RegExpExecArray,period:string[]){
  const monthDay=match[2].padStart(2,'0')+'-'+match[3].padStart(2,'0');
  const years=match[1]?[match[1]]:[...new Set(period.map(value=>value.slice(0,4)))];
  const days=years.map(year=>year+'-'+monthDay).filter(day=>{
    const parsed=new Date(day+'T00:00:00Z');
    return !Number.isNaN(parsed.getTime())&&parsed.toISOString().startsWith(day)&&
      (!period.length||(day>=period[0]&&day<=period[period.length-1]));
  });
  return days.length===1?days[0]:'';
}

function readOccurrences(text:string,source:string,period:string[],poster?:number){
  const dates=[...text.matchAll(dayPattern)];
  const rows:Occurrence[]=[];
  for(const [i,d] of dates.entries()){
    const previous=dates[i-1];
    const before=text.slice(previous?previous.index+previous[0].length:0,d.index);
    const content=text.slice(d.index+d[0].length,dates[i+1]?.index??text.length);
    const day=sessionDay(d,period);
    if(!day)continue;
    // Two date headers followed by an interleaved table (or a date range)
    // cannot assign its cells to a single date.
    if(previous&&!/\d:\d\d/.test(before)&&(!heading(before)||/^\s*[~～–-]/.test(before)))continue;
    const clocks=[...content.matchAll(clockPattern)];
    const name=heading(before), venueBefore=venuePattern.exec(content)?.[1]??'';
    for(const [j,m] of clocks.entries()){
      const previousClock=clocks[j-1];
      const prefix=content.slice(previousClock?previousClock.index+previousClock[0].length:0,m.index);
      const suffix=content.slice(m.index+m[0].length);
      const numbered=/(\d+)\s*회차\s*[:：]?\s*$/.exec(prefix);
      const after=numbered?/^\s*\(([가-힣A-Za-z][^()\n]{0,24})\)/.exec(suffix):null;
      // An ordinal by itself (particularly in flattened columns) isn't a title.
      const activity=numbered?(after?after[1]+' '+numbered[1]+'회차':''):j===0&&/^[\s,:：]*$/.test(prefix)?name:'';
      if(!activity)continue;
      const start=m[1].padStart(2,'0')+':'+m[2], end=m[3]?m[3].padStart(2,'0')+':'+m[4]:'';
      const venue=numbered?venueBefore:venuePattern.exec(suffix)?.[1]??'';
      const quote=numbered?d[0]+' … '+numbered[0]+m[0]+(after?.[0]??''):
        text.slice(Math.max(0,d.index-100),d.index+d[0].length+m.index+m[0].length).trim();
      rows.push({name:activity,day,venue,start,end,source,quote,poster,offset:d.index+d[0].length+m.index,raw:m[0],text});
    }
  }
  return rows;
}

export function festivalSessionReview(review:PortalReview,body:string){
  const period=review.festival?.fields.find(f=>f.field==='period')?.value.match(/\d{4}-\d{2}-\d{2}/g)??[];
  const {posters,body:main}=portalSource(review,body);
  const sources=main.split(/\r?\n\r?\n(?=\[)/).filter(b=>b.startsWith('[상세 본문]')).map(b=>({text:b.slice(b.indexOf('\n')+1),source:'상세 본문',poster:undefined as number|undefined}));
  const description=sources.map(s=>s.text);
  for(const field of review.festival?.fields??[]){
    if(field.field==='hours')sources.push({text:field.value,source:'기본 정보',poster:undefined});
  }
  sources.push(...posters.map((text,i)=>({text,source:'포스터 대체문구 '+(i+1),poster:i})));
  const rows=sources.flatMap(s=>readOccurrences(s.text,s.source,period,s.poster));
  // Mixed basic hours may use a heading and a separate "일시" line for the
  // same dated performance. Reuse the source comparison that resolved its name.
  const mixed=scopedFestivalHours(review,description,posters);
  for(const row of mixed??[]){
    if(!row.corroborated||row.quotes.length<2||!/^\d{4}-\d{2}-\d{2}$/.test(row.day))continue;
    for(const quote of row.occurrences){
      const existing=rows.find(r=>r.source===quote.source&&r.offset===quote.offset&&r.text===quote.text);
      if(existing)existing.name=row.name;
      else rows.push({...quote,name:row.name,day:row.day,venue:''});
    }
  }
  if(!rows.length&&!sources.some(s=>[...s.text.matchAll(dayPattern)].length>1&&/\d+\s*회차\s*[:：]/.test(s.text)))return null;
  const groups=new Map<string,Occurrence[]>();
  for(const row of rows){
    const key=[normalize(row.name),row.day].join('|');
    const group=groups.get(key)??[];
    group.push(row);groups.set(key,group);
  }
  const sessions:string[]=[];
  const conflicts:FestivalSessionNotice[]=[];
  for(const group of groups.values()){
    const venues=new Set(group.map(r=>r.venue).filter(Boolean));
    for(const venue of venues.size>1?venues:['']){
      const same=venue?group.filter(r=>r.venue===venue):group;
      // Mixed basic hours can already have their own reviewed activity rows.
      // Use them to compare sources, without duplicating them as optional sessions.
      if(same.every(row=>row.source==='기본 정보'))continue;
      const {day,name}=same[0];
      const subject=[day,name,venue].filter(Boolean).join(' ');
      const startTimes=new Set(same.map(r=>r.start)), endTimes=new Set(same.map(r=>r.end).filter(Boolean));
      if(startTimes.size===1&&endTimes.size<=1){
        sessions.push(subject+' '+same[0].start+(endTimes.size?'~'+[...endTimes][0]:''));
        continue;
      }
      for(const part of ['start','end'] as const){
        const choices=new Map(same.filter(r=>r[part]).map(r=>[r[part],r]));
        const endpoint=part==='start'?'시작 시각':'종료 시각';
        if(choices.size<=1){
          if(choices.size)sessions.push(subject+' '+endpoint+' '+[...choices.keys()][0]);
          continue;
        }
        // A single timetable can list several showings under the same name.
        // Without an ordinal/other identifier these cells cannot establish a
        // contradiction between two accounts of the same showing.
        const timesBySource=new Map<string,Set<string>>();
        for(const row of same.filter(r=>r[part])){
          const times=timesBySource.get(row.source)??new Set<string>();
          times.add(row[part]);timesBySource.set(row.source,times);
        }
        if([...timesBySource.values()].some(times=>times.size>1))continue;
        const evidence=same.filter(r=>r[part]).map(r=>{
          const literal=(part==='start'?r.raw.match(/^\d+:\d+/):r.raw.match(/\d+:\d+$/))![0];
          const offset=r.offset+(part==='start'?0:r.raw.length-literal.length);
          return {source:r.source,quote:r.quote,time:r[part],literal,
            prefix:r.text.slice(Math.max(0,offset-65),offset),suffix:r.text.slice(offset+literal.length,offset+literal.length+32)};
        });
        conflicts.push({subject,endpoint,evidence});
      }
    }
  }
  return {sessions,conflicts};
}
