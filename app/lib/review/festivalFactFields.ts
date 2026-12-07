import type {ClassificationDetail} from './classification';
import {festivalHours, portalSource, type PortalReview} from './portalReading';
import {festivalCategoryConflict} from './festivalDraft';
import {portalQuestions} from './portalQuestions';

import { scopedFestivalHours } from './scopedFestivalHours';

const activity = /(?:공연|체험|수업|워크숍|상영|해설|강연|전시|프로그램)/;
const clock = '(?:[01]?\\d|2[0-3]):[0-5]\\d';
const span = new RegExp('^('+clock+')\\s*[~～–-]\\s*('+clock+')$');
function minutes(value:string) {
  const [h,m]=value.split(':').map(Number);
  return h*60+m;
}

// Reuse the same activity/date boundary for comparison and for selectable quotes.
const sessionLabel = /([가-힣][가-힣 ]{0,28}(?:공연|체험|회차|수업|상영|해설|강연|워크숍))\s*((?:\d{2,4}[./년 -]\s*)?\d{1,2}[./월 -]\s*\d{1,2}[.일]?\s*(?:\([월화수목금토일]\))?)?\s*[:：]?$/;
type EvidenceOption = {value:string;source:string;label?:string};

function timeOptions(overall:string, evidence:string[], posters:string[], body:string):EvidenceOption[] {
  const groups=new Map<string,Map<string,EvidenceOption>>();
  for(const text of evidence){
    if(text===overall)continue;
    const poster=posters.indexOf(text);
    if(poster<0&&!body.includes(text))return [];
    const source=poster>=0?'포스터 대체문구 '+(poster+1):'수집된 원문';
    let cursor=0;
    for(const match of text.matchAll(new RegExp('('+clock+')(?:\\s*[~～–-]\\s*('+clock+'))?','g'))){
      const label=sessionLabel.exec(text.slice(cursor,match.index).trim());
      cursor=match.index+match[0].length;
      if(!label)return [];
      const key=sessionKey(label);
      const options=groups.get(key)??new Map<string,EvidenceOption>();
      options.set(minutes(match[1])+'-'+minutes(match[2]??match[1]),{value:(label[0]+' '+match[0]).trim(),source});
      groups.set(key,options);
    }
  }
  const conflicts=[...groups.values()].filter(group=>group.size>1);
  // A single answer cannot resolve several independent sessions.
  return conflicts.length===1 && groups.size===1 ? [...conflicts[0].values()] : [];
}

// Only offer values tied to the disputed field, with an identifiable source.
const sourceLabels:Record<string,RegExp>={
  fee:/^(?:참여 비용|입장료|요금|비용)\s*[:：]\s*(.+)$/,
  venue:/^(?:행사 장소|개최 장소|장소)\s*[:：]\s*(.+)$/,
  audience:/^(?:참여 대상|관람 대상|대상)\s*[:：]\s*(.+)$/,
  period:/^(?:행사 기간|개최 기간|전시 기간)\s*[:：]\s*(.+)$/,
  booking:/^(?:예약 방법|신청 방법|접수 방법)\s*[:：]\s*(.+)$/,
  hours:new RegExp('^(?:전체\\s*(?:행사|축제)(?:\\s*시간)?|행사\\s*시간)\\s*[:：]?\\s*('+clock+'\\s*[~～–-]\\s*'+clock+')\\s*$'),
};
function fieldOptions(field:string,evidence:string[],review:PortalReview,posters:string[],body:string):EvidenceOption[]{
  const options=new Map<string,EvidenceOption>();
  const basic=review.festival?.fields.filter(f=>f.field===field).map(f=>f.value)??[];
  for(const quote of evidence){
    if(basic.includes(quote)){
      options.set(quote,{value:quote,source:'기본 정보'});
      continue;
    }
    const poster=posters.indexOf(quote);
    if(poster<0&&!body.includes(quote))return [];
    const source=poster<0?'수집된 원문':'포스터 대체문구 '+(poster+1);
    const matches=quote.split(/\r?\n/).map(line=>sourceLabels[field]?.exec(line.trim())?.[1]?.trim()).filter((v):v is string=>Boolean(v));
    // Ambiguous prose or several scoped values in one source require manual review.
    if(matches.length!==1||matches[0].length>500)return [];
    options.set(matches[0],{value:matches[0],source});
  }
  return [...options.values()];
}

