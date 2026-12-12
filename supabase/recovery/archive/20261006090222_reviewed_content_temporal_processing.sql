-- Reviewed-content processing policy only. Evaluators, dates, status,
-- observations, snapshots, source permissions and new-discovery filters stay intact.
begin;
do $preflight$
declare r record; actual text;
begin
 if current_user<>'postgres' then raise exception 'postgres_required';end if;
 for r in select * from (values
('machimoa_review.publication_temporal_ready(jsonb)','4657b8f61ebfb4460adfed12c8b13380948dfac22bdfed56ed558ef49a0df6cd'),
('machimoa_review.myseoul_ai_ready(jsonb)','8a221e6d0e288408ba886b064c58a77aea3fe8da245206cd123b704e28cd84b3'),
('machimoa_review.program_ai_check(uuid,text,bigint)','fdb6a3b68432522995ceedc747dc8c8a4d89464af88d56aa3bf1041413dde062'),
('machimoa_review.program_refresh(uuid,timestamptz)','5d568305c01b3f975a2b133171747a86aa16a8f438430f883c1eba619cf5a77a'),
('machimoa_review.program_publication_check(uuid,text,bigint)','a8d120ea54f55695b943ae7b8dc4f3f2c460bbea8fbcf2d9c4d3b09b4e427874'),
('machimoa_review.program_candidate_info(uuid)','a260d566f08deeeba7c3c73f9c11a05272f88f02d3a9ad2a69b481d53f0e48c0'),
('machimoa_review.program_candidate_info_before_myseoul_changes(uuid)','d4970f03e9677fe4bedacd8592e12eedfc1886a25b7f36f43d1c46c6a282fb6a'),
('machimoa_review.myseoul_ai_preparation_check(uuid,text,bigint)','64fabc5765bd3dac20f7f08eb19c09c0c5f7c64039cca2963ee576badc51498d'),
('machimoa_review.myseoul_evaluate(jsonb,timestamptz)','38c9f663f0838ea7c7441ce468e417fb26d64aa2373cf811f06f80cb6bffa928'),
('machimoa_review.program_evaluate(jsonb,timestamptz)','b0af88e39a12eda491b248bc44ef7581eedf8baae804d84b602a90bc6f08ed9c'),
('machimoa_review.program_candidate_guard(uuid)','5060c019ae25b26f73ca05ee087b7c5cfd11cb5005f10fae1ca0537868514c90'),
('machimoa_review.myseoul_refresh(uuid,timestamptz)','8ed99925edc57e2a56656a3054e557af8081178ddd185ec6f5b0a6704089c48f')) x(name,expected) loop
 select encode(sha256(convert_to(replace(pg_get_functiondef(to_regprocedure(r.name)),chr(13),''),'UTF8')),'hex') into actual;
 if actual is distinct from r.expected then raise exception 'reviewed_temporal_predecessor_changed: %',r.name;end if;
 end loop;
