-- Local draft: no backfill. Existing 72-hour trash policy, My integration only.
begin;
do $$ declare r record;begin
 if current_user<>'postgres' then raise exception 'postgres owner required';end if;
 for r in select * from (values ('machimoa_review.admin_trash_lock(uuid,text,uuid)','418d597be4b78def76ca5b4c21b82f6fb02fcf9cc8e8fb1a6028477afc0e554b'),
('machimoa_review.admin_trash_version(uuid)','1f9ad43a3799bdd297cf926763d758bdad6ec8684b6e6cfa5e5200cf8ffeb38f'),
('public.admin_review_trash(integer,integer)','6428fd3562688e82739ddc4ed99bed616a6b0bd1b0ac6b7159be671a3a9e1cb2'),
('public.admin_review_exclude_reason(uuid,text,text,text,text,uuid,uuid)','068b31409b30bdec6bacb67b8b8ed66c6f035fa9c55f701127de8f56b238ca0e'),
('public.admin_review_restore(uuid,text,text,uuid,uuid)','9beafa33635581caa9eeed5c4bf47de649bd50fd985df7f29bd13c9205f945a0'),
('machimoa_review.myseoul_refresh(uuid,timestamp with time zone)','4d7763b09664aea085e861a58d9235484e3952a839fe1ea9ef6a642f9c6b471a'),
('public.admin_myseoul_program_detail(uuid)','c212944b97227ae6449dabe6c0bdbbb87565dccfa87b0553e1a6c9e08638cfdb'),
('public.admin_myseoul_program_save_v2(uuid,text,text,jsonb,uuid)','2136a822cf33ed80266b4011d5afd0a727bdfbd3635fa30d5334a4baa97f29eb'),
('machimoa_review.myseoul_ai_preparation_check(uuid,text,bigint)','b490d06e243fe8475b3dd47d8b457b938002cb7f3ce9e8738643a1942d2488a8'),
('machimoa_review.myseoul_publication_check(uuid,text,bigint)','a8fd6dbc353c01fe4ee9437a7566ded05cd6ae4242953ac176e61a16bf14b299'),
('public.admin_myseoul_program_exclude(uuid,text,text,text,uuid)','a426481989713af9b2cb7deae5b55a575a3f46d3b11d44f2c177c044d89b865b'))v(name,hash) loop
  if to_regprocedure(r.name) is null or encode(sha256(convert_to(pg_get_functiondef(to_regprocedure(r.name)),'UTF8')),'hex')<>r.hash then
   raise exception 'admin_operations_predecessor_mismatch: %',r.name;end if;
 end loop;