function sessionKey(label:RegExpExecArray){
  const day=label[2]?.match(/\d+/g)?.map(Number).join('-')??'';
  return label[1].replace(/\s+/g,'')+'|'+day;
}

// Only compare a single explicit whole span with named, bounded session times.
// A second time for the same label/date, or any unlabelled time, needs a decision.
function compatibleTimes(overall:string, posters:string[], evidence:string[]) {
  const range=span.exec(overall);
  if(!range || !evidence.includes(overall))return false;
  const seen=new Map<string, {day:string;time:string}[]>();
  let sessions=0;
  for(const value of evidence){
    if(value===overall)continue;
    if(!posters.includes(value))return false;
    let cursor=0;
    for(const match of value.matchAll(new RegExp('('+clock+')(?:\\s*[~～–-]\\s*('+clock+'))?','g'))){
      const prefix=value.slice(cursor,match.index).trim();
      cursor=match.index+match[0].length;
      const start=minutes(match[1]),end=minutes(match[2]??match[1]);
      if(start<minutes(range[1])||end>minutes(range[2])||end<start)return false;
      if(/(?:전체\s*(?:행사|축제)|행사\s*시간)\s*[:：]?$/.test(prefix)&&start===minutes(range[1])&&end===minutes(range[2]))continue;
      const label=sessionLabel.exec(prefix);
      if(!label)return false;
      const [name,day]=sessionKey(label).split('|');
      const time=start+'-'+end;
      const previous=seen.get(name)??[];
      // An undated observation may refer to any of this activity's dated sessions.
      if(previous.some(p=>p.time!==time&&(!day||!p.day||day===p.day||day.endsWith('-'+p.day)||p.day.endsWith('-'+day))))return false;
      previous.push({day,time});seen.set(name,previous);sessions++;
    }
  }
  return sessions>0;
}

export function initialFestivalSchedule(review:PortalReview,body:string) {
  const schedule=festivalHours(review,body);
  const {posters}=portalSource(review,body);
  const disputed=review.issues.some(i=>i.code==='portal_information_conflict'&&i.field==='hours'&&
    !compatibleTimes(schedule.overall,posters,i.evidence));
  return disputed?{...schedule,sessions:''}:schedule;
}