end $preflight$;
create table machimoa_review.reviewed_temporal_backup(name text primary key,definition text not null,installed text not null,installed_at timestamptz not null default transaction_timestamp());
alter table machimoa_review.reviewed_temporal_backup enable row level security;
revoke all on machimoa_review.reviewed_temporal_backup from public,anon,authenticated,service_role;
insert into machimoa_review.reviewed_temporal_backup(name,definition,installed)
select name,pg_get_functiondef(to_regprocedure(name)),pg_get_functiondef(to_regprocedure(name)) from unnest(array[
'machimoa_review.publication_temporal_ready(jsonb)','machimoa_review.myseoul_ai_ready(jsonb)','machimoa_review.program_ai_check(uuid,text,bigint)','machimoa_review.program_refresh(uuid,timestamptz)','machimoa_review.program_publication_check(uuid,text,bigint)','machimoa_review.program_candidate_info(uuid)','machimoa_review.program_candidate_info_before_myseoul_changes(uuid)']) names(name);
-- Temporal readiness is evaluated AFTER the adapter's substantive facts gate.
-- Future adapters may normalize to this decision/reasons contract; an unknown
-- reason or review_required/out_of_scope decision is never made eligible.
CREATE OR REPLACE FUNCTION machimoa_review.publication_temporal_ready(r jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
 SELECT CASE WHEN jsonb_typeof(r->'reasons') IS DISTINCT FROM 'array' THEN false
 WHEN r->>'decision'='in_scope' THEN r->'reasons'='[]'::jsonb
 WHEN r->>'decision'='not_currently_available' THEN
 jsonb_array_length(r->'reasons')>0 AND NOT EXISTS (
 SELECT 1 FROM jsonb_array_elements(r->'reasons') reason
 WHERE jsonb_typeof(reason)<>'string' OR reason #>> '{}' NOT IN
 ('application_not_started','application_closed','operation_ended',
  'not_currently_accepting','program_ended'))
 ELSE false END
$function$;

;
CREATE OR REPLACE FUNCTION machimoa_review.myseoul_ai_ready(r jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
 SELECT coalesce(r->>'scope'='included' AND r->>'quality'='sufficient'
 AND r->>'public_category' IN ('program','event')
 AND r->>'application' IN ('open','not_started','closed','ended')
 AND machimoa_review.publication_temporal_ready(r),false)
$function$;

;
CREATE OR REPLACE FUNCTION machimoa_review.program_ai_check(p_id uuid, p_revision text, p_version bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype; allowed boolean;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='seoul_reservation' for update;
 if not found or s.revision_hash is distinct from p_revision then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 select enabled and permission_status in ('approved_noncommercial','approved_commercial') into allowed
 from machimoa_review.ingest_sources where source_id=s.source_id for share;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=s.id and revision_hash=p_revision for update;
 if not found or f.facts_version is distinct from p_version or
 f.schema_version<>'program-scope-v1-local' or f.evaluated_profile<>'program_capital_v1_local' then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 if not coalesce(allowed,false) or f.manual_excluded or machimoa_review.admin_trash_pending(p_id,p_revision) or
 not machimoa_review.publication_temporal_ready(machimoa_review.program_evaluate(f.facts,clock_timestamp())) or
 s.normalized_payload->'provider_fields'->>'MAXCLASSNM' is distinct from '문화체험' or
 exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=p_revision
 and processing_stage<>'ai_enrichment' and status in ('queued','claimed')) then
  raise exception using errcode='PT409',message='program_ai_unavailable';end if;
end $function$

;
CREATE OR REPLACE FUNCTION machimoa_review.program_refresh(p_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype;
 v_result jsonb; stage text; reason text[]; allowed boolean;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='seoul_reservation' for update;
 if not found then raise exception using errcode='PT404',message='program_not_found';end if;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=p_id and revision_hash=s.revision_hash for update;
 if not found then raise exception using errcode='PT404',message='program_facts_not_found';end if;
 perform 1 from machimoa_review.processing_jobs where source_item_id=p_id order by revision_hash,processing_stage for update;
 if exists(select 1 from machimoa_review.processing_jobs where source_item_id=p_id and status='claimed') then
   raise exception using errcode='PT409',message='program_processing_active';end if;
 select enabled and permission_status in ('approved_noncommercial','approved_commercial') into allowed
 from machimoa_review.ingest_sources where source_id=s.source_id for share;
 v_result:=case when f.manual_excluded then jsonb_build_object('decision','out_of_scope','disposition','non_target','reasons',jsonb_build_array('manual_service_scope_excluded'))
 else machimoa_review.program_evaluate(f.facts,p_now) end;
 if not f.manual_excluded and machimoa_review.admin_trash_pending(p_id,s.revision_hash) then
   v_result:=v_result||jsonb_build_object('decision','review_required','disposition','observe_only',
     'reasons',coalesce(v_result->'reasons','[]'::jsonb)||jsonb_build_array('restored_review_pending'));
 end if;
 update machimoa_review.source_item_program_facts set result=v_result where source_item_id=p_id and revision_hash=s.revision_hash;
 update machimoa_review.source_items set disposition=v_result->>'disposition' where id=p_id;
 -- Old revisions cannot remain queued. Completed jobs are never resurrected.
 update machimoa_review.processing_jobs set status='cancelled',completed_at=clock_timestamp()
 where source_item_id=p_id and revision_hash<>s.revision_hash and status in ('queued','failed');
 stage:=case when v_result->>'decision'='review_required' then 'content_review'
             when machimoa_review.publication_temporal_ready(v_result) and allowed then 'ai_enrichment' else null end;
 update machimoa_review.processing_jobs set status=case when processing_stage='content_review' and machimoa_review.publication_temporal_ready(v_result) then 'completed' else 'cancelled' end,
 completed_at=clock_timestamp(),reason_codes=case when processing_stage='content_review' then '{}'::text[] else reason_codes end
 where source_item_id=p_id and revision_hash=s.revision_hash and status in ('queued','failed') and processing_stage is distinct from stage;
 if stage is not null then
   reason:=case when stage='content_review' then array(select jsonb_array_elements_text(v_result->'reasons')) else '{}'::text[] end;
   insert into machimoa_review.processing_jobs(source_item_id,revision_hash,processing_stage,status,queued_at,available_at,reason_codes)
   values(p_id,s.revision_hash,stage,'queued',clock_timestamp(),clock_timestamp(),reason)
   on conflict(source_item_id,revision_hash,processing_stage) do update
   set reason_codes=excluded.reason_codes,status='queued',completed_at=null
   where machimoa_review.processing_jobs.status in ('queued','cancelled','failed');
 end if;
end $function$

;
CREATE OR REPLACE FUNCTION machimoa_review.program_publication_check(p_id uuid, p_revision text, p_version bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s machimoa_review.source_items%rowtype; f machimoa_review.source_item_program_facts%rowtype; allowed boolean;
begin
 select * into s from machimoa_review.source_items where id=p_id and source_id='seoul_reservation' for update;
 if not found or s.revision_hash is distinct from p_revision then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 select enabled and permission_status in ('approved_noncommercial','approved_commercial') into allowed
 from machimoa_review.ingest_sources where source_id=s.source_id for share;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=s.id and revision_hash=p_revision for update;
 if not found or f.facts_version is distinct from p_version or
 f.schema_version<>'program-scope-v1-local' or f.evaluated_profile<>'program_capital_v1_local' then
  raise exception using errcode='PT409',message='program_ai_stale';end if;
 if not coalesce(allowed,false) or f.manual_excluded or machimoa_review.admin_trash_pending(p_id,p_revision) or
 not machimoa_review.publication_temporal_ready(machimoa_review.program_evaluate(f.facts,clock_timestamp())) or
 s.normalized_payload->'provider_fields'->>'MAXCLASSNM' is distinct from '문화체험' or
 exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=p_revision
 and processing_stage<>'ai_enrichment' and status in ('queued','claimed')) then
  raise exception using errcode='PT409',message='program_ai_unavailable';end if;
end $function$

;
CREATE OR REPLACE FUNCTION machimoa_review.program_candidate_info(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m machimoa_review.program_candidate_inputs%rowtype;s machimoa_review.source_items%rowtype;f machimoa_review.source_item_program_facts%rowtype;src machimoa_review.ingest_sources%rowtype;
 changed boolean;checked boolean;fields jsonb;r jsonb;
begin
 select * into m from machimoa_review.program_candidate_inputs where candidate_id=p_id;
 select * into s from machimoa_review.source_items where id=m.source_item_id;
 if s.source_id is distinct from 'myseoul_program' then return machimoa_review.program_candidate_info_before_myseoul_changes(p_id);end if;
 select * into f from machimoa_review.source_item_program_facts where source_item_id=s.id and revision_hash=s.revision_hash;
 select * into src from machimoa_review.ingest_sources where source_id=s.source_id;
 changed:=m.revision_hash is distinct from s.revision_hash or m.facts_version is distinct from f.facts_version;
 checked:=machimoa_review.myseoul_review_matches(p_id);
 select coalesce(jsonb_agg(label order by label),'[]') into fields from (values
 ('title','제목'),('description','설명'),('target','대상'),('conditions','참여 조건'),('language','진행 언어'),('venue','장소'),('delivery_mode','진행 방식'),('fees','비용'),('periods','신청·진행 일정'),('session_evidence','회차·시간'),('meeting_evidence','집결 안내'),('application_methods','신청 방법'),('application_links','신청 링크'),('source_status','모집 상태'),('public_category','공개 분류'),('residence','거주 조건'),('age','연령'),('companion','동반 조건')) v(key,label)
 where case when key='title' then (select pf.source_snapshot->'min_fields'->>'title' from machimoa_review.source_item_program_facts pf where pf.source_item_id=m.source_item_id and pf.revision_hash=m.revision_hash) is distinct from s.min_fields->>'title'
 else m.input_facts->key is distinct from f.facts->key end;
 r:=machimoa_review.myseoul_evaluate(f.facts,statement_timestamp());
 return jsonb_build_object('inputFactsVersion',m.facts_version,'currentFactsVersion',f.facts_version,'inputChanged',changed,
 'changeReviewed',checked,'changedFields',fields,'comparisonAvailable',m.input_facts is not null,
 'canPublish',(not changed or checked) and f.schema_version='myseoul-program-facts-v1-local' and f.evaluated_profile='myseoul-program-v1-local'
 and not f.manual_excluded and not machimoa_review.admin_trash_pending(s.id,s.revision_hash) and src.enabled and src.permission_status in ('approved_noncommercial','approved_commercial') and machimoa_review.publication_temporal_ready(r)
 and not exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and processing_stage<>'ai_enrichment' and revision_hash=s.revision_hash and status in ('queued','claimed')),
 'applicationPeriod',coalesce((select string_agg(value->>'raw',' / ') from jsonb_array_elements(f.facts->'periods'->'application')),'공식 안내 확인'),
 'operatingPeriod',coalesce((select string_agg(value->>'raw',' / ') from jsonb_array_elements(f.facts->'periods'->'operation')),'공식 안내 확인'));
end $function$

;
CREATE OR REPLACE FUNCTION machimoa_review.program_candidate_info_before_myseoul_changes(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select jsonb_build_object('inputFactsVersion',m.facts_version,'currentFactsVersion',f.facts_version,
 'inputChanged',m.facts_version<>f.facts_version,
 'canPublish',m.facts_version=f.facts_version and not f.manual_excluded and not machimoa_review.admin_trash_pending(s.id,s.revision_hash) and src.enabled and
 src.permission_status in ('approved_noncommercial','approved_commercial') and
 (s.source_id<>'myseoul_program' or not exists(select 1 from machimoa_review.processing_jobs
 where source_item_id=s.id and revision_hash=s.revision_hash and processing_stage<>'ai_enrichment' and status in ('queued','claimed'))) and
 machimoa_review.publication_temporal_ready(case when s.source_id='myseoul_program' then machimoa_review.myseoul_evaluate(f.facts,statement_timestamp()) else machimoa_review.program_evaluate(f.facts,statement_timestamp()) end)
    and s.source_id='seoul_reservation' and f.schema_version='program-scope-v1-local' and f.evaluated_profile='program_capital_v1_local'
    and s.normalized_payload->'provider_fields'->>'MAXCLASSNM'='문화체험'
    and not exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=s.revision_hash and processing_stage<>'ai_enrichment' and status in ('queued','claimed')),
 'applicationPeriod',case when s.source_id='myseoul_program' then coalesce((select string_agg(value->>'raw',' / ') from jsonb_array_elements(m.input_facts->'periods'->'application')),'공식 안내 확인') else concat(m.input_facts->'periods'->'RCPTBGNDT'->>'value',' ~ ',m.input_facts->'periods'->'RCPTENDDT'->>'value') end,
 'operatingPeriod',case when s.source_id='myseoul_program' then coalesce((select string_agg(value->>'raw',' / ') from jsonb_array_elements(m.input_facts->'periods'->'operation')),'공식 안내 확인') else concat(m.input_facts->'periods'->'SVCOPNBGNDT'->>'value',' ~ ',m.input_facts->'periods'->'SVCOPNENDDT'->>'value') end)
 from machimoa_review.program_candidate_inputs m join machimoa_review.source_item_program_facts f
 on f.source_item_id=m.source_item_id and f.revision_hash=m.revision_hash
 join machimoa_review.source_items s on s.id=f.source_item_id and s.revision_hash=f.revision_hash
 join machimoa_review.ingest_sources src on src.source_id=s.source_id where m.candidate_id=p_id;
$function$

;
update machimoa_review.reviewed_temporal_backup set installed=pg_get_functiondef(to_regprocedure(name));
notify pgrst,'reload schema';
commit;
