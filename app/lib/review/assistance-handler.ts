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
