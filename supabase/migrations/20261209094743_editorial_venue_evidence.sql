begin;
set local lock_timeout='5s';
create or replace function machimoa_review.editorial_evidence(snapshot jsonb) returns jsonb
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
       where e->>'origin' in ('structured','header') and e->>'field' in ('venue','fee','audience','age','target','admission','materials','tuition') and length(e->>'value') between 1 and 350),'[]'::jsonb) ||
       case when p#>>'{provider_fields,SVCID}' is not null
          and jsonb_typeof(p#>'{provider_fields,PLACENM}')='string'
          and length(btrim(p#>>'{provider_fields,PLACENM}')) between 1 and 150
          and p#>>'{provider_fields,PLACENM}' !~* '[[:cntrl:]<>|]|https?://|문의|주최|거주|온라인|미정|추후|홈페이지|별도\s*안내'
       then jsonb_build_array(jsonb_build_object('origin','structured','field','venue',
               'value',btrim(p#>>'{provider_fields,PLACENM}')))
       else '[]'::jsonb end)
 from payload;
$$;

create or replace function machimoa_review.candidate_quality_context(p_id uuid,p_revision text)
returns jsonb language sql stable set search_path='' as $$
 -- Reproject the original snapshot, including candidates captured before
 -- the venue projection. Never consult the current source or change a receipt.
 select (a.input_context-'editorialRules') ||
   case when a.input_context->>'source'='seoul_reservation'
              and a.input_context ? 'editorialEvidence'
              and p.venue <> '[]'::jsonb
              and not coalesce(a.input_context#>'{editorialEvidence,officialFields}','[]'::jsonb) @> p.venue
        then jsonb_build_object('editorialEvidence',a.input_context->'editorialEvidence' ||
               jsonb_build_object('officialFields',coalesce(a.input_context#>'{editorialEvidence,officialFields}','[]'::jsonb) || p.venue))
        when a.input_context ? 'editorialEvidence' then '{}'::jsonb
        else jsonb_build_object('editorialEvidence',machimoa_review.editorial_evidence(a.input_snapshot)) end
    || jsonb_strip_nulls(jsonb_build_object('editorialRules',e.rules)) from (
   select job_id,claimed_at from machimoa_review.review_classification_candidates where candidate_id=p_id
   union select job_id,claimed_at from machimoa_review.program_candidate_inputs where candidate_id=p_id
 ) c join machimoa_review.seoul_ai_no_retry_attempts a using(job_id,claimed_at)
 left join machimoa_review.editorial_rule_editions e on e.digest=a.editorial_digest
 cross join lateral (
   select machimoa_review.editorial_evidence(jsonb_build_object('source',jsonb_build_object(
     'normalized_payload',jsonb_build_object('provider_fields',a.input_snapshot#>'{source,normalized_payload,provider_fields}'))))->'officialFields' as venue
 ) p
 where a.revision_hash=p_revision;
$$;

commit;
