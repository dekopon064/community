begin;
set local lock_timeout='5s';
alter table machimoa_review.review_assistance add column quality_failure text
  check (quality_failure in ('invalid_review','unanchored_quality_review','missing_evidence','provider_stop')),
  add column quality_retry_used boolean not null default false;

create function public.assistance_quality_failed(p_id uuid,p_version text,p_run uuid,p_reason text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  update machimoa_review.review_assistance set quality_failure=p_reason
    where kind='quality' and item=p_id and version=p_version and run=p_run
      and started and result is null and quality_failure is null and p_reason is not null;
  return found;
end $$;

create or replace function public.assistance_read(p_kind text,p_id uuid,p_version text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('result',result,'started',started,'qualityFailure',quality_failure,
   'retryAllowed',kind='quality' and quality_failure is not null and not quality_retry_used)
 from machimoa_review.review_assistance where (kind,item,version)=(p_kind,p_id,p_version)
$$;

create function public.assistance_quality_prepare(p_id uuid,p_version text,p_run uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare d jsonb:=public.admin_review_detail('candidates',p_id);
begin
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from p_version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return false;end if;
 insert into machimoa_review.review_assistance_selections(run,item,version)
 select p_run,item,version from machimoa_review.review_assistance where kind='quality' and
   item=p_id and version=p_version and result is null and quality_failure is not null and not quality_retry_used
 on conflict do nothing;
 return found;
end $$;

create function public.assistance_quality_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare sel machimoa_review.review_assistance_selections; d jsonb; ctx jsonb; previous jsonb;
begin
 select * into strict sel from machimoa_review.review_assistance_selections where run=p_run;
 perform 1 from machimoa_review.curation_candidates where id=sel.item for update;
 d:=public.admin_review_detail('candidates',sel.item);
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from sel.version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return null;end if;
 select a.input_context into ctx from (
   select job_id,claimed_at from machimoa_review.review_classification_candidates where candidate_id=sel.item
   union select job_id,claimed_at from machimoa_review.program_candidate_inputs where candidate_id=sel.item
 ) c join machimoa_review.seoul_ai_no_retry_attempts a using(job_id,claimed_at)
 where a.revision_hash=d->>'revision';
 if ctx is null then return null;end if;
 select review into previous from machimoa_review.seoul_ai_candidate_reviews where candidate_id=sel.item;
 update machimoa_review.review_assistance set quality_retry_used=true,quality_failure=null,run=p_run
 where kind='quality' and item=sel.item and version=sel.version and started and result is null
 and quality_failure is not null and not quality_retry_used;
 if not found then return null;end if;
 return jsonb_build_object('id',sel.item,'version',sel.version,'body',d#>>'{source,body}',
   'context',ctx,'previous',previous,'content',d->'content');
exception when no_data_found then return null;
end $$;

create or replace function public.assistance_finish(p_kind text,p_id uuid,p_version text,p_run uuid,p_result jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare d jsonb;
begin
 if p_kind='quality' then
   perform 1 from machimoa_review.curation_candidates where id=p_id for update;
   d:=public.admin_review_detail('candidates',p_id);
   if d->>'status' is distinct from 'pending' or d->>'version' is distinct from p_version
     or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return false;end if;
 end if;
 update machimoa_review.review_assistance set result=p_result
 where (kind,item,version,run)=(p_kind,p_id,p_version,p_run) and started and result is null and quality_failure is null;
 return found;
end $$;

revoke all on function public.assistance_quality_failed(uuid,text,uuid,text),public.assistance_quality_prepare(uuid,text,uuid),
 public.assistance_quality_take(uuid) from public,anon,authenticated;
grant execute on function public.assistance_quality_failed(uuid,text,uuid,text),public.assistance_quality_prepare(uuid,text,uuid),
 public.assistance_quality_take(uuid) to service_role;
-- Exact frozen IDs for new runs. Older workers only retained failed item IDs.
create function public.assistance_batch_status(p_jobs uuid[],p_anchor uuid,p_sequence integer,p_processed integer,p_remaining integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare ids uuid[]:=p_jobs; anchor_time timestamptz; waiting uuid[]; historical boolean:=p_jobs is null;
begin
 if historical then
   select max(completed_at) into anchor_time from machimoa_review.processing_jobs
     where source_item_id=p_anchor and processing_stage='ai_enrichment' and status='failed' having count(*)=1;
   if anchor_time is null or p_sequence<>1 or p_processed not between 1 and 5000 then return null;end if;
   select array_agg(id order by completed_at,id) into ids from
    (select j.id,j.completed_at from machimoa_review.processing_jobs j
      where j.processing_stage='ai_enrichment' and j.status in ('failed','completed') and j.completed_at>=anchor_time
        and j.completed_at<anchor_time+interval '1 hour' order by j.completed_at,j.id limit p_processed) t;
   if cardinality(ids) is distinct from p_processed then return null;end if;
   select array_agg(pending.id order by pending.queued_at,pending.id) into waiting from (
     select j.id,j.queued_at from machimoa_review.processing_jobs j
     join machimoa_review.source_items s on s.id=j.source_item_id and s.revision_hash=j.revision_hash
     where j.processing_stage='ai_enrichment' and j.status='queued' and j.queued_at<=anchor_time order by j.queued_at,j.id limit (p_remaining+1)) pending;
   if coalesce(cardinality(waiting),0)=p_remaining then ids:=ids||waiting;end if;
 elsif cardinality(ids)>5000 then return null;end if;
 return (select jsonb_agg(jsonb_build_object('job',j.id,'item',s.id,'title',left(coalesce(s.min_fields->>'title',s.external_key),500),
   'status',j.status,'candidate',candidate.id,'version',qa.version,'quality',case when qa.result is not null then 'complete'
     when qa.started then 'incomplete' else 'unknown' end) order by seq)
 from unnest(ids) with ordinality t(id,seq)
 join machimoa_review.processing_jobs j on j.id=t.id and j.processing_stage='ai_enrichment'
 join machimoa_review.source_items s on s.id=j.source_item_id
 left join lateral (select c.candidate_id as id from machimoa_review.review_classification_candidates c where c.job_id=j.id
    union select p.candidate_id from machimoa_review.program_candidate_inputs p where p.job_id=j.id) candidate on true
 left join lateral (select a.version,a.started,a.result from machimoa_review.review_assistance a
    where a.kind='quality' and a.item=candidate.id and a.version=public.admin_review_detail('candidates',candidate.id)->>'version') qa on true);
end $$;
revoke all on function public.assistance_batch_status(uuid[],uuid,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.assistance_batch_status(uuid[],uuid,integer,integer,integer) to service_role;
-- Preserve earlier diagnostic allowlists. Only calendar tokens may cross the diagnostic boundary.
alter function machimoa_review.valid_program_failure_detail(jsonb) rename to before_quality_failure_detail;
create function machimoa_review.valid_program_failure_detail(d jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare checked jsonb:=d-array['koDate','jaDate','koLabel','jaLabel']; k text;
begin
 foreach k in array array['koLabel','jaLabel'] loop
   if d ? k and (d->>'rule' is distinct from 'cell_date_time' or jsonb_typeof(d->k)<>'string'
     or d->>k not in ('공연','프로그램','일시','장소','일정','전시','개막','폐막','公演','プログラム','日時','会場','日程','展示','開幕','閉幕')) then return false;end if;
 end loop;
 foreach k in array array['koDate','jaDate'] loop
   if d ? k and (d->>'rule' is distinct from 'cell_date_time' or jsonb_typeof(d->k)<>'string'
     or length(d->>k)>32 or d->>k !~ '^[0-9]{4} *([./-]|[년年]) *[0-9]{1,2} *([./-]|[월月]) *[0-9]{1,2}[일日]?$') then return false;end if;
 end loop;
 if checked->>'rule' in ('translation_language','translated_sections','table_count','table_shape',
   'date_year','emphasis','emphasized_fact_label','list_item_count','list_item_shape','opaque_numeric_identifier','participation_constraint','session_language','table_role_label','timestamp','timezone','weekday_cell','weekday_label','navigation_literal','fee_amount','per_session','per_person','quantity','first_come_quantity','duration_minutes','session_allocation') then
   checked:=jsonb_set(checked,'{rule}','"translation_result"');end if;
 if checked->>'reason' in ('untranslated_hangul','missing_added_or_reordered','unexpected_preamble',
   'ambiguous','invalid','unsupported_offset','split_numeric_unit','missing_header_or_separator','unconfirmed_session_time') then
   checked:=jsonb_set(checked,'{reason}','"mismatch"');end if;
 return machimoa_review.before_quality_failure_detail(checked);
end $$;
revoke all on function machimoa_review.valid_program_failure_detail(jsonb) from public,anon,authenticated,service_role;
commit;
