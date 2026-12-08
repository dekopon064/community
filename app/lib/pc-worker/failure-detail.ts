import labels from './failure-labels.json' with {type:'json'};

import excerptPolicy from './schedule-excerpt.json' with {type:'json'};
import language from './language-excerpt.json' with {type:'json'};
const languageQuote = new RegExp('^(?:'+language.context+')*'+language.term+'(?:'+language.context+')*$', 'u');
const excerptToken = new RegExp('(?:'+excerptPolicy.tokens+')','gu');
function validExcerpt(text:unknown):text is string {
  return typeof text==='string' && text.length>0 && text.length<=64
    && !/\d{5}|\d{2,4}[- ]\d{3,4}[- ]\d{4}/.test(text)
    && /[\p{L}\d]/u.test(text) && text.replace(excerptToken,'')==='';
}
type Value = null | boolean | number | string | Value[];
export type FailureDetail = {
  stage:keyof typeof labels.stage; code:string; rule:keyof typeof labels.rule; reason:keyof typeof labels.reason;
  koCandidateQuotes?:(string|null)[];jaCandidateQuotes?:(string|null)[];
  languageContext?:keyof typeof language.reasons;
  excerptOmission?:'protected_line'|'outside_vocabulary';scopeLabel?:string;koExcerpt?:string;jaExcerpt?:string;koDate?:string;jaDate?:string;koLabel?:string;jaLabel?:string;location?:Record<string,string|number>; expected?:Value; actual?:Value;
};
const atoms = new Set('date time people families age count minimum maximum under over approximately'.split(' '));
const codes = new Set('unknown ai_schema_error ai_or_enqueue_failed ai_refusal ai_unexpected_thinking ai_timeout ai_network ai_call_budget ai_sampling_forbidden ai_cost_bound_breach ai_blocked_cost_cap ai_http_400 ai_http_401 ai_http_403 ai_http_404 ai_http_429 ai_http_4xx ai_http_5xx'.split(' '));
function validValue(v:unknown, depth=0):boolean {
  if (Array.isArray(v)) return depth<3 && v.length<=6 && v.every(part=>validValue(part,depth+1));
  return v===null || typeof v==='boolean' || typeof v==='number' && Number.isInteger(v) && Math.abs(v)<=1e9
    || typeof v==='string' && (atoms.has(v)||/^-?\d{1,10}(?:\.\d{1,6})?$/.test(v));
}
const fieldNames:Record<string,string>={content_ko:'한국어 본문',content_ja:'일본어 본문',title_ja:'일본어 제목',title:'제목',body:'본문',facts:'사실값','facts.audience':'대상','facts.geo_age_income':'지역·연령·소득','facts.amount_period_deadline':'금액·기간·기한','facts.how_to_apply':'신청 방법',one_line_summary:'한 줄 요약',application:'신청 기간',operation:'운영 기간',meeting:'집결',deadline:'마감'};
const coords:Record<string,string>={table:'표',row:'행',column:'열',line:'줄',item:'항목'};
export function failureDetail(raw:unknown):FailureDetail {
  const d=raw as FailureDetail;
  if(!d || typeof d!=='object' || !Object.hasOwn(labels.stage,d.stage) || !codes.has(d.code)
    || !Object.hasOwn(labels.rule,d.rule) || !Object.hasOwn(labels.reason,d.reason)
    || Object.keys(d).some(k=>!['stage','code','rule','reason','location','expected','actual','koExcerpt','jaExcerpt','koDate','jaDate','koLabel','jaLabel','scopeLabel','languageContext','excerptOmission','koCandidateQuotes','jaCandidateQuotes'].includes(k))
    || 'expected' in d && !validValue(d.expected) || 'actual' in d && !validValue(d.actual)) throw Error('invalid_failure_detail');
  for(const [key,side] of [['koCandidateQuotes','expected'],['jaCandidateQuotes','actual']] as const){
    if(!(key in d))continue;
    const quotes=d[key], values=d[side];
    if(d.rule!=='dated_schedule_clock' || d.reason!=='ambiguous' || !Array.isArray(values)
      || !Array.isArray(quotes) || !quotes.length || quotes.length>6 || quotes.length!==values.length
      || !quotes.every(q=>q===null || validExcerpt(q)))throw Error('invalid_candidate_quotes');
  }
  if('languageContext' in d && (d.rule!=='translation_language' || d.reason!=='untranslated_hangul'
    || d.location?.field!=='content_ja' || !d.location.line || !d.location.column
    || typeof d.languageContext!=='string' || !Object.hasOwn(language.reasons,d.languageContext)))
    throw Error('invalid_language_context');
  if('excerptOmission' in d && (d.rule!=='translation_language' || d.reason!=='untranslated_hangul'
    || !['content_ja','title_ja'].includes(String(d.location?.field)) || !d.location?.column
    || 'jaExcerpt' in d || 'koExcerpt' in d || !['protected_line','outside_vocabulary'].includes(String(d.excerptOmission))))
    throw Error('invalid_excerpt_omission');
  if('scopeLabel' in d && (d.rule!=='dated_schedule_clock'||typeof d.scopeLabel!=='string'
    || !/^(?:공연|전시|장소|프로그램|홀|관)(?: [A-Z0-9]{1,3})?$/u.test(d.scopeLabel)))throw Error('invalid_schedule_scope');
  for(const key of ['koExcerpt','jaExcerpt'] as const){
    if(!(key in d))continue;
    const anchored=d.rule==='translation_language' && d.reason==='untranslated_hangul' && d.location?.column;
    const value=d[key];
    const valid=anchored ? key==='jaExcerpt' && typeof value==='string' && value.length<=64 && languageQuote.test(value)
                         : excerptPolicy.rules.includes(d.rule) && validExcerpt(value);
    if(!valid)throw Error('invalid_schedule_excerpt');
  }
  for(const label of [d.koLabel,d.jaLabel]){
    if(label!==undefined&&(d.rule!=='cell_date_time'||!['공연','프로그램','일시','장소','일정','전시','개막','폐막','公演','プログラム','日時','会場','日程','展示','開幕','閉幕'].includes(label)))throw Error('invalid_cell_label');
  }
  for(const key of ['koDate','jaDate'] as const){
    const token=d[key];
    if(token!==undefined&&(d.rule!=='cell_date_time'||typeof token!=='string'||token.length>32||
      !/^[0-9]{4} *(?:[./-]|[년年]) *[0-9]{1,2} *(?:[./-]|[월月]) *[0-9]{1,2}[일日]?$/.test(token)))throw Error('invalid_date_excerpt');
  }
  if('location' in d && (!d.location || typeof d.location!=='object' || Array.isArray(d.location)
    || Object.entries(d.location).some(([k,v])=>Object.hasOwn(coords,k)?typeof v!=='number'||!Number.isInteger(v)||v<0||v>100000
      : !['field','period_role'].includes(k)||typeof v!=='string'||!Object.hasOwn(fieldNames,v)))) throw Error('invalid_failure_location');
  return d;
}
const weekdays = (mask:number) => Array.from('월화수목금토일').filter((_,i)=>(mask & (1<<i))!==0).join('·');
const clockText = (pair:Value[]) => pair.map(n=>String(n).padStart(2,'0')).join(':');
const tags:Record<string,string>={people:'명',families:'가족',age:'나이',minimum:'최소',maximum:'최대',under:'미만',over:'초과',approximately:'약',count:'수량'};
export function displayComparison(v:Value|undefined,rule:string):string {
  if(v==null)return '확인값 없음';
  if(Array.isArray(v)){
    if(!v.length)return '검출값 없음';
    if(rule==='dated_schedule_clock' && v[0]==='time' && (v[2]===null || Array.isArray(v[2])) && Array.isArray(v[3])){
      const days=weekdays(Number(v[1]));
      return (days?days+'요일':'요일 미확인')+' '+(v[2]===null?'종료':clockText(v[2])+' →')+' '+(v[4]?'다음 날 ':'')+clockText(v[3]);
    }
    if(v[0]==='time'&&v.length===5)return '월화수목금토일'[Number(v[4])]+'요일 '+String(v[1]).padStart(2,'0')+':'+String(v[2]).padStart(2,'0');
    if(v[0]==='time')return v.slice(1).filter(x=>x!==null).map(x=>String(x).padStart(2,'0')).join(':');
    if(v[0]==='date')return v.slice(1,4).filter(x=>x!==null).join('.')+(v.length===5?' ('+'월화수목금토일'[Number(v[4])-1]+')':'');
    if(rule==='schedule_times' && v.length===2 && v.every(n=>typeof n==='number'))
      return (v as number[]).map(n=>Math.floor(n/60)+':'+String(n%60).padStart(2,'0')).join('–');
    if(rule==='schedule_dates' && v.length===2 && v.every(n=>typeof n==='number'))return v[0]+'월 '+v[1]+'일';
    if(rule==='reviewed_fee' && typeof v[1]==='boolean')return [v[1]?'무료':'',Array.isArray(v[0])&&v[0].length?displayComparison(v[0],rule)+'원':''].filter(Boolean).join(' · ')||'금액 미검출';
    return v.map(x=>displayComparison(x,rule)).join(' · ');
  }
  if(typeof v==='number' && ['schedule_weekdays','dated_schedule_weekday'].includes(rule))return '월화수목금토일'[v]+'요일';
  return tags[String(v)]??String(v);
}
export function failureLines(d:FailureDetail):string[] {
  const position=['field','period_role','item','table','row','line','column'].flatMap(key=>{
    const value=d.location?.[key];
    if(value===undefined)return [];
    return [typeof value==='number'?value+coords[key]:fieldNames[value]];
  }).join(' · ');
  const common:Record<string,string>={ai_http_401:'Pro 인증 실패',ai_http_403:'Pro 접근 권한 부족',ai_http_429:'사용량 또는 호출 한도',ai_timeout:'AI 응답 시간 초과',ai_network:'AI 연결 결과 불명',ai_call_budget:'호출 상한 도달',ai_blocked_cost_cap:'비용 상한 도달',ai_http_5xx:'AI 서비스 장애'};
  const ambiguousSchedule=d.rule==='dated_schedule_clock' && d.reason==='ambiguous';
  const ko=d.expected, ja=d.actual;
  const addedOpening=d.rule==='dated_schedule_clock' && d.reason==='added' && d.location?.period_role==='operation'
    && Array.isArray(ko) && Array.isArray(ja) && ko[0]==='time' && ja[0]==='time'
    && typeof ko[1]==='number' && ko[1]>0 && ko[1]===ja[1] && ko[2]===null && Array.isArray(ja[2]);
  const diagnosis=addedOpening?'일본어에 예외 시작 시각 추가':ambiguousSchedule?'대응 일정 확인 필요':labels.reason[d.reason];
  const reason=(common[d.code]??diagnosis)+' ('+d.code+')';
  const lines=[labels.stage[d.stage]+' · '+labels.rule[d.rule]];
  if(!d.koExcerpt&&!d.jaExcerpt)lines.push(reason);
  if(position)lines.push(position);
  if(d.scopeLabel)lines.push((ambiguousSchedule?'한국어 일정 대상 · ':'일정 대상 · ')+d.scopeLabel);

  if(addedOpening){
    lines.push(weekdays(ko[1] as number)+'요일 예외 시작 시각', '한국어 · 미기재', '일본어 · '+clockText(ja[2] as Value[]));
  }
  if(d.rule==='translation_language' && d.reason==='untranslated_hangul'){
    if(d.languageContext)lines.push(language.reasons[d.languageContext]);
    if(!d.location?.column) lines.push('당시 검출 구절 미기록');
    else if(d.jaExcerpt){
      const word=d.jaExcerpt.match(/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]+/u)?.[0];
      if(word) lines.push('검출된 한글 · '+word,'일본어 문맥 · '+d.jaExcerpt);
    }else if(d.excerptOmission==='protected_line') lines.push('민감정보 보호로 구절 생략');
    else if(d.excerptOmission==='outside_vocabulary') lines.push('안전하게 인용할 수 있는 표현 범위 밖');
    else lines.push('당시 검출 구절 미기록');
    return lines;
  }
  if(excerptPolicy.rules.includes(d.rule)){
    if(d.koExcerpt||d.jaExcerpt){
      lines.push('한국어 구절 · '+(d.koExcerpt??'확보된 구절 없음'),'일본어 구절 · '+(d.jaExcerpt??'확보된 구절 없음'));
      lines.push(reason);
    }else if(!d.koCandidateQuotes && !d.jaCandidateQuotes) lines.push('비교 구절 미기록');
  }
  if(d.koDate||d.jaDate||d.koLabel||d.jaLabel){
    const cell=(label:string|undefined,date:string|undefined,v:Value|undefined)=>
      [label,date??(v==null?'날짜 미검출':displayComparison(v,d.rule))].filter(Boolean).join(' · ');
    lines.push('한국어 셀 · '+cell(d.koLabel,d.koDate,d.expected)+' / 일본어 셀 · '+cell(d.jaLabel,d.jaDate,d.actual));
  }
  if(d.stage==='translation'&&!position&&['translation_payload','translation_result'].includes(d.rule))lines.push('번역 응답 형식 오류로 문장 위치를 확인할 수 없습니다.');
  if(d.rule==='official_link' && d.reason==='missing'){
    const part=fieldNames[String(d.location?.field)] ?? '번역';
    const location=part.startsWith('일본어') ? part : '일본어 '+part;
    lines.push(`${location}에서 한국어 원문과 일치하는 공식 링크를 찾을 수 없습니다. 링크 주소와 표시 횟수를 확인해 주세요.`);
  }
  if(d.stage==='claim' && d.rule==='weekly_schedule_cell' && d.reason==='missing')
    lines.push('요약 호출 전 · 요일별 셀 위치 확인 필요. 공식 시간표의 빈칸까지 대조해 주세요.');
  if(d.stage==='japanese_validation' && ['schedule_dates','schedule_times','schedule_counts','schedule_weekdays','schedule_years'].includes(d.rule))
    lines.push('비교 근거: 확인된 일정·집결 안내와 일본어 본문');
  const pairedReading=['cell_date_time','period_date_time','dated_schedule_clock'].includes(d.rule)
    || ['calendar_date','calendar_weekday','clock'].includes(d.rule) && [d.expected,d.actual].some(
      value=>Array.isArray(value) && (value[0]==='date'||value[0]==='time')) && 'expected' in d && d.expected!==null;
  if(ambiguousSchedule && d.location?.period_role==='operation' && Array.isArray(d.expected)
      && Array.isArray(d.actual) && d.expected.every(Array.isArray) && d.actual.every(Array.isArray)){
    for(const [side,candidates,quotes] of [['한국어',d.expected,d.koCandidateQuotes],['일본어',d.actual,d.jaCandidateQuotes]] as const){
      if(!candidates.length)lines.push(side+' · 표시할 일정 후보 없음');
      candidates.forEach((value,i)=>{
        let reading=displayComparison(value,d.rule);
        if(Array.isArray(value) && value[1]===0)reading=reading.replace('요일 미확인','기본 운영 시간');
        const quote=quotes?.[i];
        lines.push(side+' 일정 후보 '+(i+1)+' · '+reading+' · '+(quote?'「'+quote+'」':'인용 가능한 구절 없음'));
      });
      if(candidates.length===6)lines.push(side+' 일정 후보는 최대 6개까지 표시합니다.');
    }
    return lines;
  }
  if(ambiguousSchedule && !('expected' in d) && !('actual' in d)){
    lines.push('당시 일정 판독값 미기록');
    return lines;
  }
  if(pairedReading){
    const scoped=d.location?.period_role==='operation' && d.rule==='dated_schedule_clock';
    function reading(value:Value|undefined){
      if(value===undefined)return '당시 판독값 미기록';
      if(value===null)return scoped||ambiguousSchedule?'대응값 없음':'대응하는 일정값 미검출';
      const text=displayComparison(value,d.rule);
      if(scoped && Array.isArray(value) && value[0]==='time' && value[1]===0)
        return text.replace('요일 미확인','기본 운영 시간');
      return text;
    }
    lines.push('한국어 판독 · '+reading(d.expected),'일본어 판독 · '+reading(d.actual));
  }else if('expected' in d || 'actual' in d)lines.push('기준값 '+displayComparison(d.expected,d.rule)+' / 검사값 '+displayComparison(d.actual,d.rule));
  return lines;
}
