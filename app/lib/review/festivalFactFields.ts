import type {ClassificationDetail} from './classification';
import {festivalHours, portalSource, type PortalReview} from './portalReading';
import {festivalCategoryConflict} from './festivalDraft';
import {portalQuestions} from './portalQuestions';

const activity = /(?:공연|체험|수업|워크숍|상영|해설|강연|전시|프로그램)/;
const clock = '(?:[01]?\\d|2[0-3]):[0-5]\\d';
const span = new RegExp('^('+clock+')\\s*[~～–-]\\s*('+clock+')$');
function minutes(value:string) {
  const [h,m]=value.split(':').map(Number);
  return h*60+m;
}

// Reuse the same activity/date boundary for comparison and for selectable quotes.
const sessionLabel = /([가-힣][가-힣 ]{0,28}(?:공연|체험|회차|수업|상영|해설|강연|워크숍))\s*((?:\d{2,4}[./년 -]\s*)?\d{1,2}[./월 -]\s*\d{1,2}[.일]?\s*(?:\([월화수목금토일]\))?)?\s*[:：]?$/;
type EvidenceOption = {value:string;source:string};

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
export function festivalFactFields(review:PortalReview,body:string,item:ClassificationDetail){
  const {posters,body:main}=portalSource(review,body);
  const description=main.split(/\r?\n\r?\n/).filter(b=>b.startsWith('[상세 본문]')).map(b=>b.slice(b.indexOf('\n')+1));
  const {overall}=festivalHours(review,body);
  const fields=portalQuestions(review,body,item.sourceReasons);
  return fields.filter(({issue,citations})=>{
    if(!festivalConfirmable.has(issue.code))return false;
    if(issue.code==='portal_image_evidence')return false; // evidence, not an independent fact
    if(issue.code==='portal_facts_review'||issue.code==='portal_scope_unconfirmed'){
      return !(item.active && item.category==='event' && review.festival && !festivalCategoryConflict(review.festival) &&
        !item.sourceReasons.includes('portal_facility_only') &&
        (citations.some(c=>activity.test(c.quote)&&c.poster!==undefined&&!/취소|미정|열리지 않|없습니다/.test(c.quote))||
         (!review.issues.some(i=>i.code==='portal_scope_unconfirmed')&&!item.sourceReasons.includes('portal_scope_unconfirmed'))));
    }
    if(issue.code==='portal_information_conflict'&&issue.field==='hours')
      return !compatibleTimes(overall,posters,issue.evidence);
    if(issue.code==='portal_booking_unknown'){
      // Keep the source's qualified statement verbatim. Contradictory modes or
      // unscoped language are left to the operator.
      const booking=[...new Set([...description,...posters].flatMap(p=>p.split(/(?<=[.!?。])\s+|\n+/))
        .map(c=>c.trim()).filter(c=>/사전\s*(?:예약|신청)|현장\s*접수|예약\s*(?:없이|불필요)/.test(c)))];
      // A single, activity-scoped policy, with exactly one booking condition.
      // If statements disagree or contain exceptions, retain the question.
      return !(booking.length===1 && /(?:공연|체험|수업|해설|전시|강연)(?:은|는|의|에|만|\s*[:：])/.test(booking[0])
        && (booking[0].match(/사전\s*(?:예약|신청)|현장\s*접수|예약\s*(?:없이|불필요)/g)??[]).length===1
        && /사전\s*(?:예약|신청)\s*(?:필수|후|이\s*필요|이\s*가능)|현장\s*접수(?:합니다|만|로)|예약\s*(?:없이\s*(?:참여|관람)|불필요)/.test(booking[0])
        && !/변경|취소|미정|불가|단,|제외|여부|[?？]|별도\s*문의/.test(booking[0]) && !review.issues.some(i=>i.code==='portal_information_conflict'&&i.field==='booking'));
    }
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
    const wholeHours=row.issue.field==='hours' && (!overall || row.issue.evidence.some(value=>
      /(?:전체\s*(?:행사|축제)|행사\s*시간)\s*[:：]?\s*\d/.test(value) && !value.includes(overall)));
    let options:EvidenceOption[]=[];
    if(row.issue.code==='portal_information_conflict'){
      if(row.issue.field==='hours'&&!wholeHours)options=timeOptions(overall,row.issue.evidence,posters,main);
      else options=fieldOptions(row.issue.field,row.issue.evidence,review,posters,main);
    }
    const title=options.length>1 && row.issue.field==='hours'&&!wholeHours?'같은 회차의 시간이 다릅니다. 공식 안내에서 확인한 시간을 선택하세요.':row.title;
    return {...row,title,options:options.length>1?options:[],wholeHours,label:wholeHours?'확정한 전체 행사 시간':questionsByField[row.issue.field]??row.title};
  });
}
export function sameFestivalValues(left:Record<string,string>,right:Record<string,string>){
  return Object.keys(left).length===Object.keys(right).length&&Object.entries(left).every(([k,v])=>right[k]===v);
}

export const festivalConfirmable=new Set([
  'portal_facts_review','portal_scope_unconfirmed','portal_missing_information','portal_information_conflict',
  'portal_booking_unknown','portal_program_conditions','portal_eligibility_unknown','portal_image_evidence',
  'portal_duplicate_suspected',
]);
