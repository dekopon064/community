begin;
set local lock_timeout='5s';

-- Bind each click to the state observed at preparation. A delayed first click
-- cannot consume a retry after a different tab receives a failed review.
alter table machimoa_review.review_assistance_selections
 add column quality_selected boolean not null default false,
 add column previous_quality_run uuid;

create function machimoa_review.candidate_quality_context(p_id uuid,p_revision text)
returns jsonb language sql stable set search_path='' as $$
 select a.input_context from (
   select job_id,claimed_at from machimoa_review.review_classification_candidates where candidate_id=p_id
   union select job_id,claimed_at from machimoa_review.program_candidate_inputs where candidate_id=p_id
 ) c join machimoa_review.seoul_ai_no_retry_attempts a using(job_id,claimed_at)
 where a.revision_hash=p_revision;
$$;
revoke all on function machimoa_review.candidate_quality_context(uuid,text) from public,anon,authenticated,service_role;

create or replace function public.assistance_read(p_kind text,p_id uuid,p_version text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare receipt jsonb; d jsonb;
begin
 select jsonb_build_object('result',result,'started',started,'qualityFailure',quality_failure,
   'legacyRecovery',kind='quality' and started and result is null and quality_failure is null and machimoa_review.quality_run_stopped(item,version,run),
   'retryAllowed',kind='quality' and started and result is null and (quality_failure is not null or machimoa_review.quality_run_stopped(item,version,run)) and not quality_retry_used)
 into receipt from machimoa_review.review_assistance where (kind,item,version)=(p_kind,p_id,p_version);
 if p_kind<>'quality' or receipt is not null then return receipt;end if;
 d:=public.admin_review_detail('candidates',p_id);
 if d->>'status'='pending' and d->>'version'=p_version
   and d#>>'{programInfo,inputChanged}' is distinct from 'true'
   and d#>>'{filterInfo,changed}' is distinct from 'true'
   and machimoa_review.candidate_quality_context(p_id,d->>'revision') is not null then
   return jsonb_build_object('startAllowed',true,'started',false,'result',null);
 end if;
 return null;
end $$;

create or replace function public.assistance_quality_prepare(p_id uuid,p_version text,p_run uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare d jsonb; state jsonb; prior uuid;
begin
 perform 1 from machimoa_review.curation_candidates where id=p_id for update;
 d:=public.admin_review_detail('candidates',p_id);
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from p_version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return false;end if;
 state:=public.assistance_read('quality',p_id,p_version);
 if state->>'retryAllowed'='true' then
   select run into strict prior from machimoa_review.review_assistance where (kind,item,version)=('quality',p_id,p_version);
 elsif state->>'startAllowed' is distinct from 'true' then return false;
 end if;
 insert into machimoa_review.review_assistance_selections(run,item,version,quality_selected,previous_quality_run)
 values(p_run,p_id,p_version,true,prior) on conflict do nothing;
 return found;
end $$;

create or replace function public.assistance_quality_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare sel machimoa_review.review_assistance_selections; d jsonb; ctx jsonb; previous jsonb;
begin
 select * into strict sel from machimoa_review.review_assistance_selections where run=p_run and quality_selected;
 perform 1 from machimoa_review.curation_candidates where id=sel.item for update;
 d:=public.admin_review_detail('candidates',sel.item);
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from sel.version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return null;end if;
 ctx:=machimoa_review.candidate_quality_context(sel.item,d->>'revision');
 if ctx is null then return null;end if;
 select review into previous from machimoa_review.seoul_ai_candidate_reviews where candidate_id=sel.item;
 if sel.previous_quality_run is null then
   insert into machimoa_review.review_assistance(kind,item,version,run,input,started)
   values('quality',sel.item,sel.version,p_run,'{}',true) on conflict do nothing;
   if not found then return null;end if;
 else
   update machimoa_review.review_assistance set quality_retry_used=true,quality_failure=null,run=p_run
   where kind='quality' and item=sel.item and version=sel.version and run=sel.previous_quality_run and started and result is null
   and (quality_failure is not null or machimoa_review.quality_run_stopped(item,version,run)) and not quality_retry_used;
   if not found then return null;end if;
   update machimoa_review.legacy_quality_recovery l set recovered_by_run=p_run
   where (l.item,l.version)=(sel.item,sel.version) and l.verified_at is not null and l.recovered_by_run is null;
 end if;
 return jsonb_build_object('id',sel.item,'version',sel.version,'body',d#>>'{source,body}',
   'context',ctx,'previous',previous,'content',d->'content');
exception when no_data_found then return null;
end $$;

commit;
