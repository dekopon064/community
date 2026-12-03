import { privateResponse } from '../auth/http';
import { isSameOriginPost } from '../auth/urls';
import { ReviewFailure } from './contracts';
import { failure } from './handlers';
import type { FilterDetail, ContentFilterStore } from './content-filter-store';
import { locationIds, locationReport, locationData, locationResearchSchema, locationSnapshot, locationSources, proposedLocation } from './location-research';
import { locationQuestion } from './location-venues';
import { investigateLocation } from './location-inline';
import type { ListItem } from './contracts';
import type { LocationSnapshot, LocationTarget, LocationListing } from './location-research';

export type LocationReview = { id:string; revision:string; version:string; factsVersion:number|null; source:{name:string;title:string;url?:string|null;body?:string}; originalText?:string; officialLinks?:string[]; facts:{description:string}; status:string; aiStatus:string };
export type LocationDependencies = {
  authorize:()=>Promise<{userId:string}>;
  page:(offset:number)=>Promise<ListItem[]>;
  review:(id:string,source:string)=>Promise<LocationReview>;
  filters:()=>Pick<ContentFilterStore,'get'|'save'>;
  now?:()=>Date;
  allowSynthetic?:boolean;
  readOfficial?:(url:string)=>Promise<string>;
};
function snapshot(d:LocationReview,f:FilterDetail):LocationSnapshot {
  return {id:d.id,source:d.source.name,title:d.source.title,description:d.facts.description,revision:d.revision,
    version:f.version,factsToken:d.version,factsVersion:d.factsVersion,filterVersion:f.filterVersion};
}
type Queue = Map<string,ListItem>;
async function factsQueue(deps:LocationDependencies):Promise<Queue>{
  const rows:Queue=new Map();
  for(let offset=0;;offset+=25){
    const page=await deps.page(offset);
    const before=rows.size;
    for(const item of page)rows.set(item.id,item);
    if(page.length<25)return rows;
    if(rows.size===before)throw new ReviewFailure('unavailable');
  }
}

