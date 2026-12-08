begin;
set local lock_timeout='5s';

-- Use the same business gates for a failed receipt as for a queued job.
-- The regular entry point still accepts only queued jobs.
do $$
declare original text:=pg_get_functiondef('machimoa_review.ai_queue_executable(uuid)'::regprocedure);
begin
 if strpos(original,'ai_queue_executable(p_job uuid)')=0 or
 cardinality(string_to_array(original,'j.status<>''queued'''))<>2 then
   raise exception 'unexpected queue contract';
 end if;
 execute replace(replace(original,'ai_queue_executable(p_job uuid)','ai_job_ready(p_job uuid, p_status text)'),
                 'j.status<>''queued''','j.status<>p_status');
end $$;
revoke all on function machimoa_review.ai_job_ready(uuid,text) from public,anon,authenticated,service_role;
create or replace function machimoa_review.ai_queue_executable(p_job uuid) returns boolean
language sql stable set search_path='' as $$ select machimoa_review.ai_job_ready(p_job,'queued') $$;

create table machimoa_review.translation_retry_runs(
 id uuid primary key, requested jsonb not null, started_at timestamptz
);
create table machimoa_review.translation_retry_claims(
 run uuid not null references machimoa_review.translation_retry_runs,
 job uuid not null references machimoa_review.processing_jobs, attempt text not null,
 claimed_at timestamptz, skip_reason text, primary key(run,job),
 check((claimed_at is null)<>(skip_reason is null))
);
create unique index translation_retry_once on machimoa_review.translation_retry_claims(job,attempt)
 where claimed_at is not null;
alter table machimoa_review.translation_retry_runs enable row level security;
alter table machimoa_review.translation_retry_claims enable row level security;
revoke all on machimoa_review.translation_retry_runs,machimoa_review.translation_retry_claims from public,anon,authenticated,service_role;

-- Seoul reservation's older terminal records keep the stage in the correction
-- draft. Only the validated diagnostic may leave the private schema.
create function machimoa_review.translation_retry_evidence(a machimoa_review.seoul_ai_no_retry_attempts)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(a.failure_detail,(select case when machimoa_review.valid_program_failure_detail(d.diagnostic||base)
 then d.diagnostic||base else base||'{"rule":"unknown","reason":"unknown"}' end
 from machimoa_review.seoul_ai_correction_drafts d
 cross join lateral (select jsonb_build_object('stage',d.stage,'code',a.error_code) base) fields
 where d.job_id=a.job_id and d.claimed_at=a.claimed_at))
$$;
revoke all on function machimoa_review.translation_retry_evidence(machimoa_review.seoul_ai_no_retry_attempts)
 from public,anon,authenticated,service_role;

