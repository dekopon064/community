-- LOCAL ONLY. My AI preparation admits verified not-started applications.
-- Existing publication checks, other sources, source permissions and rows stay intact.
begin;
do $preflight$
declare r record; actual text;
begin
 if current_user<>'postgres' then raise exception 'postgres_required';end if;
 for r in select * from (values
('machimoa_review.myseoul_refresh(uuid,timestamptz)','e87032a6a78eff32ae7fc53789253fbf73dec619f71d55deb6c4cd5363708ebe'),
('public.claim_myseoul_program_ai(uuid,text,text,integer)','612d3751a1674959ba47acf6caf8982c515845eb5d75a156a6290b4c68d182af'),
('public.finish_myseoul_program_ai(uuid,text,bigint,timestamptz,timestamptz,text,jsonb)','62938254ce3ece54a0c7e99c4ee3059a98a4c34dc4bd2d1f94b41a9e32486d4d'),
('public.admin_myseoul_program_detail(uuid)','a3d2482a0bdea4c58549e92d2ab74c7816c64882240b7ce2cb8a20b38b494eba'),
('machimoa_review.myseoul_ai_check(uuid,text,bigint)','fb44f8eae1f15ab3e42cb50b1d2bfd141f34d27608dedfc8682f99f5fc7e5d30')) x(name,expected) loop
 select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') into actual
 from pg_proc where oid=to_regprocedure(r.name);
 if actual is distinct from r.expected then raise exception 'myseoul_ai_preparation_predecessor_changed: %',r.name;end if;
 end loop;
end $preflight$;
create table machimoa_review.myseoul_ai_preparation_backup(name text primary key,definition text,installed text not null);
alter table machimoa_review.myseoul_ai_preparation_backup enable row level security;
revoke all on machimoa_review.myseoul_ai_preparation_backup from public,anon,authenticated,service_role;
insert into machimoa_review.myseoul_ai_preparation_backup(name,definition,installed)
select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),pg_get_functiondef(p.oid),pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid in (
'machimoa_review.myseoul_refresh(uuid,timestamptz)'::regprocedure,
'public.claim_myseoul_program_ai(uuid,text,text,integer)'::regprocedure,
'public.finish_myseoul_program_ai(uuid,text,bigint,timestamptz,timestamptz,text,jsonb)'::regprocedure,
'public.admin_myseoul_program_detail(uuid)'::regprocedure);
create function machimoa_review.myseoul_ai_ready(r jsonb) returns boolean
language sql immutable set search_path='' as $$
select coalesce(r->>'scope'='included' and r->>'quality'='sufficient'
 and r->>'public_category' in ('program','event') and (
  (r->>'application'='open' and r->>'decision'='in_scope' and r->'reasons'='[]'::jsonb)
  or (r->>'application'='not_started' and r->>'decision'='not_currently_available'
      and r->'reasons'='["application_not_started"]'::jsonb)),false)
$$;
create function machimoa_review.myseoul_ai_preparation_check(p_id uuid,p_revision text,p_version bigint) returns void
language plpgsql security definer set search_path='' as $$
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
 if not coalesce(allowed,false) or f.manual_excluded or
 not machimoa_review.myseoul_ai_ready(machimoa_review.myseoul_evaluate(f.facts,clock_timestamp())) or
 f.facts->>'public_category' not in ('program','event') or
 exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=p_revision
 and processing_stage<>'ai_enrichment' and status in ('queued','claimed')) then
  raise exception using errcode='PT409',message='program_ai_unavailable';end if;
end $$;
revoke all on function machimoa_review.myseoul_ai_ready(jsonb),machimoa_review.myseoul_ai_preparation_check(uuid,text,bigint) from public,anon,authenticated,service_role;
-- AI claim/completion use the additional temporal allowance. Publication keeps
-- calling the original myseoul_ai_check, which requires currently open facts.
do $install$
declare r record; d text; before text;
begin
 for r in select * from machimoa_review.myseoul_ai_preparation_backup loop
 d:=r.definition;before:=d;
 if r.name like 'machimoa_review.myseoul_refresh(%' then
 d:=replace(d,'v_result->>''decision''=''in_scope''','machimoa_review.myseoul_ai_ready(v_result)');
 d:=replace(d,'v_result->>''decision''<>''in_scope''','not machimoa_review.myseoul_ai_ready(v_result)');
 elsif r.name like 'public.admin_myseoul_program_detail(%' then
 d:=replace(d,'result->>''decision''<>''in_scope''','not machimoa_review.myseoul_ai_ready(result)');
 else
 d:=replace(d,'machimoa_review.myseoul_ai_check(','machimoa_review.myseoul_ai_preparation_check(');
 end if;
 if before=d then raise exception 'myseoul_ai_preparation_anchor_missing: %',r.name;end if;
 execute d;
 update machimoa_review.myseoul_ai_preparation_backup set installed=pg_get_functiondef(to_regprocedure(r.name)) where name=r.name;
 end loop;
end $install$;
-- Track new helper definitions too: rollback must not discard later changes.
insert into machimoa_review.myseoul_ai_preparation_backup(name,definition,installed)
select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),null,pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where p.oid in ('machimoa_review.myseoul_ai_ready(jsonb)'::regprocedure,
 'machimoa_review.myseoul_ai_preparation_check(uuid,text,bigint)'::regprocedure);
notify pgrst,'reload schema';
commit;
