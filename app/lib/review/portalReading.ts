import type { FactsItem } from './contracts';
import { sourceLink } from './presentation';

export type PortalReview = NonNullable<FactsItem['collectionReview']>;
export const fieldNames: Record<string,string> = {
  scope:'문화·체험 범위', venue:'장소', period:'개최 기간', hours:'운영 시간',
  audience:'참여 대상', fee:'비용', booking:'신청 방법', subprograms:'세부 프로그램',
  poster_text:'포스터 안내', description:'상세 본문',
};

export function portalLinks(url:string, review:PortalReview) {
  const original = sourceLink(url);
  const homepages = [...new Set((review.officialLinks ?? []).map(sourceLink))]
    .filter((link):link is string => Boolean(link && link !== original));
  return {original,homepages};
}

// The collector stores labelled blocks in plain_text. Only lift complete,
// recognized poster blocks. Unrecognized text always remains available.
export function portalSource(review:PortalReview, body:string) {
  const posters = new Set(review.issues.filter(i=>i.field==='poster_text').flatMap(i=>i.evidence).filter(Boolean));
  const other = [];
  for (const block of body.split(/\r?\n\r?\n(?=\[(?:기본 정보|상세 본문|이미지 대체텍스트 · 이미지 대조 필요)\] )/)) {
    const alt = /^\[이미지 대체텍스트 · 이미지 대조 필요\] poster_text\r?\n([\s\S]+)$/.exec(block);
    if (alt) posters.add(alt[1]);
    else other.push(block);
  }
  return {posters:[...posters],body:other.join('\n\n')};
}

// Prefill only a single whole span and explicitly named session spans. Keep the
// original poster accessible when punctuation, order or scope is ambiguous.
export function wholeFestivalTime(value:string) {
  const date=String.raw`(?:\d{4}\s*[.년/-]\s*)?\d{1,2}\s*[.월/-]\s*\d{1,2}[.일]?(?:\s*\([월화수목금토일]\))?\s*`;
  const clock=String.raw`(?:[01]?\d|2[0-3]):[0-5]\d`;
  return new RegExp('^(?:'+date+')?'+clock+'\\s*[~～–-]\\s*(?:'+date+')?'+clock+'$').test(value);
}
export function festivalHours(review:PortalReview, body:string) {
  const hours = [...new Set(review.festival?.fields.filter(f=>f.field==='hours').map(f=>f.value.trim()))];
  const span = /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d\s*[~～–-]\s*(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/g;
  // Preserve the official field, including labels, weekdays or variable hours.
  const overall = hours.length===1 && hours[0].length<=500 ? hours[0] : '';
  const sessions = new Set<string>();
  for (const poster of portalSource(review,body).posters) {
    let start = 0;
    for (const match of poster.matchAll(span)) {
      const prefix=poster.slice(start,match.index).trim();
      const label=/(?:^|[\n|;•·])\s*([가-힣A-Za-z][가-힣A-Za-z ·]{0,35}(?:공연|체험|회차|수업|워크숍|상영|해설|강연|프로그램))\s*[:：]?$/.exec(prefix);
      if(label) sessions.add(label[1].trim()+' '+match[0]);
      start=match.index+match[0].length;
    }
  }
  return {overall,sessions:[...sessions].join('\n')};
}

function excerpt(value:string, index=0, before=38, after=72) {
  const start = Math.max(0,index-before), end = Math.min(value.length,index+after);
  return (start?'…':'') + value.slice(start,end).trim() + (end<value.length?'…':'');
}

type Citation = {source:string;quote:string;poster?:number;full?:string};
export function portalCitations(issue:PortalReview['issues'][number], posters:string[], review:PortalReview, body=''):Citation[] {
  if (issue.field==='poster_text') return issue.evidence.map(value => {
    const index = posters.indexOf(value);
    return {source:'포스터 대체문구', quote:excerpt(value), ...(index>=0 ? {poster:index} : {full:value})};
  });
  if (issue.field==='scope') {
    for (const [index,value] of posters.entries()) {
      const activity = /(?:야외|실내|기획|작품|개막)\s*(?:전시|공연)|전시(?:가|를)\s*(?:진행|관람)|체험\s*프로그램/.exec(value);
      if (activity) return [{source:'포스터 대체문구',quote:excerpt(value,activity.index),poster:index}];
    }
  }
  const citations:Citation[] = [];
  if (issue.field === 'booking') {
    for (const block of body.split(/\r?\n\r?\n/).filter(b=>b.startsWith('[상세 본문]'))){
      const text=block.slice(block.indexOf('\n')+1);
      const pos=text.search(/예약|현장\s*접수|사전\s*신청/);
      if(pos>=0)citations.push({source:'상세 본문',quote:excerpt(text,pos),full:text});
    }
    for (const [index, poster] of posters.entries()) {
      const clauses = poster.split(/(?<=[.!?。])\s+|\n+/);
      for (const clause of clauses) {
        const pos = clause.search(/사전\s*(?:예약|신청)|현장\s*(?:접수|신청)|예약\s*(?:필수|없이)/);
        if (pos >= 0) citations.push({source:'포스터 대체문구', quote:excerpt(clause,pos,80,100), poster:index});
      }
    }
  }
  const hours = issue.evidence.filter(v=>!posters.includes(v));
  for (const value of new Set(issue.evidence)) {
    const index = posters.indexOf(value);
    if (index>=0) continue;
    const structured = review.festival?.fields.some(f=>f.field===issue.field&&f.value===value);
    const source = structured?'기본 정보':issue.field==='scope'&&value===review.festival?.category?'원문 분류':'수집 근거';
    const quote = excerpt(value,0,0,135);
    citations.push({source,quote,...(quote!==value?{full:value}:{})});
  }
  if (issue.field==='hours') {
    // Pick a comparable excerpt; the stored conflict and all original values remain untouched.
    const comparableQuotes:Citation[] = [];
    for (const [index,value] of posters.entries()) {
      if (!issue.evidence.includes(value)) continue;
      const schedules = [...value.matchAll(/(?:[가-힣A-Za-z][가-힣A-Za-z· ]{0,24}\s+)?\d{1,2}\.\s*\d{1,2}\.?\s*\([월화수목금토일]\)\s*[~～–-]\s*\d{1,2}\.\s*\d{1,2}\.?\s*\(([월화수목금토일])\)\s*(\d{1,2}:\d{2})\s*[~～–-]\s*\d{1,2}:\d{2}/g)];
      const comparable = schedules.filter(m=>hours.some(h=>[...h.matchAll(/(?:^|[\s,])([월화수목금토일])(?:요일)?\s+(\d{1,2}:\d{2})/g)].some(d=>d[1]===m[1]&&d[2]!==m[2])));
      for(const match of comparable) comparableQuotes.push({source:'포스터 대체문구',quote:match[0].trim(),poster:index});
    }
    if(comparableQuotes.length) return [...citations,...comparableQuotes];
  }
  const indexed = posters.map((value,index)=>({value,index})).filter(p=>issue.evidence.includes(p.value));
  for (const {value,index} of indexed) {
    const pos = issue.field==='hours'?value.search(/\d{1,2}:\d{2}/):0;
    if(pos>=0) citations.push({source:'포스터 대체문구',quote:excerpt(value,pos),poster:index});
  }
  return citations;
}
