import {locationKey, meetingPlaces, sourceLink} from './location-evidence';

const excludedRole = /(?:문의(?:처|전화)?|주최(?:기관)?|주관(?:기관)?|기관\s*주소|거주(?:지|자|민)|배송|수령|주차|거주\s*요건|온라인\s*신청|신청\s*(?:링크|방법|장소)|https?:\/\/)/;
const venueLabel = /(?:^|[\s✅📍○□▪•▶-])(?:교육장(?:\s*주소)?|교육\s*장소|행사장(?:\s*주소)?|개최\s*장소|전시\s*장소|활동\s*장소|운영\s*장소|장\s*소)\s*[:：]\s*(.+)/u;
// Only promote prose when it names both a physical venue and an activity there.
const eventAt = /^(?:장소는\s+)?([가-힣A-Za-z0-9 ·ㆍ,]{2,80}(?:공원|센터|미술관|박물관|광장|체육관|전시장|교육실|공방|도서관))에서\s+(?=[^.!?]{0,60}(?:전시|교육|공연|행사|축제|수업|체험)[^.!?]{0,30}(?:열립|개최|진행|운영))/;
const meetingLabel = /(?:만나는\s*(?:장소|곳)|집결(?:지|\s*장소)|모이는\s*장소|출발\s*장소)\s*[:：]\s*(.+)/;
const unique = (values:string[])=>[...new Map(values.map(value=>[locationKey(value),value])).values()];

export function venueDescription(venues:unknown[], texts:unknown[]):string {
  const places=venues.filter((v):v is string=>typeof v==='string' && !!v.trim() && !excludedRole.test(v)).map(v=>v.trim());
  const meetings:string[]=[];
  for(const text of texts){
    if(typeof text!=='string')continue;
    let previous:{list:string[];index:number}|null=null;
    for(const raw of text.split(/\r?\n/)){
      const line=raw.trim().split(/(?:\s+|\s*[|;]\s*)(?=(?:문의|주최|주관|신청방법|참여대상|참가대상|일시)\s*[:：])/)[0];
      const meeting=line.match(meetingLabel),place=line.match(venueLabel)??line.match(eventAt);
      if(line && !excludedRole.test(line)){
        if(meeting||place){
          const list=meeting?meetings:places;
          list.push((meeting??place)![1].trim());
          previous={list,index:list.length-1};
          continue;
        }
        if(previous && /^(?:주소\s*[:：]|서울(?:시|특별시)?\s|인천(?:시|광역시)?\s|경기(?:도)?\s)/.test(line))previous.list[previous.index]+=' ('+line.replace(/^주소\s*[:：]\s*/, '')+')';
      }
      previous=null;
    }
  }
  return [...unique(meetings).map(v=>'집결지: '+v),...unique(places).map(v=>'장소: '+v)].join('\n');
}

const unknownVenue = /^(?:미정|미확인|없음|온라인|비대면|추후\s*(?:공지|안내)|별도\s*안내)(?:\s|$)/;
const namedFacility = /[가-힣A-Za-z0-9]{2,}(?:센터|공원|광장|박물관|학교|전시관|도서관|미술관|궁|역|체육관|캠퍼스|공방|체험장)/;

export function locationQuestion(description:string,source:string,title=''):string|null {
  const meetings=meetingPlaces(description);
  const venues=description.split('\n').flatMap(line=>{const m=line.match(venueLabel);return m?[m[1]]:[];});
  const anchors=unique(meetings.length?meetings:venues);
  if(!meetings.length && sourceLink(title,description,anchors[0]??title)[1]==='meeting_not_explicit')
    return '원문에 언급된 공식 집결지의 이름이나 주소는 무엇인가요?';
  const actionable=anchors.filter(v=>!unknownVenue.test(v)&&!excludedRole.test(v));
  const couldUseReservationTitle=source==='seoul_reservation' && !anchors.length &&
    (namedFacility.test(title)||description.split('\n').some(line=>!excludedRole.test(line)&&namedFacility.test(line)));
  if(!description.trim() || (!actionable.length && !couldUseReservationTitle) ||
     (!anchors.length && description.split('\n').filter(s=>s.trim()).every(s=>excludedRole.test(s))))
    return '실제 행사장·교육장 또는 공식 집결지는 어디인가요?';
  // Repeated descriptions of one venue can include a room number or address.
  const comparison=source==='seoul_culture_portal'&&venues.length?unique(venues):anchors;
  const longest=comparison.map(locationKey).sort((a,b)=>b.length-a.length)[0]??'';
  const venueList=source==='seoul_culture_portal'?[...anchors,...venues]:anchors;
  if(comparison.some(v=>!longest.includes(locationKey(v))) || venueList.some(v=>/[,、/·ㆍ]\s*[^0-9\s]|(?:및|일대와|외)\s+|[가-힣](?:과|와)\s+\S+|\d+\s*(?:곳|개소)/.test(v)) ||
     new Set([...description.matchAll(/(?:서울(?:특별시|시)?|인천(?:광역시)?|경기(?:도)?)\s+([가-힣]+(?:구|시|군))/g)].map(m=>m[0].slice(0,2)+m[1])).size>1 && (!meetings.length||source==='seoul_culture_portal'))
    return '여러 장소 중 공식 집결지가 하나인가요? 여러 개최지라면 각각의 지역을 개별 검토해 주세요.';
  return null;
}
