begin;

-- Project only public evidence from the revision already fenced by the claim.
create function machimoa_review.editorial_evidence(snapshot jsonb) returns jsonb
language sql immutable set search_path='' as $$
 with payload as (select snapshot#>'{source,normalized_payload}' as p)
 select jsonb_build_object(
   'incomplete',case when jsonb_typeof(p->'tables')='array' then
       jsonb_array_length(p->'tables')>30 or octet_length((p->'tables')::text)>80000
       or exists(select from jsonb_array_elements(p->'tables') t where octet_length(t::text)>32000) else false end,
   'tables',coalesce((select jsonb_agg(t order by n) from
       jsonb_array_elements(case when jsonb_typeof(p->'tables')='array' then p->'tables' else '[]' end) with ordinality x(t,n)
       where n<=30 and octet_length(t::text)<=32000 and octet_length((p->'tables')::text)<=80000),'[]'::jsonb),
   'officialFields',coalesce((select jsonb_agg(jsonb_build_object('origin',e->>'origin','field',e->>'field','value',e->>'value') order by n)
       from jsonb_array_elements(case when jsonb_typeof(p->'evidence')='array' then p->'evidence'
               when jsonb_typeof(p->'labelled_evidence')='array' then p->'labelled_evidence' else '[]' end) with ordinality x(e,n)
       where e->>'origin' in ('structured','header') and e->>'field' in ('venue','fee','audience','age','target','admission','materials','tuition') and length(e->>'value') between 1 and 350),'[]'::jsonb))
 from payload;
$$;
revoke all on function machimoa_review.editorial_evidence(jsonb) from public,anon,authenticated,service_role;

-- Keep the existing locks, comparison snapshots, grants and attempt hash. New
-- attempts retain precisely the packet that their worker received.
do $migration$
declare definition text:=pg_get_functiondef('machimoa_review.record_program_no_retry(jsonb,text)'::regprocedure);
 marker text:='attempt:=encode(';
begin
 if cardinality(string_to_array(definition,marker))<>2 then raise exception 'unexpected attempt capture';end if;
 execute replace(definition,marker,
   $capture$p_context:=p_context||jsonb_build_object('editorialEvidence',
       case when octet_length(p_context::text)<300000 then machimoa_review.editorial_evidence(snapshot)
       else jsonb_build_object('incomplete',true) end); $capture$||marker);
end $migration$;

-- Store only the shared public editing criteria, once per distinct edition.
-- The overload delegates to the existing finish fence within the same transaction.
create table machimoa_review.editorial_rule_editions (
 digest text primary key, rules text not null
);
revoke all on machimoa_review.editorial_rule_editions from public,anon,authenticated,service_role;
alter table machimoa_review.seoul_ai_no_retry_attempts add column editorial_digest text
 references machimoa_review.editorial_rule_editions(digest);
do $migration$
declare name text; version_arg text;
begin
 foreach name in array array['finish_seoul_program_ai','finish_myseoul_program_ai','finish_reclassified_content_ai'] loop
   version_arg:=case when name='finish_reclassified_content_ai' then 'p_classification_version' else 'p_facts_version' end;
   execute format($function$
     create function public.%1$I(p_job_id uuid,p_revision text,%2$I bigint,p_claimed_at timestamptz,
       p_lease_until timestamptz,p_worker_id text,p_output jsonb,p_editorial_rules text) returns jsonb
     language plpgsql security definer set search_path='' as $body$
     declare finished jsonb; edition text;
     begin
       finished:=public.%1$I($1,$2,$3,$4,$5,$6,$7);
       if finished->>'outcome'='inserted' then
         if length(p_editorial_rules) not between 1 and 100000 or p_editorial_rules is null then raise exception 'invalid editing criteria';end if;
         edition:=encode(sha256(convert_to(p_editorial_rules,'UTF8')),'hex');
         insert into machimoa_review.editorial_rule_editions values(edition,p_editorial_rules) on conflict do nothing;
         update machimoa_review.seoul_ai_no_retry_attempts set editorial_digest=edition
          where job_id=p_job_id and claimed_at=p_claimed_at and revision_hash=p_revision and worker_id=p_worker_id;
         if not found then raise exception 'missing generation receipt';end if;
       end if;
       return finished;
     end $body$;
   $function$,name,version_arg);
   execute format('revoke all on function public.%I(uuid,text,bigint,timestamptz,timestamptz,text,jsonb,text) from public,anon,authenticated',name);
   execute format('grant execute on function public.%I(uuid,text,bigint,timestamptz,timestamptz,text,jsonb,text) to service_role',name);
 end loop;
end $migration$;

create or replace function machimoa_review.candidate_quality_context(p_id uuid,p_revision text)
returns jsonb language sql stable set search_path='' as $$
 select case when a.input_context ? 'editorialEvidence' then '{}'::jsonb else
      jsonb_build_object('editorialEvidence',machimoa_review.editorial_evidence(a.input_snapshot)) end || (a.input_context-'editorialRules')
    || jsonb_strip_nulls(jsonb_build_object('editorialRules',e.rules)) from (
   select job_id,claimed_at from machimoa_review.review_classification_candidates where candidate_id=p_id
   union select job_id,claimed_at from machimoa_review.program_candidate_inputs where candidate_id=p_id
 ) c join machimoa_review.seoul_ai_no_retry_attempts a using(job_id,claimed_at)
 left join machimoa_review.editorial_rule_editions e on e.digest=a.editorial_digest
 where a.revision_hash=p_revision;
$$;

create or replace function public.quality_batch_catalog() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare page jsonb; entry jsonb; d jsonb; receipt jsonb; findings jsonb; offset_n integer:=0;
  rows jsonb:='[]'; state text;
begin
  loop
    page:=public.admin_review_list('candidates',offset_n,25);
    for entry in select value from jsonb_array_elements(page) loop
      begin
        d:=public.admin_review_detail('candidates',(entry->>'id')::uuid);
      exception when sqlstate 'PT409' or sqlstate 'PT404' then d:=null;
      end;
      receipt:=null;
      if entry->>'sourceName' in ('seoul_reservation','myseoul_program','seoul_culture_portal')
        and d->>'status'='pending' and d#>>'{programInfo,inputChanged}' is distinct from 'true'
        and d#>>'{filterInfo,changed}' is distinct from 'true' then
        receipt:=public.assistance_read('quality',(entry->>'id')::uuid,d->>'version');
      end if;
      findings:=receipt->'result';
      state:=case when jsonb_typeof(findings)='array' then 'complete'
        when receipt->>'startAllowed'='true' then 'ready'
        when receipt->>'retryAllowed'='true' or receipt->>'qualityFailure' is not null then 'incomplete'
        when receipt->>'started'='true' then 'unknown' else 'unavailable' end;
      rows:=rows||jsonb_build_array(entry||jsonb_build_object('version',d->>'version','quality',state,
        'fact',jsonb_path_exists(findings,'$[*] ? (@.kind == "fact" || (@.kind == "translation" && (exists(@.patch) || @.assessment == "fact")))') is true,
        'manual',jsonb_path_exists(findings,'$[*] ? (@.kind == "evidence" || (@.kind == "translation" && !(exists(@.patch)) && (!(exists(@.assessment)) || @.assessment != "fact")))') is true,
        'style',jsonb_path_exists(findings,'$[*] ? (@.kind == "style")') is true));
    end loop;
    exit when jsonb_array_length(page)<25;
    offset_n:=offset_n+25;
  end loop;
  return rows;
end $$;
commit;
