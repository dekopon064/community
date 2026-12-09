import {privateResponse} from '../auth/http';
import {isSameOriginPost} from '../auth/urls';
import {ReviewFailure} from './contracts';
import {jobUuid} from './ai-queue';
import type {RpcClient} from './database-store';
import {failure} from './handlers';
import {factPlan} from './assistance-facts';
import type {RawInput} from './assistance-facts';

type Target={id:string;title:string;source:string};
type Receipt={started:boolean;result:unknown[]|null};
export async function assistanceRequest(request:Request,deps:{authorize:()=>Promise<unknown>;client:()=>RpcClient}){
  const json=(v:unknown)=>privateResponse(Response.json(v));
  try{
    await deps.authorize();
    const rpc=async <T>(name:string,args:Record<string,unknown>)=>{
      const {data,error}=await deps.client().rpc(name,args);
      if(error)throw new ReviewFailure('unavailable');
      return data as T;
    };
    const qs=new URL(request.url).searchParams;
    const id=qs.get('id'),version=qs.get('version'),kind=qs.get('kind');
    const input=(id:string)=>rpc<RawInput|null>('assistance_fact_input',{p_id:id});
    const read=(kind:string,id:string,version:string)=>rpc<Receipt|null>('assistance_read',{p_kind:kind,p_id:id,p_version:version});
    if(request.method==='GET'){
      if(kind==='quality_batch'){
        const run=qs.get('run');
        if(run!==null&&!jobUuid.test(run))throw new ReviewFailure('invalid_input');
        return json(run?await rpc('quality_batch_status',{p_run:run}):await rpc('quality_batch_catalog',{}));
      }
      if(kind==='translation_retry'){
        const run=qs.get('run');
        if(run!==null&&!jobUuid.test(run))throw new ReviewFailure('invalid_input');
        return json(run?await rpc('translation_retry_status',{p_run:run}):await rpc('translation_retry_list',{}));
      }
      if(id){
        if(!jobUuid.test(id)||!version||!/^[a-f0-9]{64}$/.test(version))throw new ReviewFailure('invalid_input');
        if(kind==='quality')return json(await read(kind,id,version));
        if(kind!=='facts')throw new ReviewFailure('invalid_input');
        const raw=await input(id);
        if(!raw)return json(null);
        const plan=factPlan(id,raw);
        if(plan.classificationVersion!==version)return json(null);
        const receipt=await read('facts',id,raw.version);
        return json(receipt&&{...receipt,category:plan.category,version:raw.version});
      }
      const targets=await rpc<Target[]>('assistance_targets',{});
      const list=[];
      for(let index=0;index<targets.length;index+=10){
        const page=await Promise.all(targets.slice(index,index+10).map(async target=>{
          const raw=await input(target.id);
          if(!raw||!factPlan(target.id,raw).fields.length)return null;
          const receipt=await read('facts',target.id,raw.version);
          if(receipt?.started)return null;
          return {...target,version:raw.version};
        }));
        list.push(...page.filter(Boolean));
      }
      return json({items:list});
    }
    if(request.method!=='POST'||!isSameOriginPost(request))return privateResponse(Response.json({code:'wrong_origin'},{status:403}));
    const body=await request.json().catch(()=>null);
    if(!body||typeof body!=='object')throw new ReviewFailure('invalid_input');
    if(body.kind==='quality_batch'){
      const {run,items}=body;
      if(typeof run!=='string'||!jobUuid.test(run)||!Array.isArray(items)||!items.length||items.length>5000||
        items.some(i=>!i||typeof i.id!=='string'||!jobUuid.test(i.id)||(i.lastRun!=null&&(typeof i.lastRun!=='string'||!jobUuid.test(i.lastRun)))||typeof i.version!=='string'||!/^[a-f0-9]{64}$/.test(i.version))||
        new Set(items.map(i=>i.id)).size!==items.length)throw new ReviewFailure('invalid_input');
      const selected=items.map(i=>({id:i.id,version:i.version,...(i.lastRun?{lastRun:i.lastRun}:{}),title:typeof i.title==='string'?i.title.slice(0,250):''}));
      if(await rpc('quality_batch_prepare',{p_run:run,p_items:selected})!==true)throw new ReviewFailure('conflict');
      return json({run});
    }
    if(body.kind==='translation_retry'){
      const {run,items}=body;
      if(!jobUuid.test(run)||!Array.isArray(items)||!items.length||items.length>5000||
        items.some(row=>!row||!jobUuid.test(row.job)||typeof row.attempt!=='string'||!/^[a-f0-9]{64}$/.test(row.attempt))||
        new Set(items.map(row=>row.job)).size!==items.length)throw new ReviewFailure('invalid_input');
      if(!await rpc('translation_retry_prepare',{p_run:run,p_items:items.map(({job,attempt})=>({job,attempt}))}))
        throw new ReviewFailure('conflict');
      return json({run});
    }
    if(body.kind==='batch_status'){
      const {jobs,anchor,sequence,processed,remaining}=body;
      if(jobs!==null&&(!Array.isArray(jobs)||jobs.length>5000||jobs.some(id=>typeof id!=='string'||!jobUuid.test(id)))||
        anchor!==null&&!jobUuid.test(anchor)||[sequence,processed,remaining].some(n=>!Number.isInteger(n)||n<0||n>5000))throw new ReviewFailure('invalid_input');
      return json(await rpc('assistance_batch_status',{p_jobs:jobs,p_anchor:anchor,p_sequence:sequence,p_processed:processed,p_remaining:remaining}));
    }
    if(body.kind==='quality_retry'){
      if((body.lastRun!=null&&(typeof body.lastRun!=='string'||!jobUuid.test(body.lastRun)))||!jobUuid.test(body.id)||!jobUuid.test(body.run)||typeof body.version!=='string'||!/^[a-f0-9]{64}$/.test(body.version))
        throw new ReviewFailure('invalid_input');
      const ok=await rpc('assistance_quality_prepare',{p_id:body.id,p_version:body.version,p_run:body.run,...(body.lastRun?{p_previous:body.lastRun}:{})});
      if(ok!==true)throw new ReviewFailure('conflict');
      return json({run:body.run});
    }
    const {run,items}=body;
    if(!jobUuid.test(run)||!Array.isArray(items)||!items.length||items.length>100||items.some(i=>!i||typeof i.id!=='string'||!jobUuid.test(i.id)||typeof i.version!=='string')||new Set(items.map(i=>i.id)).size!==items.length)
      throw new ReviewFailure('invalid_input');
    const plans=[];
    for(const selection of items){
      if(!jobUuid.test(selection.id))throw new ReviewFailure('invalid_input');
      const raw=await input(selection.id);
      if(!raw||raw.version!==selection.version)throw new ReviewFailure('conflict');
      const plan=factPlan(selection.id,raw);
      if(!plan.fields.length)throw new ReviewFailure('conflict');
      plans.push({id:selection.id,version:raw.version,input:plan});
    }
    if(await rpc('assistance_prepare',{p_run:run,p_items:plans})!==true)throw new ReviewFailure('unavailable');
    return json({run});
  }catch(error){return failure(error);}
}
