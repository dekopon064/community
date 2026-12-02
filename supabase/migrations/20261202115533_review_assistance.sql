-- Private advisory work only. Review decisions, queues and candidates are read-only here.
begin;
create table machimoa_review.review_assistance (
 kind text not null check (kind in ('facts','quality')), item uuid not null,
 version text not null, run uuid not null, input jsonb not null, result jsonb,
 started boolean not null default false,
 primary key(kind,item,version)
);
-- Several administrator tabs can select the same revision. The first claim owns
-- the work; preparing a second selection must not steal an unstarted first run.
create table machimoa_review.review_assistance_selections (
 run uuid not null,item uuid not null,version text not null,primary key(run,item,version)
);
alter table machimoa_review.review_assistance_selections enable row level security;
revoke all on machimoa_review.review_assistance_selections from public,anon,authenticated,service_role;
alter table machimoa_review.review_assistance enable row level security;
revoke all on machimoa_review.review_assistance from public,anon,authenticated,service_role;

create function machimoa_review.assistance_eligible(p_item uuid default null) returns table(id uuid,title text,source text)
language sql stable set search_path='' as $$
 select s.id,coalesce(s.min_fields->>'title',s.external_key),s.source_id from machimoa_review.source_items s
 where (p_item is null or s.id=p_item) and (exists(select from machimoa_review.suitability_decisions d where
 (d.source,d.external_key,d.revision)=(s.source_id,s.external_key,s.revision_hash) and d.decision is not null)
 or exists(select from machimoa_review.ingest_review_decisions d where d.source_item_id=s.id and d.revision_hash=s.revision_hash
   and d.revoked_at is null and d.review_type='relevance' and d.decision='approve_ai'
   and d.reviewer ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'))
 and not exists(select from machimoa_review.ingest_review_decisions d where d.source_item_id=s.id
   and d.revision_hash=s.revision_hash and d.revoked_at is null and d.decision='reject')
 and not exists(select from machimoa_review.admin_exclusion_episodes e where e.source_item_id=s.id and e.restored_at is null)
 and not exists(select from machimoa_review.curation_candidates c where machimoa_review.canonical_source_id(c.source)=s.source_id
   and c.source_item_id=s.external_key and c.source_revision_hash=s.revision_hash)
 and not exists(select from machimoa_review.processing_jobs j where j.source_item_id=s.id and j.revision_hash=s.revision_hash
   and j.processing_stage='ai_enrichment' and j.status in ('queued','claimed'))
 and (case s.source_id when 'seoul_reservation' then public.admin_program_detail(s.id)
   when 'myseoul_program' then public.admin_myseoul_program_detail(s.id)
   when 'seoul_culture_portal' then public.admin_review_detail('facts',s.id) end)->>'status'='open'
$$;
create function public.assistance_targets() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare page jsonb; offset_rows integer:=0; items jsonb:='[]';
begin
 loop
  page:=public.admin_review_list('facts',offset_rows,25);
  if jsonb_typeof(page) is distinct from 'array' then raise exception 'unconfirmed facts queue'; end if;
  items:=items||coalesce((select jsonb_agg(to_jsonb(e) order by p.n)
    from jsonb_array_elements(page) with ordinality p(entry,n)
    cross join lateral machimoa_review.assistance_eligible((p.entry->>'id')::uuid) e),'[]');
  exit when jsonb_array_length(page)<25;
  offset_rows:=offset_rows+25;
 end loop;
 return items;
end $$;
create function public.assistance_fact_input(p_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare src text; native jsonb; classification jsonb;
begin
 select source into src from machimoa_review.assistance_eligible(p_id) where id=p_id;
 if not found then return null; end if;
 native:=case src when 'seoul_reservation' then public.admin_program_detail(p_id)
   when 'myseoul_program' then public.admin_myseoul_program_detail(p_id) else public.admin_review_detail('facts',p_id) end;
 classification:=public.admin_review_classification_detail(p_id);
 if classification->>'editable' is distinct from 'true' or native->>'revision' is distinct from classification->>'revision' then return null; end if;
 return jsonb_build_object('source',src,'version',encode(sha256(convert_to(concat_ws('/',native->>'revision',native->>'version',classification->>'version'),'UTF8')),'hex'),
 'classification',classification,'title',native#>>'{source,title}','body',native#>>'{source,body}','observed',native->'observedFacts','portal',native->'collectionReview');
end $$;
create function public.assistance_prepare(p_run uuid,p_items jsonb) returns boolean language plpgsql security definer set search_path='' as $$
declare x jsonb;
begin
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'invalid selection'; end if;
 for x in select value from jsonb_array_elements(p_items) loop
  if (public.assistance_fact_input((x->>'id')::uuid)->>'version') is distinct from x->>'version' then raise exception 'selection changed'; end if;
  insert into machimoa_review.review_assistance(kind,item,version,run,input)
   values('facts',(x->>'id')::uuid,x->>'version',p_run,x->'input') on conflict do nothing;
  insert into machimoa_review.review_assistance_selections values(p_run,(x->>'id')::uuid,x->>'version') on conflict do nothing;
 end loop;
 return true;
end $$;
create function public.assistance_next(p_run uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare r machimoa_review.review_assistance;
begin
 for r in select a.* from machimoa_review.review_assistance a join machimoa_review.review_assistance_selections b using(item,version)
  where a.kind='facts' and b.run=p_run and not a.started order by a.item for update of a skip locked loop
  update machimoa_review.review_assistance set started=true,run=p_run where (kind,item,version)=(r.kind,r.item,r.version);
  if public.assistance_fact_input(r.item)->>'version'=r.version then
   return jsonb_build_object('id',r.item,'version',r.version,'input',r.input);
  end if;
 end loop; return null;
end $$;
create function public.assistance_quality_claim(p_id uuid,p_run uuid,p_revision text,p_content jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare d jsonb;
begin
 d:=public.admin_review_detail('candidates',p_id);
 if d->>'status' is distinct from 'pending' or d->>'revision' is distinct from p_revision or
    d->'content' is distinct from p_content or d#>>'{programInfo,inputChanged}'='true'
    or d#>>'{filterInfo,changed}'='true' then return null; end if;
 insert into machimoa_review.review_assistance(kind,item,version,run,input,started)
 values('quality',p_id,d->>'version',p_run,'{}',true) on conflict do nothing;
 if not found then return null; end if;
 return jsonb_build_object('version',d->>'version','body',d#>>'{source,body}');
end $$;
create function public.assistance_finish(p_kind text,p_id uuid,p_version text,p_run uuid,p_result jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update machimoa_review.review_assistance set result=p_result
 where (kind,item,version,run)=(p_kind,p_id,p_version,p_run) and started and result is null;
 return found;
end $$;
create function public.assistance_read(p_kind text,p_id uuid,p_version text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('result',result,'started',started) from machimoa_review.review_assistance
 where (kind,item,version)=(p_kind,p_id,p_version)
$$;
revoke all on function machimoa_review.assistance_eligible(uuid) from public,anon,authenticated,service_role;
revoke all on function public.assistance_targets(),public.assistance_fact_input(uuid),public.assistance_prepare(uuid,jsonb),
 public.assistance_next(uuid),public.assistance_quality_claim(uuid,uuid,text,jsonb),public.assistance_finish(text,uuid,text,uuid,jsonb),
 public.assistance_read(text,uuid,text) from public,anon,authenticated;
grant execute on function public.assistance_targets(),public.assistance_fact_input(uuid),public.assistance_prepare(uuid,jsonb),
 public.assistance_next(uuid),public.assistance_quality_claim(uuid,uuid,text,jsonb),public.assistance_finish(text,uuid,text,uuid,jsonb),
 public.assistance_read(text,uuid,text) to service_role;
commit;
