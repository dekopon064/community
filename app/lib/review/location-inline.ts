import {provinceLabels,districtChoices} from '../contentFilters';
import {meetingPlaces,quoteLink,sourceLink,sourceRegionConflict} from './location-evidence';
import {officialLocationUrl} from './location-research';
import type {LocationEvidence,LocationSnapshot} from './location-research';
import type {LocationReview} from './location-research-handler';

type Result={status:'suggested'|'ambiguous'|'error'|'no_evidence';origin:string;evidence:LocationEvidence|null};
const region=/(서울(?:특별시|시)?|경기(?:도)?|인천(?:광역시)?)\s+([가-힣]+(?:구|시|군))(?=\s|[),·]|$)/g;
const otherRole=/문의|주차|주최|주관|거주|사무국|사무실|수령|배송|연락처|신청처|접수처|기관\s*주소|경유지|인근|주변/;
function safeUrl(value:unknown){
  try{return officialLocationUrl(value);}catch{return null;}
}

// Require a venue anchored in this record and a literal citation linking it to
// the address. Never join arbitrary lines from the document or footer.
function fromText(s:LocationSnapshot,text:string,url:string,origin:string):Result{
  const meetings=meetingPlaces(s.description);
  const anchors=meetings.length?meetings:s.description.split('\n').flatMap(line=>{
    const match=line.match(/^(?:장\s*소|개최\s*장소|활동\s*장소|교육장|행사장)\s*[:：]\s*(.+)/);
    return match?[match[1]]:[];
  });
  if(!anchors.length)anchors.push(...[...s.title.matchAll(/\[([^\]]+)\]/g)].map(m=>m[1]));
  const places=[...new Set(anchors.map(anchor=>{
    const boundary=anchor.search(region);
    if(boundary<0)return anchor.trim();
    if(boundary===0)return anchor.replace(region,'').trim();
    return anchor.slice(0,boundary).replace(/[\s(,·]+$/,'').trim();
  }).filter(p=>p.length>=2&&p.length<=200&&sourceLink(s.title,s.description,p)[0]))];
  const lines=text.split(/\r?\n/).map(l=>l.trim());
  const found=new Map<string,LocationEvidence>();
  const empty=(status:Result['status']):Result=>({status,origin,evidence:null});
  for(const [i,line] of lines.entries()){
    if(!line||line.length>1500||otherRole.test(line))continue;
    const place=places.find(p=>line.includes(p));
    if(!place)continue;
    const next=lines[i+1]??'';
    const excerpt=/^(?:주소\s*[:：]\s*)?(?:서울(?:시|특별시)?|경기(?:도)?|인천(?:시|광역시)?)\s+[가-힣]+(?:구|시|군)(?:\s|$)/.test(next)&&!otherRole.test(next)?line+'\n'+next:line;
    if(excerpt.length>1500)continue;
    for(const match of excerpt.matchAll(region)){
      const province=(Object.keys(provinceLabels) as (keyof typeof provinceLabels)[]).find(k=>match[1].startsWith(provinceLabels[k]));
      const district=match[2];
      if(!province||!districtChoices[province].includes(district)||sourceRegionConflict(s.description,place,provinceLabels[province],district)||!quoteLink(place,excerpt,provinceLabels[province],district))return empty('ambiguous');
      found.set(province+district,{place,province,district,url,excerpt});
    }
  }
  if(found.size!==1)return empty(found.size?'ambiguous':'no_evidence');
  return {status:'suggested',origin,evidence:[...found.values()][0]};
}

export async function investigateLocation(s:LocationSnapshot,review:LocationReview,readOfficial?: (url:string)=>Promise<string>):Promise<Result>{
  const url=safeUrl(review.source.url);
  if(url){
    const local=fromText(s,review.originalText??review.source.body??'',url,'보존 원문');
    if(local.status!=='no_evidence')return local;
  }
  const urls=[...new Set([url,...(review.officialLinks??[]).map(safeUrl)].filter((u):u is string=>Boolean(u)))].slice(0,4);
  let failed=false;
  for(const link of urls){
    if(!readOfficial)break;
    try{
      const result=fromText(s,await readOfficial(link),link,link===url?'공식 상세 페이지':'행사 홈페이지');
      if(result.status!=='no_evidence')return result;
    }catch{failed=true;}
  }
  return {status:failed?'error':'no_evidence',evidence:null,origin:''};
}