end $$;
create table machimoa_review.admin_operations_trash_backup(name text primary key,definition text,installed text not null);
alter table machimoa_review.admin_operations_trash_backup enable row level security;
revoke all on machimoa_review.admin_operations_trash_backup from public,anon,authenticated,service_role;
insert into machimoa_review.admin_operations_trash_backup(name,definition,installed) select name,pg_get_functiondef(to_regprocedure(name)),pg_get_functiondef(to_regprocedure(name)) from (values
('machimoa_review.admin_trash_lock(uuid,text,uuid)'),('machimoa_review.admin_trash_version(uuid)'),('public.admin_review_trash(integer,integer)'),('public.admin_review_exclude_reason(uuid,text,text,text,text,uuid,uuid)'),('public.admin_review_restore(uuid,text,text,uuid,uuid)'),('machimoa_review.myseoul_refresh(uuid,timestamp with time zone)'),('public.admin_myseoul_program_detail(uuid)'),('public.admin_myseoul_program_save_v2(uuid,text,text,jsonb,uuid)'),('machimoa_review.myseoul_ai_preparation_check(uuid,text,bigint)'),('machimoa_review.myseoul_publication_check(uuid,text,bigint)'),('public.admin_myseoul_program_exclude(uuid,text,text,text,uuid)'))v(name);
create function machimoa_review.myseoul_restored_result(p_id uuid,p_revision text,r jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when machimoa_review.admin_trash_pending(p_id,p_revision) then
 r || jsonb_build_object('decision','review_required','disposition','observe_only','ai_status','blocked',
 'reasons',case when coalesce(r->'reasons','[]'::jsonb) ? 'restored_review_pending' then r->'reasons' else coalesce(r->'reasons','[]'::jsonb)||jsonb_build_array('restored_review_pending') end) else r end
$$;
CREATE OR REPLACE FUNCTION machimoa_review.admin_myseoul_exclude_before_trash(p_id uuid, p_revision text, p_version text, p_note text, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if char_length(btrim(coalesce(p_note,''))) not between 1 and 4000 then raise exception using errcode='PT422',message='invalid_myseoul_command';end if;
 perform machimoa_review.myseoul_admin_lock(p_id,p_revision,p_version,p_actor);
 update machimoa_review.source_item_program_facts set manual_excluded=true,facts_version=facts_version+1,updated_by=p_actor,updated_at=clock_timestamp()
 where source_item_id=p_id and revision_hash=p_revision;
 insert into machimoa_review.admin_review_events(source_item_id,revision_hash,action,actor,note,changed_fields)
 values(p_id,p_revision,'exclude',p_actor,p_note,array['service_scope']);
 perform machimoa_review.myseoul_refresh(p_id);
 return public.admin_myseoul_program_detail(p_id);
end $function$
;
CREATE OR REPLACE FUNCTION machimoa_review.admin_trash_lock(p_id uuid, p_revision text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype;legacy text;publication record;
begin
 if p_id is null or p_actor is null or p_revision is null or p_revision!~'^[a-f0-9]{64}$' then raise sqlstate 'PT422' using message='review_invalid_input';end if;
 select * into s from machimoa_review.source_items where id=p_id for update;
 if not found then raise sqlstate 'PT404' using message='review_not_found';end if;

 if s.revision_hash is distinct from p_revision then raise sqlstate 'PT409' using message='trash_source_changed';end if;
 select legacy_curation_source into legacy from machimoa_review.ingest_sources where source_id=s.source_id for share;
 if s.source_id in ('seoul_reservation','myseoul_program') then
   perform 1 from machimoa_review.source_item_program_facts where source_item_id=p_id and revision_hash=p_revision for update;

   if not found then raise sqlstate 'PT409' using message='review_conflict';end if;
 end if;
 perform 1 from machimoa_review.processing_jobs where source_item_id=p_id order by revision_hash,processing_stage for update;
 if exists(select 1 from machimoa_review.processing_jobs where source_item_id=p_id and status='claimed' and
   (s.source_id in ('seoul_reservation','myseoul_program') or (revision_hash=p_revision and processing_stage='ai_enrichment' and (claim_lease_until is null or claim_lease_until>clock_timestamp())))) then
   raise sqlstate 'PT409' using message='trash_processing_active';end if;
 if legacy is not null then
   perform pg_advisory_xact_lock(hashtextextended(legacy||':'||s.external_key,0));
   perform 1 from machimoa_review.curation_candidates where source=legacy and source_item_id=s.external_key order by id for update;
 end if;
 -- Lock the actual public row; a historical published candidate is not visibility.
 -- NOWAIT avoids reversing the visibility publisher's candidate/curation lock order.
 begin
   for publication in
     select c.id,c.is_published from public.curations c
     where c.id in (select machimoa_review.admin_trash_publication_ids(p_id))
     order by c.id for share nowait
   loop
     if publication.is_published then
       raise sqlstate 'PT409' using message='trash_already_published';
     end if;
   end loop;
 exception when lock_not_available then
   raise sqlstate 'PT409' using message='review_conflict';
 end;
end $function$
;
CREATE OR REPLACE FUNCTION machimoa_review.admin_trash_version(p_episode uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select encode(sha256(convert_to(jsonb_build_array(to_jsonb(e),s.revision_hash,s.disposition,
   case when s.id is null or s.revision_hash is distinct from e.revision_hash then null when s.source_id='myseoul_program' then public.admin_myseoul_program_detail(s.id)->>'version' when s.source_id='seoul_reservation' then public.admin_program_detail(s.id)->>'version'
        else machimoa_review.admin_review_item('facts',s.id)->>'version' end)::text,'UTF8')),'hex')
 from machimoa_review.admin_exclusion_episodes e left join machimoa_review.source_items s on s.id=e.source_item_id where e.id=p_episode
$function$
;
CREATE OR REPLACE FUNCTION public.admin_review_trash(p_offset integer DEFAULT 0, p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare rows jsonb;stamp timestamptz:=clock_timestamp();
begin
 if p_offset is null or p_offset not between 0 and 999999 or p_limit is null or p_limit not between 1 and 25 then raise sqlstate 'PT422' using message='review_invalid_input';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'sourceItemId',q.source_item_id,'revision',q.revision_hash,'version',machimoa_review.admin_trash_version(q.id),'dismissVersion',machimoa_review.admin_trash_dismiss_version(q.id),
   'sourceName',q.source_name,'title',q.title,'reasonCode',q.reason_code,'note',q.note,'excludedAt',q.excluded_at,'expiresAt',q.expires_at,
   'canRestore',q.block_reason is null,'blockReason',q.block_reason) order by q.excluded_at desc,q.id),'[]') into rows from (
   select e.*,case when s.id is null then 'source_missing' when s.revision_hash<>e.revision_hash then 'source_changed'
     when exists(select 1 from machimoa_review.processing_jobs j where j.source_item_id=s.id and j.status='claimed' and
       (s.source_id in ('seoul_reservation','myseoul_program') or (j.revision_hash=e.revision_hash and j.processing_stage='ai_enrichment' and (j.claim_lease_until is null or j.claim_lease_until>stamp)))) then 'processing_active'
     when exists(select 1 from public.curations c where c.is_published
       and c.id in (select machimoa_review.admin_trash_publication_ids(s.id))) then 'already_published'
     when (s.source_id in ('seoul_reservation','myseoul_program') and not exists(select 1 from machimoa_review.source_item_program_facts f where f.source_item_id=s.id and f.revision_hash=e.revision_hash and f.manual_excluded))
       or (s.source_id not in ('seoul_reservation','myseoul_program') and s.disposition<>'non_target') then 'state_changed' else null end block_reason
   from machimoa_review.admin_exclusion_episodes e left join machimoa_review.source_items s on s.id=e.source_item_id
   where e.restored_at is null and e.expires_at>stamp and not exists(select 1 from machimoa_review.admin_trash_dismissals d where d.episode_id=e.id) order by e.excluded_at desc,e.id offset p_offset limit p_limit
 )q;
 return jsonb_build_object('serverNow',stamp,'items',rows);
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_review_exclude_reason(p_id uuid, p_revision text, p_version text, p_reason text, p_note text, p_actor uuid, p_request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype;e machimoa_review.admin_exclusion_episodes%rowtype;
 r machimoa_review.admin_exclusion_requests%rowtype;stamp timestamptz;v_memo text;before_item jsonb;result jsonb;input jsonb;jobs jsonb;decisions jsonb;
begin
 if p_request is null or p_version is null or p_version!~'^[a-f0-9]{64}$' or p_reason is null or p_reason not in ('service_not_suitable','region_not_suitable','custom') then raise sqlstate 'PT422' using message='review_invalid_input';end if;
 perform machimoa_review.admin_trash_lock(p_id,p_revision,p_actor);
 select * into s from machimoa_review.source_items where id=p_id;
 v_memo:=case p_reason when 'service_not_suitable' then '서비스에 적합하지 않음' when 'region_not_suitable' then '대상 지역이 아님' else btrim(p_note) end;
 if v_memo is null or char_length(v_memo) not between 1 and (case when s.source_id in ('seoul_reservation','myseoul_program') then 4000 else 500 end)
 or (p_reason<>'custom' and coalesce(p_note,'')<>'') then raise sqlstate 'PT422' using message='review_invalid_input';end if;
 input:=jsonb_build_array('exclude',p_id,p_revision,p_version,p_reason,v_memo);
 select * into r from machimoa_review.admin_exclusion_requests where request_id=p_request;
 if found then
   if r.actor<>p_actor or r.input<>input then raise sqlstate 'PT422' using message='review_invalid_input';end if;
   if not exists(select 1 from machimoa_review.admin_exclusion_episodes where id=r.episode_id and restored_at is null) then raise sqlstate 'PT409' using message='review_conflict';end if;
   return r.response;
 end if;
 before_item:=case when s.source_id='myseoul_program' then public.admin_myseoul_program_detail(p_id) when s.source_id='seoul_reservation' then public.admin_program_detail(p_id) else machimoa_review.admin_review_item('facts',p_id) end;
 if before_item->>'version' is distinct from p_version then raise sqlstate 'PT409' using message='review_conflict';end if;
 select coalesce(jsonb_agg(to_jsonb(j)),'[]') into jobs from machimoa_review.processing_jobs j where source_item_id=p_id and revision_hash=p_revision;
 select coalesce(jsonb_agg(to_jsonb(d)),'[]') into decisions from machimoa_review.ingest_review_decisions d where source_item_id=p_id and revision_hash=p_revision;
 if s.source_id='myseoul_program' then perform machimoa_review.admin_myseoul_exclude_before_trash(p_id,p_revision,p_version,v_memo,p_actor);
 elsif s.source_id='seoul_reservation' then perform machimoa_review.admin_program_exclude_before_trash(p_id,p_revision,p_version,v_memo,p_actor);
 else perform machimoa_review.admin_review_exclude_before_trash(p_id,p_revision,p_version,v_memo,p_actor);end if;
 update machimoa_review.admin_exclusion_episodes set review_completed_at=clock_timestamp() where source_item_id=p_id and revision_hash=p_revision and restored_at is not null and review_completed_at is null;
 update machimoa_review.ingest_review_decisions set revoked_at=null where source_item_id=p_id and revision_hash=p_revision and decision='reject' and 'manual_non_target'=any(reason_codes) and reviewer=p_actor::text and ingest_review_decisions.memo=v_memo;
 stamp:=clock_timestamp();
 insert into machimoa_review.admin_exclusion_episodes(source_item_id,revision_hash,source_name,title,reason_code,note,actor,excluded_at,expires_at,prior_jobs,prior_decisions,decision_ids)
 values(p_id,p_revision,s.source_id,coalesce(before_item->'source'->>'title','제목 확인 필요'),p_reason,v_memo,p_actor,stamp,stamp+interval '72 hours',jobs,decisions,
   array(select id from machimoa_review.ingest_review_decisions where source_item_id=p_id and revision_hash=p_revision and decision='reject' and 'manual_non_target'=any(reason_codes) and reviewer=p_actor::text and ingest_review_decisions.memo=v_memo)) returning * into e;
 result:=jsonb_build_object('episodeId',e.id,'expiresAt',e.expires_at,'item',case when s.source_id='myseoul_program' then public.admin_myseoul_program_detail(p_id) when s.source_id='seoul_reservation' then public.admin_program_detail(p_id) else machimoa_review.admin_review_item('facts',p_id) end);
 insert into machimoa_review.admin_exclusion_requests values(p_request,p_actor,input,e.id,result,stamp);
 return result;
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_review_restore(p_episode uuid, p_revision text, p_version text, p_actor uuid, p_request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e machimoa_review.admin_exclusion_episodes%rowtype;r machimoa_review.admin_exclusion_requests%rowtype;
 s machimoa_review.source_items%rowtype;result jsonb;input jsonb;reason text[];stamp timestamptz;
begin
 if p_request is null or p_episode is null or p_version is null or p_version!~'^[a-f0-9]{64}$' then raise sqlstate 'PT422' using message='review_invalid_input';end if;
 select * into e from machimoa_review.admin_exclusion_episodes where id=p_episode;
 if not found then raise sqlstate 'PT404' using message='review_not_found';end if;
 perform machimoa_review.admin_trash_lock(e.source_item_id,p_revision,p_actor);
 select * into e from machimoa_review.admin_exclusion_episodes where id=p_episode for update;
 select * into s from machimoa_review.source_items where id=e.source_item_id;
 input:=jsonb_build_array('restore',p_episode,p_revision,p_version);
 select * into r from machimoa_review.admin_exclusion_requests where request_id=p_request;
 if found then
   if r.actor<>p_actor or r.input<>input then raise sqlstate 'PT422' using message='review_invalid_input';end if;
   if e.restored_at is null or e.review_completed_at is not null then raise sqlstate 'PT409' using message='review_conflict';end if;
   return r.response;
 end if;
 stamp:=clock_timestamp(); -- AFTER all source/job/candidate/episode lock waits.
 if e.restored_at is not null then raise sqlstate 'PT409' using message='review_already_processed';end if;
 if stamp>=e.expires_at then raise sqlstate 'PT409' using message='trash_expired';end if;
 if e.revision_hash is distinct from p_revision or machimoa_review.admin_trash_version(e.id) is distinct from p_version then raise sqlstate 'PT409' using message='review_conflict';end if;
 if (s.source_id not in ('seoul_reservation','myseoul_program') and s.disposition<>'non_target') or (s.source_id in ('seoul_reservation','myseoul_program') and not exists(select 1 from machimoa_review.source_item_program_facts where source_item_id=s.id and revision_hash=p_revision and manual_excluded)) then raise sqlstate 'PT409' using message='review_conflict';end if;
 update machimoa_review.admin_exclusion_episodes set restored_at=stamp,restored_by=p_actor where id=e.id;
 update machimoa_review.ingest_review_decisions set revoked_at=stamp where id=any(e.decision_ids) and decision='reject' and 'manual_non_target'=any(reason_codes);
 if s.source_id='myseoul_program' then
   update machimoa_review.source_item_program_facts set manual_excluded=false,facts_version=facts_version+1,updated_by=p_actor,updated_at=stamp where source_item_id=s.id and revision_hash=p_revision;
   perform machimoa_review.myseoul_refresh(s.id);
 elsif s.source_id='seoul_reservation' then
   update machimoa_review.source_item_program_facts set manual_excluded=false,facts_version=facts_version+1,updated_by=p_actor,updated_at=stamp where source_item_id=s.id and revision_hash=p_revision;
   perform machimoa_review.program_refresh(s.id);
 else
   -- Restore the actual previous human reasons, without overwriting any facts or reviving candidates.
   select coalesce(array_agg(distinct x),'{}') into reason from jsonb_array_elements(e.prior_jobs) j cross join lateral jsonb_array_elements_text(j->'reason_codes') x
   where j->>'processing_stage'<>'ai_enrichment' and j->>'status' in ('queued','claimed');
   update machimoa_review.source_items set disposition='observe_only' where id=s.id;
   insert into machimoa_review.processing_jobs(source_item_id,revision_hash,processing_stage,status,queued_at,available_at,reason_codes)
   values(s.id,p_revision,'content_review','queued',stamp,stamp,reason||array['restored_review_pending'])
   on conflict(source_item_id,revision_hash,processing_stage) do update set status='queued',completed_at=null,reason_codes=excluded.reason_codes;
 end if;
 insert into machimoa_review.admin_review_events(source_item_id,revision_hash,action,actor,note) values(s.id,p_revision,'restore',p_actor,'휴지통에서 복구 · 사람 사실 재확인 필요');
 result:=jsonb_build_object('episodeId',e.id,'sourceItemId',s.id,'sourceName',s.source_id,
   'item',case when s.source_id='myseoul_program' then public.admin_myseoul_program_detail(s.id) when s.source_id='seoul_reservation' then public.admin_program_detail(s.id) else machimoa_review.admin_review_item('facts',s.id) end);
 insert into machimoa_review.admin_exclusion_requests values(p_request,p_actor,input,e.id,result,stamp);
 return result;
end $function$
;
CREATE OR REPLACE FUNCTION machimoa_review.myseoul_refresh(p_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype; v_result jsonb;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='myseoul_program' for update;
 if not found then raise exception using errcode='PT404',message='myseoul_not_found';end if;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=p_id and revision_hash=s.revision_hash for update;
 if not found or f.schema_version<>'myseoul-program-facts-v1-local' or f.evaluated_profile<>'myseoul-program-v1-local' then
 raise exception using errcode='PT409',message='myseoul_contract_conflict';end if;
 perform 1 from machimoa_review.processing_jobs where source_item_id=p_id order by revision_hash,processing_stage for update;
 -- Preserve active claims; expire only leases that have actually elapsed.
 update machimoa_review.processing_jobs set status='cancelled',completed_at=clock_timestamp()
 where source_item_id=p_id and status='claimed' and claim_lease_until<=clock_timestamp();
 -- Current revision / claim-attempt fences still reject past responses.
 perform 1 from machimoa_review.ingest_sources where source_id=s.source_id for share;
 v_result:=case when f.manual_excluded then jsonb_build_object('decision','out_of_scope','disposition','non_target','scope','excluded','application','unknown',
 'quality','sufficient','public_category',f.facts->>'public_category','reasons',jsonb_build_array('manual_service_scope_excluded'),'ai_status','blocked')
 else machimoa_review.myseoul_evaluate(f.facts,p_now) end;
 v_result:=machimoa_review.myseoul_restored_result(p_id,s.revision_hash,v_result);
 update machimoa_review.source_item_program_facts set result=v_result where source_item_id=p_id and revision_hash=s.revision_hash;
 update machimoa_review.source_items set disposition=v_result->>'disposition' where id=p_id;
 update machimoa_review.processing_jobs set status=case when revision_hash=s.revision_hash and processing_stage='content_review'
 and machimoa_review.myseoul_ai_ready(v_result) then 'completed' else 'cancelled' end,completed_at=clock_timestamp()
 where source_item_id=p_id and status in ('queued','failed') and (revision_hash<>s.revision_hash or
 (processing_stage='content_review' and v_result->>'decision'<>'review_required') or
 (processing_stage='ai_enrichment' and (not machimoa_review.myseoul_ai_ready(v_result) or not exists(select 1 from machimoa_review.ingest_sources where source_id=s.source_id and enabled and permission_status in ('approved_noncommercial','approved_commercial')))) or
 processing_stage not in ('content_review','ai_enrichment'));
 if v_result->>'decision'='review_required' then
 insert into machimoa_review.processing_jobs(source_item_id,revision_hash,processing_stage,status,queued_at,available_at,reason_codes)
 values(p_id,s.revision_hash,'content_review','queued',clock_timestamp(),clock_timestamp(),array(select jsonb_array_elements_text(v_result->'reasons')))
 on conflict(source_item_id,revision_hash,processing_stage) do update set reason_codes=excluded.reason_codes,status='queued',completed_at=null
 where machimoa_review.processing_jobs.status in ('queued','cancelled','failed');end if;
 -- Explicit My consumption only. Claim and completion recheck the current gate.
 if machimoa_review.myseoul_ai_ready(v_result) and exists(select 1 from machimoa_review.ingest_sources where source_id=s.source_id and enabled and permission_status in ('approved_noncommercial','approved_commercial'))
 and not exists(select 1 from machimoa_review.curation_candidates where source='myseoul_program' and source_item_id=s.external_key ) then
 insert into machimoa_review.processing_jobs(source_item_id,revision_hash,processing_stage,status,queued_at,available_at,reason_codes)
 values(p_id,s.revision_hash,'ai_enrichment','queued',clock_timestamp(),clock_timestamp(),'{}')
 on conflict(source_item_id,revision_hash,processing_stage) do update set status='queued',completed_at=null
 where machimoa_review.processing_jobs.status='cancelled';
 end if;
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_myseoul_program_detail(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype; jobs jsonb; permission jsonb; history jsonb; editable text[];
 result jsonb;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='myseoul_program';
 if not found then raise exception using errcode='PT404',message='myseoul_not_found';end if;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=p_id and revision_hash=s.revision_hash;
 if not found or f.schema_version<>'myseoul-program-facts-v1-local' or f.evaluated_profile<>'myseoul-program-v1-local' then
 raise exception using errcode='PT409',message='myseoul_contract_conflict';end if;
 -- Current-time read gate without writes. Stored review/result remain audit state.
 result:=case when f.manual_excluded then f.result else machimoa_review.myseoul_evaluate(f.facts,statement_timestamp()) end;
 result:=machimoa_review.myseoul_restored_result(p_id,s.revision_hash,result);
 select coalesce(jsonb_agg(jsonb_build_object('revision',revision_hash,'stage',processing_stage,'status',status,'reasons',reason_codes) order by revision_hash,processing_stage),'[]')
 into jobs from machimoa_review.processing_jobs where source_item_id=p_id;
 select jsonb_build_object('enabled',enabled,'permission',permission_status) into permission from machimoa_review.ingest_sources where source_id=s.source_id;
 select coalesce(array_agg(distinct field order by field),'{}') into editable
 from jsonb_array_elements_text(result->'reasons') reason cross join lateral unnest(machimoa_review.myseoul_reason_fields(reason)) field;
 select coalesce(jsonb_agg(jsonb_build_object('action',action,'actor',actor,'at',occurred_at,'note',note,'fields',changed_fields) order by id desc),'[]') into history
 from (select * from machimoa_review.admin_review_events where source_item_id=p_id order by id desc limit 25) e;
 return jsonb_build_object('id',p_id,'revision',s.revision_hash,'version',encode(sha256(convert_to(jsonb_build_array(s.revision_hash,f.facts_version,f.facts,jobs,permission)::text,'UTF8')),'hex'),
 'restoredReviewPending',machimoa_review.admin_trash_pending(p_id,s.revision_hash),'schema',f.schema_version,'profile',f.evaluated_profile,'factsVersion',f.facts_version,
 'source',jsonb_build_object('name',s.source_id,'title',s.min_fields->>'title','url',s.normalized_payload->>'official_url','body',s.normalized_payload->>'description'),
 'facts',f.facts,'observedFacts',f.observed_facts,'result',result,'editableFields',to_jsonb(editable),
 'status',case when f.manual_excluded or result->>'decision'='out_of_scope' then 'excluded' when result->>'decision'='review_required' then 'open' else 'resolved' end,
 'aiStatus',case when not machimoa_review.myseoul_ai_ready(result) or not (permission->>'enabled')::boolean or permission->>'permission' not in ('approved_noncommercial','approved_commercial') then 'blocked'
 else coalesce((select status from machimoa_review.processing_jobs where source_item_id=p_id and revision_hash=s.revision_hash and processing_stage='ai_enrichment'),'blocked') end,'history',history);
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_myseoul_program_save_v2(p_id uuid, p_revision text, p_version text, p_patch jsonb, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
<<myseoul_save>>
declare item jsonb; f jsonb; candidate jsonb; r text; k text; axis text; v text; result jsonb;
 changed text[]:='{}'; resolved text[]:='{}'; submitted text[]; before_patch jsonb:='{}'; after_patch jsonb:='{}'; event_id bigint;
begin
 if p_patch is null or jsonb_typeof(p_patch)<>'object' or (p_patch='{}'::jsonb and not machimoa_review.admin_trash_pending(p_id,p_revision)) or octet_length(p_patch::text)>200000 then
 raise exception using errcode='PT422',message='invalid_myseoul_command';end if;
 item:=machimoa_review.myseoul_admin_lock(p_id,p_revision,p_version,p_actor);
 f:=item->'facts';
 submitted:=array(select jsonb_object_keys(p_patch));
 foreach k in array submitted loop
 if not (item->'editableFields') ? k or k='activity_evidence' then
 raise exception using errcode='PT422',message='myseoul_field_read_only';end if;
 before_patch:=before_patch||jsonb_build_object(k,f->k);
 if k='periods' then
 if jsonb_typeof(p_patch->k)<>'object' or p_patch->k='{}'::jsonb or
 exists(select 1 from jsonb_object_keys(p_patch->k) a where a not in ('application','operation')) then
 raise exception using errcode='PT422',message='invalid_myseoul_periods';end if;
 for axis in select jsonb_object_keys(p_patch->'periods') loop
 if not exists(select 1 from jsonb_array_elements_text(item->'result'->'reasons') q(reason)
 where q.reason in (axis||'_period_unknown','source_fact_conflict:'||axis,'source_change_conflict:'||axis,
 'source_change_conflict:periods','application_state_unknown','source_fact_conflict:status')) then
 raise exception using errcode='PT422',message='myseoul_period_axis_read_only';end if;end loop;
 f:=jsonb_set(f,'{periods}',(f->'periods')||(p_patch->'periods'));
 else f:=jsonb_set(f,array[k],p_patch->k);end if;
 if f->k is distinct from item->'facts'->k then changed:=array_append(changed,k);end if;
 after_patch:=after_patch||jsonb_build_object(k,f->k);
 end loop;

 -- Reuse saved source evidence, never manufacture a source quote from a choice.
 -- The original observedFacts/evidence/conflicts remain unchanged.
 if submitted && array['delivery_mode','venue','activity_region'] then
 for v in select e->>'value' from jsonb_array_elements(item->'facts'->'evidence') e
 where e->>'field' in ('mode','venue') union
 select line from regexp_split_to_table(item->'source'->>'body',E'\n') line
 where btrim(f->>'venue')<>'' and position(f->>'venue' in line)>0 loop
 if char_length(v) between 1 and 4000 and not (f->'activity_evidence') ? v then
 f:=jsonb_set(f,'{activity_evidence}',f->'activity_evidence'||jsonb_build_array(v));end if;
 end loop;end if;
 perform machimoa_review.myseoul_validate(f);
 -- Insert the server audit in this same transaction before scoped evaluation.
 -- Only a complete, valid three-field submission can confirm a venue.
 insert into machimoa_review.admin_review_events(source_item_id,revision_hash,action,actor,note,changed_fields)
 values(p_id,p_revision,'save_facts',p_actor,'사실 확인 저장 · 시스템 처리 기록',changed) returning id into event_id;
 insert into machimoa_review.myseoul_fact_edits(event_id,before_patch,after_patch,activity_confirmed)
 values(event_id,before_patch,after_patch,
 submitted @> array['delivery_mode','activity_region','venue'] and
 f->>'delivery_mode' in ('offline','mixed') and f->>'activity_region'='capital' and btrim(f->>'venue')<>'');


 -- Submitted fields are a scoped confirmation, including an unchanged value.
 -- No client resolve list; period axes and fee components stay independent.
 for r in select jsonb_array_elements_text(item->'result'->'reasons') loop
 if not submitted && machimoa_review.myseoul_reason_fields(r) then continue;end if;
 axis:=case when r in ('application_period_unknown','source_fact_conflict:application','source_change_conflict:application') then 'application'
 when r in ('operation_period_unknown','source_fact_conflict:operation','source_change_conflict:operation') then 'operation' end;
 if axis is not null and not coalesce((p_patch->'periods') ? axis,false) then continue;end if;
 if r='source_fact_conflict:mode' and not p_patch ? 'delivery_mode' or
 r='source_fact_conflict:venue' and not p_patch ? 'venue' then continue;end if;
 if r='nationality_or_visa_unresolved' and char_length(btrim(f->>'qualification_note'))<10 then continue;end if;
 if r='category_unresolved' and char_length(btrim(f->>'purpose'))<10 then continue;end if;
 if r='fee_components_unresolved' and exists(select 1 from jsonb_array_elements(f->'fees') fee
 where fee->>'component'='extra_fee' and exists(select 1 from jsonb_array_elements_text(fee->'evidence') value
 where (value ~ '수강료' and value ~ '입장료') or (value ~ '재료비' and value ~ '입장료') or (value ~ '수강료' and value ~ '재료비'))) then continue;end if;
 candidate:=jsonb_set(f,'{issues}',coalesce((select jsonb_agg(value) from jsonb_array_elements(f->'issues') where value->>'code'<>r),'[]'::jsonb));
 result:=machimoa_review.myseoul_evaluate(candidate,clock_timestamp());
 if not (result->'reasons') ? r then
 f:=candidate;resolved:=array_append(resolved,r);end if;
 end loop;
 if cardinality(changed)=0 and cardinality(resolved)=0 and not machimoa_review.admin_trash_pending(p_id,p_revision) then
 raise exception using errcode='PT422',message='myseoul_no_resolved_fact';end if;
 if f->'activity_evidence' is distinct from item->'facts'->'activity_evidence' then
 before_patch:=before_patch||jsonb_build_object('activity_evidence',item->'facts'->'activity_evidence');
 after_patch:=after_patch||jsonb_build_object('activity_evidence',f->'activity_evidence');end if;
 update machimoa_review.source_item_program_facts set facts=f,facts_version=facts_version+1,updated_by=p_actor,updated_at=clock_timestamp()
 where source_item_id=p_id and revision_hash=p_revision;
 update machimoa_review.admin_review_events
 set changed_fields=changed||array(select 'resolved:'||q.code from unnest(resolved) q(code)) where id=event_id;
 update machimoa_review.myseoul_fact_edits x
 set before_patch=myseoul_save.before_patch,after_patch=myseoul_save.after_patch
 where x.event_id=myseoul_save.event_id;
 update machimoa_review.admin_exclusion_episodes set review_completed_at=clock_timestamp() where source_item_id=p_id and revision_hash=p_revision and restored_at is not null and review_completed_at is null;
 perform machimoa_review.myseoul_refresh(p_id);
 return public.admin_myseoul_program_detail(p_id);
end $function$
;
CREATE OR REPLACE FUNCTION machimoa_review.myseoul_ai_preparation_check(p_id uuid, p_revision text, p_version bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype; allowed boolean;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='myseoul_program' for update;
 if not found or s.revision_hash is distinct from p_revision then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=s.id and revision_hash=p_revision for update;
 if not found or f.facts_version is distinct from p_version or
 f.schema_version<>'myseoul-program-facts-v1-local' or f.evaluated_profile<>'myseoul-program-v1-local' then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 perform 1 from machimoa_review.processing_jobs where source_item_id=s.id order by revision_hash,processing_stage for update;
 select enabled and permission_status in ('approved_noncommercial','approved_commercial') into allowed
 from machimoa_review.ingest_sources where source_id=s.source_id for share;
 if not coalesce(allowed,false) or f.manual_excluded or machimoa_review.admin_trash_pending(p_id,p_revision) or
 not machimoa_review.myseoul_ai_ready(machimoa_review.myseoul_evaluate(f.facts,clock_timestamp())) or
 f.facts->>'public_category' not in ('program','event') or
 exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=p_revision
 and processing_stage<>'ai_enrichment' and status in ('queued','claimed')) then
  raise exception using errcode='PT409',message='program_ai_unavailable';end if;
end $function$
;
CREATE OR REPLACE FUNCTION machimoa_review.myseoul_publication_check(p_id uuid, p_revision text, p_version bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype; allowed boolean;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='myseoul_program' for update;
 if not found or s.revision_hash is distinct from p_revision then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=s.id and revision_hash=p_revision for update;
 if not found or f.facts_version is distinct from p_version or
 f.schema_version<>'myseoul-program-facts-v1-local' or f.evaluated_profile<>'myseoul-program-v1-local' then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 perform 1 from machimoa_review.processing_jobs where source_item_id=s.id order by revision_hash,processing_stage for update;
 select enabled and permission_status in ('approved_noncommercial','approved_commercial') into allowed
 from machimoa_review.ingest_sources where source_id=s.source_id for share;
 if not coalesce(allowed,false) or f.manual_excluded or machimoa_review.admin_trash_pending(p_id,p_revision) or
 not machimoa_review.publication_temporal_ready(machimoa_review.myseoul_evaluate(f.facts,clock_timestamp())) or
 f.facts->>'public_category' not in ('program','event') or
 exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=p_revision
 and processing_stage<>'ai_enrichment' and status in ('queued','claimed')) then
  raise exception using errcode='PT409',message='program_ai_unavailable';end if;
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_myseoul_program_exclude(p_id uuid,p_revision text,p_version text,p_note text,p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
begin
 if not exists(select 1 from machimoa_review.source_items where id=p_id and source_id='myseoul_program') then raise sqlstate 'PT404' using message='myseoul_not_found';end if;
 return public.admin_review_exclude_reason(p_id,p_revision,p_version,'custom',p_note,p_actor,gen_random_uuid())->'item';
end $function$;
;

revoke all on function machimoa_review.myseoul_restored_result(uuid,text,jsonb),machimoa_review.admin_myseoul_exclude_before_trash(uuid,text,text,text,uuid) from public,anon,authenticated,service_role;
update machimoa_review.admin_operations_trash_backup set installed=pg_get_functiondef(to_regprocedure(name));
insert into machimoa_review.admin_operations_trash_backup(name,definition,installed) values
 ('machimoa_review.myseoul_restored_result(uuid,text,jsonb)',null,pg_get_functiondef('machimoa_review.myseoul_restored_result(uuid,text,jsonb)'::regprocedure)),
 ('machimoa_review.admin_myseoul_exclude_before_trash(uuid,text,text,text,uuid)',null,pg_get_functiondef('machimoa_review.admin_myseoul_exclude_before_trash(uuid,text,text,text,uuid)'::regprocedure));
notify pgrst,'reload schema';
commit;
