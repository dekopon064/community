begin;
set local lock_timeout='5s';

-- Preserve the decision separately from the collected observation and from classification edits.
create table machimoa_review.portal_festival_reviews (
 source_item_id uuid not null references machimoa_review.source_items(id),
 revision text not null, classification_version bigint not null,
 observed_id bigint not null references machimoa_review.culture_portal_observations(id),
 actor uuid not null, reviewed_at timestamptz not null default clock_timestamp(),
 reasons text[] not null, overall_hours text not null, sessions text not null,
 primary key(source_item_id,revision,classification_version)
);
alter table machimoa_review.portal_festival_reviews enable row level security;
revoke all on machimoa_review.portal_festival_reviews from public,anon,authenticated,service_role;

-- Use the common reviewed-classification queue, claim and candidate transactions.
-- Check each predecessor before extending it.
do $migration$
declare step record; body text;
begin
 for step in select * from (values
 ('public.admin_review_classification_detail(uuid)', $$'sourceReasons',to_jsonb($$, $$'portalQueueAllowed',case when s.source_id='seoul_culture_portal' then exists(select from machimoa_review.ingest_sources src where src.source_id=s.source_id and src.enabled and src.permission_status in ('approved_noncommercial','approved_commercial')) end,'sourceReasons',to_jsonb($$),
 ('machimoa_review.canonical_source_id(text)', $$else null end$$, $$when 'seoul_culture_portal' then 'seoul_culture_portal' else null end$$),
 ('public.admin_queue_confirmed_classification(uuid,text,bigint,text)', $$s.source_id not in ('myseoul_program','seoul_reservation')$$, $$s.source_id not in ('myseoul_program','seoul_reservation','seoul_culture_portal')$$),
 ('public.claim_queued_classification_no_retry(uuid,uuid,text,bigint,text,integer)', $$src not in ('myseoul_program','seoul_reservation')$$, $$src not in ('myseoul_program','seoul_reservation','seoul_culture_portal')$$),
 ('machimoa_review.seoul_expired_base_detail(uuid)', $$elsif s.source_id in ('youthcenter_policy','youthcenter_content')$$, $$elsif s.source_id in ('youthcenter_policy','youthcenter_content','seoul_culture_portal')$$),
 ('machimoa_review.ai_recheck_base_queue(integer,integer,uuid[])',$$s.source_id in ('youthcenter_policy','youthcenter_content','seoul_reservation','myseoul_program')$$,$$s.source_id in ('youthcenter_policy','youthcenter_content','seoul_reservation','myseoul_program','seoul_culture_portal')$$),
 ('machimoa_review.classification_reasons(uuid,jsonb)', $$and reason <> 'portal_facts_review'$$, $$$$),
 ('machimoa_review.classification_reasons(uuid,jsonb)', $$if s.source_id = 'seoul_culture_portal' then$$,
 $$if s.source_id = 'seoul_culture_portal' then
   if not exists(select from machimoa_review.portal_festival_reviews r join machimoa_review.review_classifications c
     on (c.source_item_id,c.revision_hash,c.classification_version)=(r.source_item_id,r.revision,r.classification_version) where r.source_item_id=p_id and r.revision=s.revision_hash) then
     codes:=array_append(codes,'portal_facts_review');
   end if;$$),
 ('machimoa_review.classification_ready(uuid)', $$c.native_snapshot=machimoa_review.classification_native(s.id)$$,$$(s.source_id<>'seoul_culture_portal' or exists(
    select from machimoa_review.portal_festival_reviews r where r.source_item_id=s.id and r.revision=s.revision_hash and r.classification_version=c.classification_version
      and r.observed_id=(select max(o.id) from machimoa_review.culture_portal_observations o where o.external_key=s.external_key)))
    and c.native_snapshot=machimoa_review.classification_native(s.id)$$),
 ('public.claim_reclassified_content_ai(uuid,text,bigint,text,integer)', $$if j.id is not null and (j.status='claimed'$$, $$if s.source_id='seoul_culture_portal' and (j.id is null or j.status<>'queued' or j.retry_count<>0 or j.next_retry_at is not null) then raise sqlstate 'PT409' using message='classification_not_ready';end if;
 if j.id is not null and (j.status='claimed'$$),
 ('public.claim_reclassified_content_ai(uuid,text,bigint,text,integer)', $$return jsonb_build_object('schema','review-classification-ai-v1'$$, $$return (case when s.source_id='seoul_culture_portal' then (select jsonb_build_object('portalSchedule',jsonb_build_object('overall',r.overall_hours,'sessions',r.sessions))
     from machimoa_review.portal_festival_reviews r where r.source_item_id=s.id and r.revision=p_revision and r.classification_version=c.classification_version) else '{}'::jsonb end)
     || jsonb_build_object('schema','review-classification-ai-v1'$$),
 ('public.finish_reclassified_content_ai(uuid,text,bigint,timestamptz,timestamptz,text,jsonb)', $$slug:=case when$$, $$slug:=case when s.source_id='seoul_culture_portal' then 'culture-portal-'||s.external_key when$$),
 ('public.finish_reclassified_content_ai(uuid,text,bigint,timestamptz,timestamptz,text,jsonb)', $$if octet_length(payload::text)>65536$$, $$if s.source_id='seoul_culture_portal' then payload:=jsonb_build_object('contract',s.normalized_payload->'contract','cultcode',s.external_key);end if;
 if octet_length(payload::text)>65536$$)
 ) x(signature,needle,replacement) loop
   body:=pg_get_functiondef(step.signature::regprocedure);
   if cardinality(string_to_array(body,step.needle))<>2 then raise exception 'Unexpected predecessor % (%)', step.signature,step.needle; end if;
   execute replace(body,step.needle,step.replacement);
 end loop;
end $migration$;

create function public.fail_portal_ai_no_retry(p_job_id uuid,p_revision text,p_claimed_at timestamptz,p_lease_until timestamptz,
 p_worker_id text,p_attempt text,p_error_code text,p_failure_detail jsonb) returns text
language sql security definer set search_path='' as $$
 select machimoa_review.fail_program_with_detail('seoul_culture_portal',p_job_id,p_revision,p_claimed_at,p_lease_until,p_worker_id,p_attempt,p_error_code,p_failure_detail)
$$;
revoke all on function public.fail_portal_ai_no_retry(uuid,text,timestamptz,timestamptz,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.fail_portal_ai_no_retry(uuid,text,timestamptz,timestamptz,text,text,text,jsonb) to service_role;

create function public.admin_confirm_portal_festival(p_id uuid,p_revision text,p_version text,p_classification_version bigint,
 p_reasons jsonb,p_overall text,p_sessions text,p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s machimoa_review.source_items%rowtype; o machimoa_review.culture_portal_observations%rowtype;
 d jsonb; codes text[]; expected text[]; item jsonb;
begin
 select * into s from machimoa_review.source_items where id=p_id for update;
 if not found or s.source_id<>'seoul_culture_portal' or s.revision_hash is distinct from p_revision
 then raise sqlstate 'PT409' using message='classification_conflict';end if;
 perform 1 from machimoa_review.processing_jobs where source_item_id=p_id order by id for update;
 select * into o from machimoa_review.culture_portal_observations where external_key=s.external_key order by id desc limit 1;
 d:=public.admin_review_classification_detail(p_id);
 item:=machimoa_review.admin_review_item('facts',p_id);
 if o.revision is distinct from p_revision or item#>'{collectionReview,festival}' is null
   or p_classification_version is null or p_classification_version<1 or (d->>'classificationVersion')::bigint is distinct from p_classification_version
   or d->>'version' is distinct from p_version or not (d->>'editable')::boolean or (d->>'ready')::boolean
   or not exists(select from machimoa_review.processing_jobs where source_item_id=p_id and revision_hash=p_revision and processing_stage='content_review' and status='queued')
 then raise sqlstate 'PT409' using message='classification_conflict';end if;
 if not exists(select from machimoa_review.ingest_sources where source_id=s.source_id and enabled and permission_status in ('approved_noncommercial','approved_commercial') for share)
 then raise sqlstate 'PT403' using message='portal_permission_required';end if;
 perform machimoa_review.classification_validate(d->'facts',nullif(d->'filters','null'::jsonb));
 select array(select distinct v from jsonb_array_elements_text(d->'sourceReasons') x(v) order by v) into expected;
 select array(select distinct v from jsonb_array_elements_text(p_reasons) x(v) order by v) into codes;
 if p_actor is null or expected<>codes or not codes <@ array['portal_facts_review','portal_scope_unconfirmed','portal_missing_information','portal_information_conflict','portal_booking_unknown','portal_program_conditions','portal_eligibility_unknown','portal_image_evidence','portal_duplicate_suspected']
   or p_overall is null or length(p_overall)>500 or p_sessions is null or length(p_sessions)>2000
   or (exists(select from jsonb_array_elements(o.review->'issues') i where i->>'field'='hours') and btrim(p_overall)='')
 then raise sqlstate 'PT422' using message='festival_review_incomplete';end if;
 insert into machimoa_review.portal_festival_reviews(source_item_id,revision,classification_version,observed_id,actor,reasons,overall_hours,sessions)
 values(p_id,p_revision,p_classification_version,o.id,p_actor,codes,btrim(p_overall),btrim(p_sessions));
 update machimoa_review.processing_jobs set status='completed',completed_at=clock_timestamp()
 where source_item_id=p_id and revision_hash=p_revision and processing_stage='content_review' and status='queued';
 -- A classification edit can cancel a never-claimed queue row. Promote only
 -- that same row after this new explicit confirmation, under the original locks.
 update machimoa_review.processing_jobs j set status='queued',queued_at=statement_timestamp(),available_at=statement_timestamp(),error_code=null
 where j.source_item_id=p_id and j.revision_hash=p_revision and j.processing_stage='ai_enrichment'
   and j.status='cancelled' and j.error_code='classification_input_changed' and j.retry_count=0 and j.next_retry_at is null
   and j.claimed_at is null and j.claimed_by is null and j.claim_lease_until is null and j.completed_at is null
   and not exists(select from machimoa_review.seoul_ai_no_retry_attempts a where a.job_id=j.id)
   and not exists(select from machimoa_review.review_classification_claims c where c.job_id=j.id);
 d:=public.admin_review_classification_detail(p_id);
 perform public.admin_queue_confirmed_classification(p_id,p_revision,p_classification_version,d->>'version');
 return public.admin_review_classification_detail(p_id);
end $$;
revoke all on function public.admin_confirm_portal_festival(uuid,text,text,bigint,jsonb,text,text,uuid) from public,anon,authenticated;
grant execute on function public.admin_confirm_portal_festival(uuid,text,text,bigint,jsonb,text,text,uuid) to service_role;
commit;
