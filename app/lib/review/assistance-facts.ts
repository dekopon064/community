import {classificationDetail, classificationMissing, classificationSelection, classificationFilterFacts} from './classification';
import {festivalDraft} from './festivalDraft';
import {evidencedSchedule} from './assistance-schedule';
import {programTopics,eventTopics,districtChoices,provinceLabels,filterLabels,filterEndpoint,parseContentFilters} from '../contentFilters';
import type {FilterKey,ContentFilters} from '../contentFilters';
import type {Facts,FestivalEvidence} from './contracts';
import {factLabels} from './facts-guidance';
import {categories} from './presentation';

export type Offer={field:string;value:string;quote:string;where:string;question:string};
type Field={key:string;label:string;choices:string[];question?:string};
export type FactPlan={category:string;classificationVersion:string;fields:Field[];sources:Record<string,string>;fixed:Offer[]};
export type RawInput={source:string;version:string;classification:unknown;title?:string;body:string;observed?:Record<string,unknown>;portal?:{
 observedRevision:string;festival?:FestivalEvidence;issues?:{field:string;evidence:string[]}[]}};
const locations=Object.entries(districtChoices).flatMap(([code,districts])=>districts.map(d=>provinceLabels[code as keyof typeof provinceLabels]+' '+d));
const options:Record<string,string[]>={
  category:Object.keys(categories).filter(Boolean),productType:['event_program','policy_reference','living_guide'],
  delivery:['online','offline','hybrid'],scope:['nationwide','specific'],foreignEligibility:['eligible','ineligible'],
  deadlineKind:['fixed','none','closed'],'filter:delivery':['onsite','online','mixed'],'filter:location':locations,
  'filter:spaceKind':['news','introduction'],'filter:audience':['children','other'],
};
export function factPlan(id:string,raw:RawInput):FactPlan {
  const saved=classificationDetail(raw.classification,id);
  const festival=raw.source==='seoul_culture_portal'&&raw.portal?.observedRevision===saved.revision&&raw.portal.festival?{...raw.portal.festival,revision:saved.revision}:undefined;
  const item=festivalDraft(saved,festival);
  const category=item.category||item.suggestedCategory||'';
  const {facts,filters}=!item.active&&category?classificationSelection(item,item.facts,item.filters,category):item;
  const missing=category?classificationMissing(facts,filters):['category'];
  const sources:Record<string,string>={};
  const add=(label:string,value:unknown)=>{
    const text=Array.isArray(value)?value.filter(v=>typeof v==='string').join('\n'):value;
    if(typeof text==='string'&&text.trim())sources[label]=text;
  };
  add('공식 제목',raw.title);
  add('보존 본문',raw.body);
  add('수집 상세 설명',raw.observed?.description);
  add('회차별 안내',raw.observed?.session_evidence);
  add('수집 대상',raw.observed?.target_raw??raw.observed?.target);
  add('수집 장소',raw.observed?.venue);
  if(raw.source==='myseoul_program'&&Array.isArray(raw.observed?.evidence)){
    for(const e of raw.observed.evidence){
      if(e&&['header','body'].includes(e.origin)&&typeof e.label==='string')add((e.origin==='header'?'상단':'본문')+' '+e.label+' '+(Object.keys(sources).length+1),e.value);
    }
  }
  const names={venue:'장소',period:'개최 기간',hours:'운영 시간',audience:'대상',fee:'비용'};
  for(const entry of festival?.fields??[])add('공식 '+names[entry.field],entry.value);
  if(raw.portal?.observedRevision===saved.revision){
    for(const issue of raw.portal.issues??[])issue.evidence.forEach((v,j)=>{
      if(!Object.values(sources).includes(v))add((issue.field==='poster_text'?'포스터 대체문구':'수집 근거 '+issue.field)+' '+(j+1),v);
    });
  }
  const fields:Field[]=missing.filter(k=>!(category==='program'&&['delivery','deadlineKind','deadlineOn'].includes(k))
    &&!(facts.productType==='event_program'&&facts.delivery==='unknown'&&['program','event','youth_space'].includes(category)&&['scope','evidence'].includes(k))
    &&!(category==='event'&&['eventStart','eventEnd'].includes(k))).map(key=>({key,
    label:key.startsWith('filter:')?filterLabels[key.slice(7) as FilterKey]:factLabels[key as keyof Facts]||key,
    choices:key==='filter:topic'?Object.keys(category==='program'?programTopics:eventTopics):options[key]??[]}));
  const fixed:Offer[]=[];
  // An address must be explicitly attached to the venue. Multiple venues remain a question.
  if(fields.some(f=>f.key==='filter:location')){
    const matches:Offer[]=[];
    for(const [where,body] of Object.entries(sources))for(const line of body.split(/\r?\n/)){
      if(/문의|주차|기관\s*주소|거주|신청처/.test(line))continue;
      if(!['공식 장소','수집 장소'].includes(where)&&!/^\s*(?:교육장(?:\s*주소)?|개최\s*장소|행사장(?:\s*주소)?|집결지|장소)\s*[:：]/u.test(line))continue;
      for(const value of locations){const [province,district]=value.split(' ');
        if(new RegExp(province+'(?:특별시|광역시|특별자치도|도|시)?\\s+'+district+'(?=\\s|$|[,）)])').test(line))
          matches.push({field:'filter:location',where,quote:line,value,question:''});}
    }
    const distinct=new Set(matches.map(m=>m.value));
    if(distinct.size===1)fixed.push(matches[0]);
    if(distinct.size>1){
      const location=fields.find(f=>f.key==='filter:location')!;
      location.choices=[];
      location.label='각 활동이 열리는 지역';
    }
  }
  for(const field of fields){
    if(!['delivery','filter:delivery'].includes(field.key))continue;
    const rows:Offer[]=[];
    for(const [where,body] of Object.entries(sources))for(const line of body.split(/\r?\n/)){
      const match=/^\s*(?:실제\s*)?(?:진행|운영|수업)\s*방식\s*[:：]\s*(오프라인|온라인|비대면|대면|온·오프라인 병행)\s*$/.exec(line);
      if(!match)continue;
      const value=({'오프라인':'offline','온라인':'online','비대면':'online','대면':'offline','온·오프라인 병행':'hybrid'} as Record<string,string>)[match[1]];
      rows.push({field:field.key,value:field.key==='delivery'?value:({offline:'onsite',online:'online',hybrid:'mixed'}[value]??''),quote:line,where,question:''});
    }
    if(new Set(rows.map(r=>r.value)).size===1)fixed.push(rows[0]);
    else if(rows.length)field.choices=[];
  }
  const observed=raw.observed;
  for(const field of fields.filter(f=>f.key==='filter:application'||f.key==='filter:schedule')){
    const application=field.key==='filter:application';
    const key=application?'application':'schedule';
    if(!filters||filters[key].status!=='unknown')continue;
    const period=sourcePeriod(raw.source,observed?.periods,application);
    if(!application){
      const evidence=period?period.endpoints.map(e=>e.value.slice(0,10)).join(' ~ ')+' ('+period.where+') · ':'';
      field.question=evidence+'원문에서 실제로 연속 개최되는 기간이나 개별 회차·운영 요일을 확인할 수 있나요?';
    }
    if(!period||hasPeriodConflict(saved,observed??{},application))continue;
    try{
      const [start,end]=period.endpoints;
      const schedule=application?null:evidencedSchedule(sources,period);
      if(!application&&!schedule)continue;
      const value=schedule?.schedule??{deadlineKind:'fixed',start,end,sourceStatus:'unknown'};
      parseContentFilters({...filters,[key]:{status:'known',value}});
      const {where,quote}=schedule??period;
      if(application)sources[where]=quote;
      field.choices=[JSON.stringify(value)];
      fixed.push({field:field.key,value:field.choices[0],where,quote,question:''});
    }catch{continue;}
  }
  return {category,classificationVersion:item.version,fields,sources,fixed};
}
function hasPeriodConflict(item:ReturnType<typeof classificationDetail>,observed:Record<string,unknown>,application:boolean){
  const reasons=[...item.reasons,...item.sourceReasons,...(Array.isArray(observed.conflicts)?observed.conflicts.map(r=>JSON.stringify(r)):[])];
  return reasons.some(reason=>{
    if(!/conflict|충돌/i.test(reason))return false;
    if(/application|신청|접수/i.test(reason))return application||/operation|개최|운영/i.test(reason);
    if(/operation|개최|운영/i.test(reason))return !application;
    return /date|time|period|session|일정/i.test(reason);
  });
}
function record(value:unknown):Record<string,unknown>{
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
function sourcePeriod(source:string,raw:unknown,application:boolean){
  const periods=record(raw);
  try{
    if(source==='seoul_reservation'){
      const keys=application?['RCPTBGNDT','RCPTENDDT']:['SVCOPNBGNDT','SVCOPNENDDT'];
      const entries=keys.map(k=>record(periods[k]));
      if(entries.some(e=>e.status!=='ok'||typeof e.raw!=='string'||!e.raw.trim()))return null;
      const endpoints=entries.map(e=>filterEndpoint({value:e.value,precision:e.precision}));
      return {endpoints,where:'서울 예약 '+keys.join(' · '),quote:entries.map(e=>e.raw).join(' ~ ')};
    }
    if(source==='myseoul_program'){
      const axis=application?'application':'operation';
      const entries=periods[axis];
      if(!Array.isArray(entries)||!entries.length)return null;
      const values=entries.map(v=>{
        const row=record(v);
        if(!['header','body'].includes(String(row.origin))||row.status!=='ok'||typeof row.raw!=='string'||!row.raw.trim()||!Array.isArray(row.endpoints)||row.endpoints.length!==2)throw Error();
        return {endpoints:row.endpoints.map(filterEndpoint),quote:row.raw,where:(row.origin==='header'?'상단 ':'본문 ')+String(row.label)};
      });
      if(new Set(values.map(v=>JSON.stringify(v.endpoints))).size===1)return values[0];
    }
  }catch{return null;}
  return null;
}
export function applyFactOffers(facts:Facts,filters:ContentFilters|null,offers:Offer[]){
  let next={...facts};let data=filters?structuredClone(filters):null;
  for(const row of offers){
    if(!row.value||!classificationMissing(next,data).includes(row.field))continue;
    if(row.field==='category'){if(next.category||!Object.hasOwn(categories,row.value))continue;
      next={...next,category:row.value as Facts['category']};continue;}
    if(row.field.startsWith('filter:')&&data){
      const field=row.field.slice(7) as FilterKey;
      if(data[field]?.status!=='unknown')continue;
      let value:unknown=row.value;
      if(field==='schedule'||field==='application'){
        try{value=JSON.parse(row.value);}catch{continue;}
      }
      if(field==='location'){
        const [province,district]=row.value.split(' ');
        const code=Object.entries(provinceLabels).find(([,v])=>v===province)?.[0] as keyof typeof districtChoices;
        if(!districtChoices[code]?.includes(district))continue;
        value={scope:'specific',venues:[{province:code,district,facility:'',address:''}]};
      }
      const candidate={...data,[field]:{status:'known',value}};
      if(field==='delivery'&&value==='online'){
        if(data.location.status==='known')continue;
        candidate.location={status:'not_applicable',value:null};
      }
      const previous=data;
      try{
        data=parseContentFilters(candidate);
        const shared=classificationFilterFacts(next,data);
        if(field==='delivery'&&next.delivery==='unknown')next.delivery=shared.delivery;
        if(field==='application'){
          if(next.deadlineOn&&next.deadlineOn!==shared.deadlineOn||next.deadlineKind&&next.deadlineKind!==shared.deadlineKind){data=previous;continue;}
          next={...next,deadlineOn:shared.deadlineOn,deadlineKind:shared.deadlineKind};
        }
        if(field==='schedule'){
          if(next.eventStart&&next.eventStart!==shared.eventStart||next.eventEnd&&next.eventEnd!==shared.eventEnd){data=previous;continue;}
          next={...next,eventStart:shared.eventStart,eventEnd:shared.eventEnd};
        }
      }catch{continue;}
    }else if(options[row.field]?.includes(row.value)){
      Object.assign(next,{[row.field]:row.value});
    }
  }
  return {facts:next,filters:data};
}
