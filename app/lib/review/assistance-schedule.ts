import {expandFilterRecurrence, filterEndpoint} from '../contentFilters';
import type {FilterEndpoint, FilterSchedule} from '../contentFilters';

type Evidence = {where:string; quote:string; schedule:FilterSchedule};
type Period = {endpoints:FilterEndpoint[]; where:string; quote:string};

// Read complete schedule statements. A date in the structured operation window
// bounds the evidence; by itself it says nothing about individual opening days.
const dayToken = /^(?:(\d{4})년\s*)?(?:(\d{1,2})월\s*)?(\d{1,2})일$/;

function explicitDay(token:string, period:Period, previous?:string):FilterEndpoint|null {
  const [from,to]=period.endpoints.map(p=>p.value.slice(0,10));
  let value=token.trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value)){
    const match=dayToken.exec(value);
    if(!match)return null;
    const [,year,month,day]=match;
    if(!year && from.slice(0,4)!==to.slice(0,4))return null;
    if(!month && !previous && from.slice(0,7)!==to.slice(0,7))return null;
    value=[year??from.slice(0,4),month?.padStart(2,'0')??(previous??from).slice(5,7),day.padStart(2,'0')].join('-');
  }
  if(value<from||value>to)return null;
  return filterEndpoint({value,precision:'day'});
}

function scheduleLine(line:string,period:Period):FilterSchedule|null {
  const [from,to]=period.endpoints.map(p=>p.value.slice(0,10));
  const daily=/^(?:개최\s*(?:기간|일정)|전시\s*기간|운영\s*기간)\s*[:：]\s*/;
  const range=/^(.+?)\s*(?:[~～〜–]|부터)\s*(.+?)(?:까지)?\s+매일\s*(?:전시|관람|개최|운영|진행)(?:합니다|됩니다| 가능)?[.]?$/.exec(line.replace(daily,''));
  if(/^(?:기간\s*(?:중|내)\s*)?매일\s*(?:전시|관람|개최|운영|진행)[.]?$/.test(line)){
    return {kind:'continuous',recurrence:null,occurrences:[{start:{value:from,precision:'day'},end:{value:to,precision:'day'}}]};
  }
  if(range){
    const start=explicitDay(range[1],period);
    const end=start&&explicitDay(range[2],period,start.value);
    if(start?.value!==from||end?.value!==to)return null;
    return {kind:'continuous',recurrence:null,occurrences:[{start,end}]};
  }
  const sessions=/^(?:개최일|운영일|전시일|회차(?:별)?\s*(?:일정|개최일)|교육일|행사일)\s*[:：]\s*(.+?)[.]?$/.exec(line);
  if(sessions){
    const days:FilterEndpoint[]=[];
    for(const token of sessions[1].split(/[,，·]/)){
      const date=explicitDay(token,period,days.at(-1)?.value);
      if(!date||days.some(day=>day.value===date.value))return null;
      days.push(date);
    }
    days.sort((a,b)=>a.value.localeCompare(b.value));
    return {kind:'occurrences',recurrence:null,occurrences:days.map(day=>({start:day,end:day}))};
  }
  const weekly=/^(?:(?:(\d{4})년\s*)?(\d{1,2})월\s*중\s*(?:매주\s*)?|(?:기간\s*중\s*)?매주\s*)([일월화수목금토])요일\s*(?:운영|개최|전시|진행)[.]?$/.exec(line);
  if(weekly){
    if(weekly[2]&&(from.slice(0,7)!==to.slice(0,7)||Number(weekly[2])!==Number(from.slice(5,7))||
      weekly[1]&&weekly[1]!==from.slice(0,4)))return null;
    const days=expandFilterRecurrence({from,through:to,weekdays:['일월화수목금토'.indexOf(weekly[3])],
      startTime:null,endTime:null,precision:'day',exceptions:[]});
    return {kind:'occurrences',...days};
  }
  return null;
}

export function evidencedSchedule(sources:Record<string,string>, period:Period):Evidence|null {
  let confirmed:Evidence|null=null;
  for(const [where,body] of Object.entries(sources)){
    if(!['보존 본문','수집 상세 설명','회차별 안내'].includes(where)&&!/^(상단|본문) /.test(where))continue;
    // A structured application field cannot identify the performance schedule.
    if(/^(상단|본문) .*(신청|접수|모집|예약)/.test(where))continue;
    // Keep adjacent numbered sessions together so their original quotation
    // remains verifiable in this single source, including its line breaks.
    const lines=body.split(/(?<=\n)/);
    const numbered=/^\s*(?:제\s*)?(\d+)\s*회차\s*[:：-]\s*(.+)$/;
    for(let index=0;index<lines.length;index++){
      let raw=lines[index];
      const hasNumbers=numbered.test(raw.trim());
      while(hasNumbers&&index+1<lines.length&&numbered.test(lines[index+1].trim())){
        raw+=lines[++index];
      }
      const line=raw.trim();
      if(!line||/^(?:신청|모집|접수|예약)\s*(?:기간|마감|일시|방법)\s*[:：]/.test(line))continue;
      if(/휴[관무]|제외|예외|변경|취소|미운영|공휴일|운영하지|열리지|(?:프로그램|활동|회차|요일)별\s*상이/.test(line))return null;
      let schedule:FilterSchedule|null;
      if(hasNumbers){
        const days:FilterEndpoint[]=[];
        const numbers=new Set<number>();
        for(const row of line.split(/\r?\n/)){
          const session=numbered.exec(row);
          if(!session||numbers.has(Number(session[1])))return null;
          const day=explicitDay(session[2],period);
          if(!day)return null;
          numbers.add(Number(session[1]));
          days.push(day);
        }
        days.sort((a,b)=>a.value.localeCompare(b.value));
        schedule={kind:'occurrences',recurrence:null,occurrences:days.map(day=>({start:day,end:day}))};
      }else{
        schedule=scheduleLine(line,period);
      }
      if(schedule){
        if(confirmed&&JSON.stringify(confirmed.schedule)!==JSON.stringify(schedule))return null;
        confirmed={where,quote:line,schedule};
      }else if(/매일|요일|평일|주말|격주|매월|(?:매주|주|월)\s*\d+\s*회|매주|회차|개최일|운영일|교육일|행사일|상시|\d\s*시|\d{1,2}:\d{2}/.test(line)){
        // Unparsed qualifications may apply to another activity or constrain
        // the hours. Do not silently discard them to fit a day-only schedule.
        return null;
      }else if(/\d{1,2}월\s*\d{1,2}일|\d{4}[-.]\d{1,2}[-.]\d{1,2}/.test(line)){
        // Permit a plain, matching restatement of the official period only.
        const window=/^(?:(?:운영|개최|전시|행사)\s*기간\s*[:：]\s*)?(.+?)\s*[~～〜–]\s*(.+)$/.exec(line);
        if(!window)return null;
        const start=explicitDay(window[1],period);
        if(!start||start.value!==period.endpoints[0].value.slice(0,10)||
           explicitDay(window[2],period,start.value)?.value!==period.endpoints[1].value.slice(0,10))return null;
      }
    }
  }
  return confirmed;
}
