// In-memory PostgreSQL only. Boundary fixtures stand in for existing review RPCs.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const id='11000000-0000-4000-8000-000000000001',run='22000000-0000-4000-8000-000000000002';
try{
await db.exec(`create schema machimoa_review; create role anon; create role authenticated; create role service_role;
set search_path=machimoa_review,public;
create table source_items(id uuid,source_id text,external_key text,revision_hash text,min_fields jsonb);
create table suitability_decisions(source text,external_key text,revision text,decision jsonb);
create table ingest_review_decisions(source_item_id uuid,revision_hash text,revoked_at timestamptz,review_type text,decision text,reviewer text);
create table admin_exclusion_episodes(source_item_id uuid,restored_at timestamptz);
create table curation_candidates(source text,source_item_id text,source_revision_hash text);
create table processing_jobs(source_item_id uuid,revision_hash text,processing_stage text,status text);
create function machimoa_review.canonical_source_id(text) returns text language sql immutable as 'select $1';
create table public.fixture(id uuid primary key,native jsonb,classification jsonb,candidate jsonb);
create function public.admin_program_detail(uuid) returns jsonb language sql as 'select native from public.fixture where id=$1';
create function public.admin_myseoul_program_detail(uuid) returns jsonb language sql as 'select public.admin_program_detail($1)';
create function public.admin_review_detail(text,uuid) returns jsonb language sql as $$select case when $1='candidates' then candidate else native end from public.fixture where id=$2$$;
create function public.admin_review_classification_detail(uuid) returns jsonb language sql as 'select classification from public.fixture where id=$1';
create function public.admin_review_list(text,integer,integer) returns jsonb language sql as $$select coalesce(jsonb_agg(to_jsonb(t)),'[]')
from (select id from machimoa_review.source_items order by id limit $3 offset $2)t$$;
reset search_path;`);
await db.exec(await readFile(new URL('../supabase/migrations/20261202115533_review_assistance.sql',import.meta.url),'utf8'));
const one=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
await db.query("insert into public.fixture values($1,$2,$3,$4)",[id,{revision:'r',version:'v1',status:'open',source:{body:'보존 원문'}},{revision:'r',version:'v1',editable:true},{revision:'r',version:'c1',status:'pending',content:{contentKo:'현재 문장'}}].map((v,i)=>i?JSON.stringify(v):v));
await db.query("insert into machimoa_review.source_items values($1,'myseoul_program','key','r','{}')",[id]);
const targets=()=>one('select public.assistance_targets()');
assert.equal((await targets()).length,0);
await db.exec("insert into machimoa_review.suitability_decisions values('myseoul_program','key','r','{}')");
assert.equal((await targets()).length,1);
for(const [table,cols] of [['admin_exclusion_episodes',"$1,null"],['processing_jobs',"$1,'r','ai_enrichment','queued'"],['ingest_review_decisions',"$1,'r',null,'relevance','reject','operator'"]]){
 await db.query('insert into machimoa_review.'+table+' values('+cols+')',[id]);
 assert.equal((await targets()).length,0);
 await db.exec('delete from machimoa_review.'+table);
}
const input=await one("select public.assistance_fact_input($1)",[id]);
const prepare=v=>one("select public.assistance_prepare($1,$2)",[run,JSON.stringify([{id,version:v,input:{category:'program'}}])]);
await assert.rejects(prepare('stale'));assert.ok(await prepare(input.version));
const competing='33000000-0000-4000-8000-000000000003';
await one('select public.assistance_prepare($1,$2)',[competing,JSON.stringify([{id,version:input.version,input:{category:'program'}}])]);
const next=()=>one('select public.assistance_next($1)',[run]);
assert.equal((await next()).id,id);assert.equal(await next(),null);assert.equal(await one('select public.assistance_next($1)',[competing]),null);
assert.ok(await one("select public.assistance_finish('facts',$1,$2,$3,'[]')",[id,input.version,run]));
assert.equal(await one("select public.assistance_finish('facts',$1,$2,$3,'[]')",[id,input.version,run]),false);
const claim=c=>one('select public.assistance_quality_claim($1,$2,$3,$4)',[id,run,'r',JSON.stringify({contentKo:c})]);
assert.equal(await claim('예전 문장'),null);assert.equal((await claim('현재 문장')).version,'c1');assert.equal(await claim('현재 문장'),null);
assert.equal((await one("select public.assistance_read('quality',$1,'c1')",[id])).result,null);
for(const role of ['anon','authenticated','service_role'])assert.equal(await one("select has_function_privilege($1,'public.assistance_prepare(uuid,jsonb)','EXECUTE')",[role]),role==='service_role');
console.log('PASS PostgreSQL migration, restricted roles, current scope, exclusion, stale version, single claims and receipts');
}finally{await db.close();}
