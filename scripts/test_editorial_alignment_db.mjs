// In-memory PostgreSQL with actual version, claim, result and catalog functions.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createInterface} from 'node:readline';
const require=createRequire(import.meta.url);
const {PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const migration=name=>readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
try {
 const baseline=await readFile(new URL('./test_review_assistance_sql.mjs',import.meta.url),'utf8');
 await db.exec(baseline.split('await db.exec(`')[1].split('`);')[0]);
 await db.exec(`set search_path=machimoa_review,public;
 alter table curation_candidates add column id uuid, add column review_status text;
 alter table processing_jobs add column id uuid, add column claimed_at timestamptz, add column claimed_by text, add column claim_lease_until timestamptz,
   add column completed_at timestamptz, add column queued_at timestamptz;
 create table review_classification_candidates(candidate_id uuid, job_id uuid, claimed_at timestamptz);
 create table program_candidate_inputs(like review_classification_candidates);
 create table seoul_ai_candidate_reviews(candidate_id uuid, review jsonb);
 create table seoul_ai_no_retry_attempts(job_id uuid,claimed_at timestamptz,lease_until timestamptz,worker_id text,source_item_id uuid,revision_hash text,attempt text,input_context jsonb,input_snapshot jsonb,closed_at timestamptz);
 create table public.source_fixture(job uuid,snapshot jsonb);
 create function machimoa_review.program_no_retry_snapshot(uuid,text) returns jsonb language sql as 'select snapshot from public.source_fixture where job=$1';
 create or replace function public.admin_review_list(text,integer,integer) returns jsonb language sql as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'sourceName',candidate#>>'{source,name}')),'[]') from (select * from public.fixture where candidate is not null order by ctid offset $2 limit $3) page $$;`);
 for(const name of ['finish_seoul_program_ai','finish_myseoul_program_ai','finish_reclassified_content_ai']){
   await db.exec(`create function public.${name}(uuid,text,bigint,timestamptz,timestamptz,text,jsonb) returns jsonb language sql as $$ select $7 || '{"outcome":"inserted"}'::jsonb $$`);
 }
 const validator=(await migration('20261117114500_program_ai_failure_detail.sql')).split('create function machimoa_review.valid_program_failure_detail')[1].split('create function machimoa_review.fail_program_with_detail')[0];
 await db.exec('create function machimoa_review.valid_program_failure_detail'+validator);
 const capture=(await migration('20261117102024_program_ai_terminal_failure.sql')).split('create function machimoa_review.record_program_no_retry')[1].split('revoke all')[0];
 await db.exec('create function machimoa_review.record_program_no_retry'+capture);
 for(const name of ['20261202115533_review_assistance.sql','20261208015328_ai_batch_quality_recovery.sql','20261208040628_schedule_excerpt_quality_reconciliation.sql','20261209000001_manual_candidate_quality.sql','20261209000003_candidate_quality_batch.sql','20261209000004_candidate_editorial_evidence.sql','20261209062613_manual_candidate_rechecks.sql']){
   await db.exec(await migration(name));
 }
 await db.exec(await migration('20261209094743_editorial_venue_evidence.sql'));
 await db.exec('create table if not exists machimoa_review.admin_review_events(source_item_id uuid, revision_hash text, changed_fields text[])');
 await db.exec(await migration('20261210153703_reservation_operation_date_provenance.sql'));
 // Only a new Seoul claim may receive the matching revision's unrevised dates.
 await db.exec('begin');
 const id='00000000-0000-4000-8000-000000000001', rev='d'.repeat(64);
 const dates={SVCOPNBGNDT:{raw:'2099-12-19',value:'2099-12-19',status:'ok',precision:'day'},
   SVCOPNENDDT:{raw:'2099-12-19 00:00:00',value:'2099-12-19T00:00:00+09:00',status:'ok',precision:'second'}};
 const snapshot={job:{revision_hash:rev},source:{id,revision_hash:rev,normalized_payload:{dates}},filterClaim:{}};
 const periods=async s=>(await db.query('select machimoa_review.reservation_source_operation_periods($1) as p',[s])).rows[0].p;
 assert.deepEqual(await periods(snapshot),dates);
 assert.deepEqual(await periods({...snapshot,job:{revision_hash:'other'}}),{});
 const now=new Date(),lease=new Date(now.getTime()+120000);
 const claim={jobId:id,sourceItemId:id,revision:rev,source:'seoul_reservation',workerId:'fixture',claimedAt:now.toISOString(),leaseUntil:lease.toISOString()};
 await db.query("insert into machimoa_review.processing_jobs(id,source_item_id,status,claimed_by,claimed_at,claim_lease_until,revision_hash) values($1,$1,'claimed','fixture',$2,$3,$4)",[id,claim.claimedAt,claim.leaseUntil,rev]);
 await db.query('insert into public.source_fixture values($1,$2)',[id,snapshot]);
 const captured=(await db.query("select machimoa_review.record_program_no_retry($1,'seoul_reservation') as c",[claim])).rows[0].c;
 assert.deepEqual(captured.reservationSourcePeriods,dates);
 await db.query("insert into machimoa_review.admin_review_events(source_item_id,revision_hash,changed_fields) values($1,$2,array['period:keep'])",[id, rev]);
 assert.deepEqual(await periods(snapshot),{});
 await db.exec('rollback');
 const project=async place=>(await db.query('select machimoa_review.editorial_evidence($1) as e',
   [{source:{normalized_payload:{provider_fields:{SVCID:'fixture',PLACENM:place}}}}])).rows[0].e.officialFields;
 assert.deepEqual(await project('석촌호수 아뜰리에'),[{origin:'structured',field:'venue',value:'석촌호수 아뜰리에'}]);
 assert.deepEqual(await project('문의처: 인터넷 홈페이지'),[]);
 const child=spawn('python',['-B','scripts/test_editorial_alignment.py','--sql-fixture'],{stdio:['pipe','pipe','inherit'],env:{...process.env,PYTHONUTF8:'1'}});
 const exit=once(child,'exit'); let receipt;
 for await(const line of createInterface({input:child.stdout})){
   const message=JSON.parse(line);
   if(message.receipt){receipt=message.receipt;continue;}
   try{
     if(message.query==='apply-partial-quality-migration'){
       await db.exec(await migration('20261209065300_partial_candidate_quality.sql'));
       child.stdin.write(JSON.stringify({value:true})+'\n');
       continue;
     }
     const args=message.args.map(v=>typeof v==='object'?JSON.stringify(v):v);
     const result=await db.query(message.query,args);
     child.stdin.write(JSON.stringify({value:Object.values(result.rows[0]??{})[0]??null})+'\n');
   }catch(error){child.stdin.write(JSON.stringify({error:error.message})+'\n');}
 }
 assert.equal((await exit)[0],0);
 // Simulate an older archived packet. Neither changing the live fixture nor
 // checking a different revision may override the captured location.
 await db.exec(`begin;
   update machimoa_review.seoul_ai_no_retry_attempts set
     input_context='{"source":"seoul_reservation","editorialEvidence":{"officialFields":[{"field":"fee","value":"무료","origin":"structured"}]}}',
     input_snapshot='{"source":{"normalized_payload":{"provider_fields":{"SVCID":"archived","PLACENM":"보존된 공연장"}}}}';
   update public.source_fixture set snapshot='{"source":{"normalized_payload":{"provider_fields":{"SVCID":"new","PLACENM":"다른 장소"}}}}';`);
 const old=(await db.query(`select machimoa_review.candidate_quality_context(c.candidate_id,a.revision_hash) as value,
    machimoa_review.candidate_quality_context(c.candidate_id,'wrong-version') as stale
    from machimoa_review.review_classification_candidates c join machimoa_review.seoul_ai_no_retry_attempts a using(job_id,claimed_at) limit 1`)).rows[0];
 assert.equal(old.stale,null);
 assert.deepEqual(old.value.editorialEvidence.officialFields.map(f=>f.value),['무료','보존된 공연장']);
 await db.exec('rollback');
 assert.equal(receipt.result.length,2);
 assert.equal(receipt.prior.length,15);
 assert.equal(receipt.partial.length,6);
 console.log('PASS 19 eligible / 17 selected, failed-only 8, unknown excluded, partial evidence, stale skip, explicit retry and stop guards');
 console.log('PASS retained 4+11, latest rules, stale/replay blocked, 5 initial + 13 rechecks, two untouched');
 await mkdir('.next/cache',{recursive:true});
 await writeFile('.next/cache/editorial-test-receipt.json',JSON.stringify(receipt));
 console.log('PASS claim snapshot, worker check once, shared bilingual issue, actual receipt/catalog, refresh and duplicate request zero calls');
}catch(error){console.error(error.message);process.exitCode=1;}finally{await db.close();}
