-- Local implementation: publication may precede application opening.
-- Temporal evaluation, AI eligibility, facts, snapshots and public rows are unchanged.
begin;

-- Exact predecessor hashes are checked before touching any function.
do $preflight$
declare r record; actual text;
begin
 if current_user<>'postgres' then raise exception 'postgres_required';end if;
 for r in select * from (values
 ('machimoa_review.myseoul_ai_check(uuid,text,bigint)','fb44f8eae1f15ab3e42cb50b1d2bfd141f34d27608dedfc8682f99f5fc7e5d30'),
 ('machimoa_review.program_ai_check(uuid,text,bigint)','0ba93ec7990a070b4a89048259500527e03e02052699794d45d365be3f683041'),
 ('machimoa_review.program_candidate_guard_before_myseoul_changes(uuid)','54022e6c7b25b993edb1aab39de09d0d664c77a7dc78a72d38a4381150c0239f'),
 ('machimoa_review.program_candidate_guard(uuid)','2fb2e5d17414c33a0c2229e14ac87b272baa9d24e17023644add3d96e917184e'),
 ('machimoa_review.program_candidate_info_before_myseoul_changes(uuid)','327f7a396ae926bdc1c3c300c8c49ab77a71dd2c2af9e32550fbf84f44470e02'),
 ('machimoa_review.program_candidate_info(uuid)','176cf7848479183f8ba8b1f7894f9d25c19f149fe5917ea2587c3817184746c2')
 ) x(name,expected) loop
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') into actual
  from pg_proc where oid=to_regprocedure(r.name);
  if actual is distinct from r.expected then raise exception 'publication_predecessor_changed: %',r.name;end if;
 end loop;
end $preflight$;

create table machimoa_review.pre_application_publish_backup(name text primary key,definition text,installed text not null);
alter table machimoa_review.pre_application_publish_backup enable row level security;
revoke all on machimoa_review.pre_application_publish_backup from public,anon,authenticated,service_role;
insert into machimoa_review.pre_application_publish_backup(name,definition,installed)
select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),pg_get_functiondef(p.oid),pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid in (
 'machimoa_review.program_candidate_info(uuid)'::regprocedure,
 'machimoa_review.program_candidate_guard(uuid)'::regprocedure,
 'machimoa_review.program_candidate_info_before_myseoul_changes(uuid)'::regprocedure,
 'machimoa_review.program_candidate_guard_before_myseoul_changes(uuid)'::regprocedure);

-- Reusable publication-only temporal policy. Adapters must first evaluate their
-- own schema, service scope and fact sufficiency. Only a sole, established
-- application_not_started reason is eligible; unknown/new reasons fail closed.
-- Future adapters normalize their evaluation to this decision/reasons contract;
-- this does not register a source or bypass its permissions/version checks.
create function machimoa_review.publication_temporal_ready(r jsonb) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(
  (r->>'decision'='in_scope' and r->'reasons'='[]'::jsonb) or
  (r->>'decision'='not_currently_available' and r->'reasons'='["application_not_started"]'::jsonb),false)
$$;

-- Copy the existing source-specific lock/schema/permission checks, changing
-- only publication's temporal gate. AI checks and all their callers stay intact.
do $checks$
declare source_name text; original text; d text; needle text; replacement text;
begin
 foreach source_name in array array['myseoul','program'] loop
  original:=pg_get_functiondef(to_regprocedure('machimoa_review.'||source_name||'_ai_check(uuid,text,bigint)'));
  needle:='machimoa_review.'||source_name||'_evaluate(f.facts,clock_timestamp())->>''decision''<>''in_scope''';
  replacement:='not machimoa_review.publication_temporal_ready(machimoa_review.'||source_name||'_evaluate(f.facts,clock_timestamp()))';
  if position(needle in original)=0 then raise exception 'publication_check_anchor_missing';end if;
  d:=replace(original,needle,replacement);
  d:=replace(d,'machimoa_review.'||source_name||'_ai_check(', 'machimoa_review.'||source_name||'_publication_check(');
  execute d;
 end loop;
end $checks$;
revoke all on function machimoa_review.publication_temporal_ready(jsonb),
 machimoa_review.myseoul_publication_check(uuid,text,bigint),
 machimoa_review.program_publication_check(uuid,text,bigint) from public,anon,authenticated,service_role;

do $install$
declare r record; d text; original text; needle text;
begin
 for r in select * from machimoa_review.pre_application_publish_backup loop
  original:=r.definition;d:=original;
  if r.name like '%program_candidate_guard%' then
   d:=replace(d,'machimoa_review.myseoul_ai_check(', 'machimoa_review.myseoul_publication_check(');
   d:=replace(d,'machimoa_review.program_ai_check(', 'machimoa_review.program_publication_check(');
  elsif r.name like '%program_candidate_info_before_myseoul_changes%' then
   needle:='(case when s.source_id=''myseoul_program'' then machimoa_review.myseoul_evaluate(f.facts,statement_timestamp()) else machimoa_review.program_evaluate(f.facts,statement_timestamp()) end)->>''decision''=''in_scope''';
   if position(needle in d)=0 then raise exception 'publication_info_anchor_missing';end if;
   d:=replace(d,needle,'machimoa_review.publication_temporal_ready(case when s.source_id=''myseoul_program'' then machimoa_review.myseoul_evaluate(f.facts,statement_timestamp()) else machimoa_review.program_evaluate(f.facts,statement_timestamp()) end)
    and s.source_id=''seoul_reservation'' and f.schema_version=''program-scope-v1-local'' and f.evaluated_profile=''program_capital_v1_local''
    and s.normalized_payload->''provider_fields''->>''MAXCLASSNM''=''문화체험''
    and not exists(select 1 from machimoa_review.processing_jobs where source_item_id=s.id and revision_hash=s.revision_hash and processing_stage<>''ai_enrichment'' and status in (''queued'',''claimed''))');
  else
   needle:='r->>''decision''=''in_scope''';
   if position(needle in d)=0 then raise exception 'publication_my_info_anchor_missing';end if;
   d:=replace(d,needle,'machimoa_review.publication_temporal_ready(r)');
  end if;
  if original=d then raise exception 'publication_install_anchor_missing: %',r.name;end if;
  execute d;
  update machimoa_review.pre_application_publish_backup set installed=pg_get_functiondef(to_regprocedure(r.name)) where name=r.name;
 end loop;
end $install$;
insert into machimoa_review.pre_application_publish_backup(name,definition,installed)
select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),null,pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid in (
 'machimoa_review.publication_temporal_ready(jsonb)'::regprocedure,
 'machimoa_review.myseoul_publication_check(uuid,text,bigint)'::regprocedure,
 'machimoa_review.program_publication_check(uuid,text,bigint)'::regprocedure);
notify pgrst,'reload schema';
commit;