const questionsByField:Record<string,string>={
  scope:'어떤 문화·체험 활동이 열리나요?',booking:'활동별 신청 방법',hours:'확정한 활동명과 운영 시간',
  period:'실제 개최 기간',venue:'행사가 열리는 장소',audience:'참여 대상과 예외',fee:'참여 비용',
  subprograms:'활동별 참여 조건',description:'주요 행사 내용',duplicate:'별도 행사로 구분하는 근거',
};
export function festivalFactFields(review:PortalReview,body:string,item:ClassificationDetail,todayKST=new Date(Date.now()+9*3600000).toISOString().slice(0,10)){
  const {posters,body:main}=portalSource(review,body);
  const description=main.split(/\r?\n\r?\n(?=\[(?:기본 정보|상세 본문)\])/).filter(b=>b.startsWith('[상세 본문]')).map(b=>b.slice(b.indexOf('\n')+1));
  const {overall}=festivalHours(review,body);
  const year=item.facts.eventStart?.slice(0,4)===item.facts.eventEnd?.slice(0,4)?item.facts.eventStart?.slice(0,4)??'':'';
  const knownSources=[...description,...posters,...(review.festival?.fields.filter(f=>f.field==='hours').map(f=>f.value)??[])];
  const hasOtherTimeEvidence=review.issues.some(i=>i.field==='hours'&&i.evidence.some(q=>!knownSources.some(text=>text.includes(q))));
  const scoped=hasOtherTimeEvidence?null:scopedFestivalHours(review,description,posters,year);
  const fields=portalQuestions(review,body,item.sourceReasons);
  const {eventStart,eventEnd}=item.facts;
  // An elapsed one-off session does not block a still-running daily activity.
  const hasDailySchedule=scoped?.some(row=>row.day==='매일'&&row.corroborated);
  const isPastSession=(day:string)=>Boolean(hasDailySchedule&&eventStart&&eventEnd&&
    eventStart<=day&&day<todayKST&&todayKST<=eventEnd&&/^\d{4}-\d{2}-\d{2}$/.test(day));
  // Also compare the detail body when the collector compared only the poster.
  const scopedFields=(scoped??[]).flatMap(({name,day,quotes},index)=>{
    if(quotes.length<2||isPastSession(day))return [];
    const endpoint=quotes.every(q=>q.start===quotes[0].start)?'종료 시각':quotes.every(q=>q.end===quotes[0].end)?'시작 시각':'운영 시간';
    const label=[name,day,endpoint+' 확인'].filter(Boolean).join(' ');
    const issue={code:'portal_information_conflict',field:'hours',evidence:quotes.map(q=>q.quote)};
    const key='portal_information_conflict:hours_'+String.fromCharCode(97+Math.floor(index/26),97+index%26);
    const fixedOptions=day==='매일'&&endpoint==='종료 시각';
    const options:EvidenceOption[]=quotes.map(q=>({source:q.source,value:q.value,label:fixedOptions?q.end:undefined}));
    if(fixedOptions)options.push({source:'시작 시각만 안내',label:'종료 시각 생략',value:name+' '+day+' '+quotes[0].start+'부터 (종료 시각 생략)'});
    if(/^\d{4}-\d{2}-\d{2}$/.test(day)&&day<todayKST)
      options.push({source:'지난 회차',value:name+' '+day+' 세부 시각 생략'});
    const context=fixedOptions?[
      eventStart&&eventEnd?'축제 기간 '+eventStart+' ~ '+eventEnd:'',
      name+' · 매일 '+quotes[0].start+' 시작',
      ...(scoped??[]).filter(a=>isPastSession(a.day)).map(a=>a.name+' · '+a.day+' 하루 진행 (종료)'),
    ].filter(Boolean):[];
    return [{key,issue,title:label,label,wholeHours:false,fixedOptions,context,citations:quotes.map(q=>({source:q.source,quote:q.quote,poster:q.poster})),options}];
  });
  const narrative=[...description,...posters];
  const hasActivity=scoped?.some(row=>row.corroborated&&row.day&&narrative.every(text=>!/행사\s*취소|개최\s*취소/.test(text)))||scoped?.some(row=>narrative.some(text=>text.split(/[.!?。\n]/).some(line=>
    line.includes(row.name)&&!/취소|미정|없습니다|않습니다/.test(line)))) || narrative.some(text=>
    text.split(/[.!?。\n]/).some(line=>activity.test(line)&&/열립|열리|운영|진행|선보|관람|참여/.test(line)&&!/취소|미정|없습니다|않습니다/.test(line)));
  const bookingQuotes=[...description.map(quote=>({source:'상세 본문',quote})),...posters.map((quote,poster)=>({source:'포스터 대체문구',quote,poster}))];
  // Compare participation rules only for the same explicitly named activity.
  const policies=new Map<string,{required:boolean;freeEntry:boolean;quotes:typeof bookingQuotes}>();
  for(const citation of bookingQuotes){
    for(const line of citation.quote.split(/[.!?。\n]/)){
      const quote=line.trim();
      const subject=/^([가-힣A-Za-z][가-힣A-Za-z0-9 ]{0,32}?)(?:에는|은|는|\s*[:：])\s*(.+)$/.exec(quote);
      if(!subject)continue;
      const name=subject[1].replace(/^(?:행사|축제)\s*(?:전체\s*)?입장$/,'입장');
      const condition=subject[2];
      const freeEntry=/예약\s*(?:없이|불필요)|예약이\s*필요하지/.test(condition);
      const required=!freeEntry&&/(?:예약|신청)\s*(?:필수|해야)|(?:예약|신청)이\s*필요/.test(condition);
      if(!required&&!freeEntry)continue;
      const record=policies.get(name)??{required:false,freeEntry:false,quotes:[]};
      record.required ||= required;
      record.freeEntry ||= freeEntry;
      record.quotes.push({...citation,quote});
      policies.set(name,record);
    }
  }
  if(!fields.some(r=>r.issue.field==='booking'&&r.issue.code==='portal_information_conflict')){
    let index=0;
    for(const [name,policy] of policies){
      if(!policy.required||!policy.freeEntry)continue;
      fields.push({key:'portal_information_conflict:booking'+(index?'_'+String.fromCharCode(97+index):''),title:name+'에 사전예약이 필요한지 확인하세요.',
        issue:{code:'portal_information_conflict',field:'booking',evidence:policy.quotes.map(c=>c.quote)},citations:policy.quotes});
      index++;
    }
  }
  const ordinary=fields.filter(({issue,citations})=>{
    if(!festivalConfirmable.has(issue.code))return false;
    // These observation codes mean that the collector could not infer a value.
    // Only an actual participation conflict needs a publishable answer.
    if(issue.code==='portal_program_conditions'||issue.code==='portal_booking_unknown')return false;
    if(issue.code==='portal_image_evidence')return false; // evidence, not an independent fact
    if(issue.code==='portal_facts_review'||issue.code==='portal_scope_unconfirmed'){
      return !(item.active && item.category==='event' && review.festival && !festivalCategoryConflict(review.festival) &&
        !item.sourceReasons.includes('portal_facility_only') &&
        (hasActivity || citations.some(c=>activity.test(c.quote)&&c.poster!==undefined&&!/취소|미정|열리지 않|없습니다/.test(c.quote))||
         (!review.issues.some(i=>i.code==='portal_scope_unconfirmed')&&!item.sourceReasons.includes('portal_scope_unconfirmed'))));
    }
    if(issue.code==='portal_information_conflict'&&issue.field==='hours')
      return !scoped && !compatibleTimes(overall,posters,issue.evidence);
    if(issue.code==='portal_missing_information'&&issue.field==='venue'){
      const location=item.filters?.location;
      return !(item.active && location?.status==='known' && location.value.venues.length>0 &&
        location.value.venues.every(venue=>venue.facility.trim()||venue.address.trim()));
    }
    if(issue.code==='portal_missing_information'&&issue.field==='period'){
      return !(item.active&&item.facts.eventStart&&item.facts.eventEnd&&item.filters?.schedule.status==='known');
    }
    return true;
  }).map(row=>{
    const wholeHours=row.issue.field==='hours' && (row.issue.code==='portal_missing_information' || row.issue.evidence.some(value=>
      /(?:전체\s*(?:행사|축제)|행사\s*시간)\s*[:：]?\s*\d/.test(value) && !value.includes(overall)));
    let options:EvidenceOption[]=[];
    if(row.issue.code==='portal_information_conflict'){
      if(row.issue.field==='hours'&&!wholeHours)options=timeOptions(overall,row.issue.evidence,posters,main);
      else options=fieldOptions(row.issue.field,row.issue.evidence,review,posters,main);
    }
    const title=options.length>1 && row.issue.field==='hours'&&!wholeHours?'같은 회차의 시간이 다릅니다. 공식 안내에서 확인한 시간을 선택하세요.':row.title;
    return {...row,title,options:options.length>1?options:[],wholeHours,fixedOptions:false,context:[],label:wholeHours?'확정한 전체 행사 시간':questionsByField[row.issue.field]??row.title};
  });
  return [...ordinary,...scopedFields];
}

export function festivalOutstanding(fields:ReturnType<typeof festivalFactFields>,values:Record<string,string>){
  return fields.filter(f=>!values[f.key]?.trim() || /^(?:모름|미확인|확인 필요|알 수 없음)$/.test(values[f.key].trim())||
    (f.fixedOptions&&!f.options.some(o=>o.value===values[f.key])));
}

export function sameFestivalValues(left:Record<string,string>,right:Record<string,string>){
  return Object.keys(left).length===Object.keys(right).length&&Object.entries(left).every(([k,v])=>right[k]===v);
}

export const festivalConfirmable=new Set([
  'portal_facts_review','portal_scope_unconfirmed','portal_missing_information','portal_information_conflict',
  'portal_booking_unknown','portal_program_conditions','portal_eligibility_unknown','portal_image_evidence',
  'portal_duplicate_suspected',
]);