async function currentTarget(deps:LocationDependencies,queue:Queue,id:string,source:string){
  const entry=queue.get(id);
  if(!entry || entry.sourceName!==source || !Object.hasOwn(locationSources,source))return {code:'left_queue'} as const;
  try{
    const [d,f]=await Promise.all([deps.review(id,source),deps.filters().get(id)]);
    if(d.id!==id||d.source.name!==source || d.status!=='open'||['queued','claimed','completed'].includes(d.aiStatus))return {code:'left_queue'} as const;
    if(d.revision!==f.revision||d.version!==f.version)return {code:'version_changed'} as const;
    if(!['event','program'].includes(f.data.category)||!f.editable||f.data.location.status!=='unknown'||f.origins.location==='operator')return {code:'location_not_editable'} as const;
    const question=locationQuestion(d.facts.description,source,d.source.title);
    if(question)return {code:'venue_unconfirmed',question} as const;
    return {snapshot:locationSnapshot(snapshot(d,f)),filter:f,review:d} as const;
  }catch(error){
    if(error instanceof ReviewFailure && ['not_found','already_processed','conflict'].includes(error.code))return {code:'no_current_filter'} as const;
    throw error;
  }
}
function targetOf(s:LocationSnapshot):LocationTarget{
  const {id,title,source,revision,version,factsToken,filterVersion}=s;
  return {id,title,source,revision,version,factsToken,filterVersion};
}
async function boundedJson(request:Request) {
  const limit=2*1024*1024;
  if (request.headers.get('content-type')?.split(';')[0].trim()!=='application/json' || Number(request.headers.get('content-length'))>limit) throw new ReviewFailure('invalid_input');
  const reader=request.body?.getReader();if(!reader)throw new ReviewFailure('invalid_input');
  const parts:Uint8Array[]=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw new ReviewFailure('invalid_input');}parts.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new ReviewFailure('invalid_input');}
}
export async function locationResearchRequest(request:Request,deps:LocationDependencies) {
  try {
    const {userId}=await deps.authorize();
    if(request.method!=='POST')throw new ReviewFailure('invalid_input');
    if(!isSameOriginPost(request))return privateResponse(Response.json({code:'wrong_origin'},{status:403}));
    const input=await boundedJson(request);
    if(!input||typeof input!=='object'||Array.isArray(input))throw new ReviewFailure('invalid_input');
    if(input.action==='list' && Object.keys(input).length===1){
      const queue=await factsQueue(deps);
      const result:LocationListing={total:queue.size,targets:[],questions:[]};
      const entries=[...queue.values()];
      for(let offset=0;offset<entries.length;offset+=6){
        const batch=entries.slice(offset,offset+6);
        const reads=await Promise.all(batch.map(e=>currentTarget(deps,queue,e.id,e.sourceName)));
        reads.forEach((r,j)=>{
          if(r.snapshot)result.targets.push(targetOf(r.snapshot));
          else if(r.question)result.questions.push({id:batch[j].id,source:batch[j].sourceName,title:batch[j].title,question:r.question});
        });
      }
      return privateResponse(Response.json(result));
    }
    if(input.action==='latest'){
      if(Object.keys(input).sort().join()!=='action,id,source'||typeof input.source!=='string'||!Object.hasOwn(locationSources,input.source))throw new ReviewFailure('invalid_input');
      const [id]=locationIds([input.id]);
      const [review,filter]=await Promise.all([deps.review(id,input.source),deps.filters().get(id)]);
      if(review.id!==id||filter.id!==id||review.source.name!==input.source)throw new ReviewFailure('not_found');
      if(review.revision!==filter.revision||review.version!==filter.version)throw new ReviewFailure('conflict');
      return privateResponse(Response.json({status:review.status,aiStatus:review.aiStatus,revision:review.revision,version:review.version,filterVersion:filter.filterVersion,location:filter.data.location}));
    }
    if(input.action==='investigate'){
      if(Object.keys(input).sort().join()!=='action,target')throw new ReviewFailure('invalid_input');
      const t=input.target;
      locationIds([t?.id]);
      const current=await currentTarget(deps,await factsQueue(deps),t.id,t.source);
      const s=current.snapshot;
      if(!s||s.version!==t.version||s.revision!==t.revision||s.filterVersion!==t.filterVersion||s.factsToken!==t.factsToken)
        return privateResponse(Response.json({skipped:current.code??'version_changed'}));
      const result=await investigateLocation(s,current.review,deps.readOfficial);
      const report=locationReport({schema:locationResearchSchema,batchId:crypto.randomUUID(),createdAt:new Date().toISOString(),mode:deps.allowSynthetic?'synthetic':'research',items:[{snapshot:s,status:result.status,evidence:result.evidence}]});
      return privateResponse(Response.json({report,origin:result.origin}));
    }
    if(input.action==='prepare'){
      const legacy=Object.keys(input).sort().join()==='action,ids,source' && typeof input.source==='string';
      if(!legacy && (Object.keys(input).sort().join()!=='action,targets'||!Array.isArray(input.targets)))throw new ReviewFailure('invalid_input');
      const targets:LocationTarget[]=legacy?locationIds(input.ids).map(id=>({id,source:input.source})):input.targets;
      locationIds(targets.map(t=>t?.id));
      const queue=await factsQueue(deps);
      const items:LocationSnapshot[]=[],skipped:{id:string;title:string;code:string}[]=[];
      for(const t of targets){
        const current=await currentTarget(deps,queue,t.id,t.source);
        const now=current.snapshot;
        if(!now || (!legacy && (t.revision!==now.revision||t.version!==now.version||t.factsToken!==now.factsToken||t.filterVersion!==now.filterVersion))){
          skipped.push({id:t.id,title:queue.get(t.id)?.title??t.title??t.id,code:current.code??'version_changed'});
        }else items.push(now);
      }
      return privateResponse(Response.json({schema:locationResearchSchema,items,skipped}));
    }
    if(input.action!=='apply' || Object.keys(input).sort().join()!=='action,ids,report')throw new ReviewFailure('invalid_input');
    const report=locationReport(input.report),ids=locationIds(input.ids);
    if(report.mode==='synthetic'&&!deps.allowSynthetic)throw new ReviewFailure('invalid_input');
    if(ids.some(id=>!report.items.some(x=>x.snapshot.id===id&&x.status==='suggested')))throw new ReviewFailure('invalid_input');
    // Preserve the frozen report order, never add replacement targets.
    const results:{id:string;status:'saved'|'skipped'|'failed'|'unknown'|'unprocessed';code:string}[]=[];
    const queue=await factsQueue(deps);
    let stopped=false;
    for(const proposal of report.items.filter(x=>ids.includes(x.snapshot.id))) {
      const old=proposal.snapshot,id=old.id;
      if(stopped){results.push({id,status:'unprocessed',code:'batch_stopped'});continue;}
      let writing=false;
      try {
        const current=await currentTarget(deps,queue,id,old.source);
        if(!current.snapshot||JSON.stringify(current.snapshot)!==JSON.stringify(old)){
          results.push({id,status:'skipped',code:current.code??'version_changed'});continue;
        }
        const f=current.filter;
        const data=locationData(f.data,proposal.evidence!);
        writing=true;
        const saved=await deps.filters().save(id,{revision:old.revision,version:old.version,filterVersion:old.filterVersion,fields:['location'],data},userId);
        if(saved.id!==id||saved.revision!==old.revision||saved.filterVersion<=old.filterVersion||JSON.stringify(saved.data.location)!==JSON.stringify(proposedLocation(proposal.evidence!)))throw new ReviewFailure('unavailable');
        results.push({id,status:'saved',code:'saved'});
      } catch(error) {
        const code=error instanceof ReviewFailure?error.code:'unavailable';
        if(['conflict','not_found','already_processed'].includes(code))results.push({id,status:'skipped',code});
        else if(code==='invalid_input')results.push({id,status:'failed',code});
        else {results.push({id,status:writing?'unknown':'failed',code});stopped=true;}
      }
    }
    return privateResponse(Response.json({batchId:report.batchId,at:(deps.now?.()??new Date()).toISOString(),actor:userId,results,stopped}));
  }catch(error){return failure(error);}
}