create function machimoa_review.translation_retry_item(p_job uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare j machimoa_review.processing_jobs; s machimoa_review.source_items;
 a machimoa_review.seoul_ai_no_retry_attempts; c uuid; reason text; current_class jsonb;
 review_detail jsonb; differences jsonb; evidence jsonb; festival_context jsonb;
begin
 select * into j from machimoa_review.processing_jobs where id=p_job and processing_stage='ai_enrichment';
 select * into s from machimoa_review.source_items where id=j.source_item_id
 and source_id in ('seoul_reservation','myseoul_program','seoul_culture_portal');
 if s.id is null then return null;end if;
 select * into a from machimoa_review.seoul_ai_no_retry_attempts where job_id=j.id and closed_at is not null
 order by claimed_at desc limit 1;
 select id into c from machimoa_review.curation_candidates where machimoa_review.canonical_source_id(source)=s.source_id
 and source_item_id=s.external_key and (source_revision_hash=s.revision_hash or review_status in ('pending','published'))
 order by (review_status='pending') desc limit 1;
 select to_jsonb(r) into current_class from machimoa_review.review_classifications r where source_item_id=s.id and revision_hash=s.revision_hash;
 evidence:=machimoa_review.translation_retry_evidence(a);
 if s.source_id='seoul_culture_portal' then
   select jsonb_build_object('portalSchedule',jsonb_build_object('overall',r.overall_hours,'sessions',r.sessions),
      'portalReviewedFacts',r.fact_values,'portalSessionNotices',r.session_notices) into festival_context
   from machimoa_review.portal_festival_reviews r where r.source_item_id=s.id and r.revision=s.revision_hash
   and r.classification_version=(current_class->>'classification_version')::bigint;
 end if;
 reason:=case
 when c is not null then 'candidate'
 when exists(select from machimoa_review.seoul_ai_correction_drafts draft where draft.job_id=j.id and draft.claimed_at=a.claimed_at
 and draft.requested_at is not null and draft.finished_at is null) then 'active'
 when j.status in ('queued','claimed') or exists(select from machimoa_review.processing_jobs
   where source_item_id=s.id and processing_stage='ai_enrichment' and status in ('queued','claimed')) then 'active'
 when machimoa_review.admin_trash_pending(s.id,s.revision_hash) or s.disposition in ('non_target','excluded','outside_scope') then 'excluded'
 when j.revision_hash<>s.revision_hash then 'source_changed'
 when j.status<>'failed' or a.job_id is null or a.closed_at is distinct from j.completed_at
   or a.error_code is distinct from j.error_code or j.claimed_by is not null or j.claimed_at is not null or j.claim_lease_until is not null
   or a.revision_hash<>j.revision_hash or a.input_context->>'source' is distinct from s.source_id then 'unconfirmed'
 when j.error_code not in ('ai_schema_error','ai_refusal','ai_unexpected_thinking') then 'other_failure'
 when coalesce(evidence->>'stage','') not in ('translation','japanese_validation') then 'stage_unconfirmed'
 -- A legacy schema_error during the provider call may also mean invalid common
 -- usage accounting. Only a content diagnostic proves it was item-specific.
 when j.error_code='ai_schema_error' and evidence->>'stage'='translation'
   and coalesce(evidence->>'rule','unknown')='unknown' then 'scope_unknown'
 when not (a.input_snapshot ?& array['nativeSnapshot','classification']) or a.input_snapshot->>'nativeSnapshot' is null then 'version_unknown'
 when a.input_snapshot->>'nativeSnapshot' is distinct from machimoa_review.classification_native(s.id)
   or nullif(a.input_snapshot->'classification','null') is distinct from current_class
   or (s.source_id='seoul_culture_portal' and (festival_context is null
   or exists(select from jsonb_each(festival_context) x where x.value is distinct from a.input_context->x.key))) then 'facts_changed'
 when not exists(select from machimoa_review.ingest_sources where source_id=s.source_id and enabled
   and permission_status in ('approved_noncommercial','approved_commercial')) then 'permission'
 when machimoa_review.ai_recheck_pending(s.id,s.revision_hash) or not machimoa_review.ai_job_ready(j.id,'failed') then 'facts_needed'
 when j.retry_count<>0 or j.next_retry_at is not null then 'unconfirmed'
 else 'ready' end;
 if reason='facts_needed' then
   review_detail:=public.admin_ai_queue_review_detail(j.id);
 elsif reason='facts_changed' then
   select jsonb_agg(jsonb_build_object('field',label,'before',left(old_value,80),'after',left(new_value,80))) into differences from (
    select label,a.input_snapshot#>>array['classification','facts',field] old_value,current_class#>>array['facts',field] new_value
    from (values ('category','분류'),('delivery','진행 방식'),('eventStart','개최 시작일'),('eventEnd','개최 종료일'),
                 ('deadlineOn','신청 마감일')) fields(field,label)
    union all select '확정 사실 버전',a.input_snapshot#>>'{classification,classification_version}',current_class->>'classification_version'
    union all select '원문 사실 버전',a.input_snapshot#>>'{facts,facts_version}',f.facts_version::text
      from machimoa_review.source_item_program_facts f where f.source_item_id=s.id and f.revision_hash=s.revision_hash
   ) delta where old_value is distinct from new_value;
 elsif reason='source_changed' then
   differences:=jsonb_build_array(jsonb_build_object('field','원문 버전','before',left(j.revision_hash,12),'after',left(s.revision_hash,12)));
 end if;
 return jsonb_build_object('differences',differences,'missing',coalesce(review_detail#>'{classification,reasons}','[]')||
 coalesce(review_detail#>'{review,result,reasons}','[]'),'jobId',j.id,'sourceItemId',s.id,'sourceName',s.source_id,'revision',j.revision_hash,
 'title',coalesce(s.min_fields->>'title',s.external_key),'attempt',a.attempt,'reason',reason,'candidate',c,
 'quality',case when c is not null then (select case when qa.result is not null then 'complete' when qa.started then 'incomplete' end
 from machimoa_review.review_assistance qa where qa.kind='quality' and qa.item=c and qa.version=public.admin_review_detail('candidates',c)->>'version') end,
 'classificationVersion',(current_class->>'classification_version')::bigint,'detail',evidence);
end $$;

create function public.translation_retry_list() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(d order by updated desc,id),'[]') from (
 select j.id,j.completed_at as updated,machimoa_review.translation_retry_item(j.id) d
 from machimoa_review.processing_jobs j join machimoa_review.source_items s on s.id=j.source_item_id
 where j.processing_stage='ai_enrichment' and s.source_id in ('seoul_reservation','myseoul_program','seoul_culture_portal')
 and (j.status='failed' or exists(select from machimoa_review.translation_retry_claims c where c.job=j.id)
 or (j.status in ('completed','cancelled','claimed','queued') and exists(select from machimoa_review.seoul_ai_no_retry_attempts a where a.job_id=j.id and a.closed_at is not null)))
 ) t
$$;

create function public.translation_retry_prepare(p_run uuid,p_items jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 5000
 or exists(select from jsonb_array_elements(p_items) e where not(e ?& array['job','attempt']) or
 e-array['job','attempt']<>'{}' or (e->>'job')::uuid is null or coalesce(e->>'attempt','') !~ '^[a-f0-9]{64}$')
 or (select count(distinct e->>'job') from jsonb_array_elements(p_items) e)<>jsonb_array_length(p_items)
 or exists(select from jsonb_array_elements(p_items) e where not exists(
 select from machimoa_review.seoul_ai_no_retry_attempts a where a.job_id=(e->>'job')::uuid and a.attempt=e->>'attempt' and a.closed_at is not null))
 then return false;end if;
 insert into machimoa_review.translation_retry_runs(id,requested) values(p_run,p_items) on conflict do nothing;
 return exists(select from machimoa_review.translation_retry_runs where id=p_run and requested=p_items);
end $$;

create function public.translation_retry_start(p_run uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare items jsonb;
begin
 update machimoa_review.translation_retry_runs set started_at=clock_timestamp() where id=p_run and started_at is null returning requested into items;
 if not found then return null;end if;
 return (select coalesce(jsonb_agg(machimoa_review.translation_retry_item((e->>'job')::uuid)
 ||jsonb_build_object('classificationVersion',(a.input_context->>'classificationVersion')::bigint) order by n),'[]')
 from jsonb_array_elements(items) with ordinality t(e,n)
 join machimoa_review.seoul_ai_no_retry_attempts a on a.job_id=(e->>'job')::uuid and a.attempt=e->>'attempt');
end $$;

-- The failed -> queued -> claimed transition is invisible to ordinary queue scans.
-- An empty or rejected legacy claim rolls back the transient queued state.
create function public.translation_retry_claim(p_run uuid,p_job uuid,p_worker_id text,p_lease_seconds integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare chosen text; d jsonb; ctx jsonb; sid uuid; rev text; cv bigint; reason text;
begin
 select e->>'attempt' into chosen from machimoa_review.translation_retry_runs r,
 jsonb_array_elements(r.requested) e where r.id=p_run and r.started_at is not null and (e->>'job')::uuid=p_job;
 if chosen is null then return '[]';end if;
 select s.id into sid from machimoa_review.source_items s join machimoa_review.processing_jobs j on j.source_item_id=s.id where j.id=p_job for update of s;
 perform 1 from machimoa_review.processing_jobs where source_item_id=sid order by id for update;
 if exists(select from machimoa_review.translation_retry_claims where run=p_run and job=p_job) then return '[]';end if;
 d:=machimoa_review.translation_retry_item(p_job);
 reason:=case when d->>'reason' is distinct from 'ready' then coalesce(d->>'reason','unconfirmed')
 when d->>'attempt' is distinct from chosen then 'attempt_changed' end;
 if reason is null then
  begin
   rev:=d->>'revision';cv:=(d->>'classificationVersion')::bigint;
   update machimoa_review.processing_jobs set status='queued',completed_at=null,error_code=null where id=p_job;
   if cv is not null then ctx:=public.claim_queued_classification_no_retry(p_job,sid,rev,cv,p_worker_id,p_lease_seconds);
   elsif d->>'sourceName'='seoul_reservation' then ctx:=public.claim_seoul_program_ai_no_retry(sid,rev,p_worker_id,p_lease_seconds);
   elsif d->>'sourceName'='myseoul_program' then ctx:=public.claim_myseoul_program_ai_no_retry(sid,rev,p_worker_id,p_lease_seconds);
   end if;
   if coalesce((coalesce(ctx->0,ctx)->>'jobId')::uuid=p_job,false) is false then
    raise sqlstate 'PT409' using message='eligibility_changed';end if;
   insert into machimoa_review.translation_retry_claims(run,job,attempt,claimed_at)
   values(p_run,p_job,chosen,(coalesce(ctx->0,ctx)->>'claimedAt')::timestamptz);
   return ctx;
  exception when sqlstate 'PT409' then reason:='eligibility_changed';end;
 end if;
 insert into machimoa_review.translation_retry_claims(run,job,attempt,skip_reason) values(p_run,p_job,chosen,reason);
 return '[]';
end $$;

create function public.translation_retry_status(p_run uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_agg(jsonb_build_object('jobId',j.id,'title',s.min_fields->>'title','attempt',e->>'attempt',
 'reason',cl.skip_reason,'state',case when cl.skip_reason is not null then 'skipped'
 when candidate.id is not null then 'completed' when a.closed_at is not null then 'failed'
 when cl.claimed_at is null then 'unprocessed'
 when j.status='claimed' and j.claimed_at=cl.claimed_at and j.claim_lease_until>statement_timestamp() then 'running'
 else 'unknown' end,'detail',machimoa_review.translation_retry_evidence(a),'candidate',candidate.id) order by n)
 from machimoa_review.translation_retry_runs r cross join lateral jsonb_array_elements(r.requested) with ordinality t(e,n)
 join machimoa_review.processing_jobs j on j.id=(e->>'job')::uuid join machimoa_review.source_items s on s.id=j.source_item_id
 left join machimoa_review.translation_retry_claims cl on cl.run=r.id and cl.job=j.id
 left join machimoa_review.seoul_ai_no_retry_attempts a on a.job_id=j.id and a.claimed_at=cl.claimed_at
 left join lateral (select candidate_id id from machimoa_review.review_classification_candidates where job_id=j.id and claimed_at=cl.claimed_at
 union select candidate_id from machimoa_review.program_candidate_inputs where job_id=j.id and claimed_at=cl.claimed_at) candidate on true
 where r.id=p_run
$$;
revoke all on function machimoa_review.translation_retry_item(uuid) from public,anon,authenticated,service_role;
revoke all on function public.translation_retry_list(),public.translation_retry_prepare(uuid,jsonb),public.translation_retry_start(uuid),
 public.translation_retry_claim(uuid,uuid,text,integer),public.translation_retry_status(uuid) from public,anon,authenticated;
grant execute on function public.translation_retry_list(),public.translation_retry_prepare(uuid,jsonb),public.translation_retry_start(uuid),
 public.translation_retry_claim(uuid,uuid,text,integer),public.translation_retry_status(uuid) to service_role;
commit;
