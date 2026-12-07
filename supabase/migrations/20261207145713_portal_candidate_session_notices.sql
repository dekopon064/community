begin;
set local lock_timeout='5s';

-- The accepted classification revision already pins the original observation.
-- Keep machine-derived evidence separate from the operator's saved answers.
alter table machimoa_review.portal_festival_reviews add column session_notices jsonb not null default '[]'
  check (jsonb_typeof(session_notices)='array');

create function public.admin_save_portal_session_review(p_id uuid,p_revision text,p_version text,
  p_classification_version bigint,p_values jsonb,p_overall text,p_sessions text,p_finish boolean,
  p_actor uuid,p_notices jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if p_finish is distinct from true or jsonb_typeof(p_notices) is distinct from 'array'
    or jsonb_array_length(p_notices)=0 then raise sqlstate 'PT422' using message='invalid_session_review'; end if;
  result:=public.admin_save_portal_fact_values(p_id,p_revision,p_version,p_classification_version,
    p_values,p_overall,p_sessions,p_finish,p_actor);
  update machimoa_review.portal_festival_reviews set session_notices=p_notices
    where source_item_id=p_id and revision=p_revision and classification_version=p_classification_version;
  if not found then raise sqlstate 'PT409' using message='classification_conflict'; end if;
  return result;
end $$;

do $$
declare body text:=pg_get_functiondef('public.claim_reclassified_content_ai(uuid,text,bigint,text,integer)'::regprocedure);
  anchor text:='''portalReviewedFacts'',r.fact_values';
begin
  if cardinality(string_to_array(body,anchor))<>2 then raise exception 'Unexpected festival claim'; end if;
  execute replace(body,anchor,anchor||',''portalSessionNotices'',r.session_notices');
end $$;

create function public.admin_portal_candidate_session_notices(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select r.session_notices
    from machimoa_review.review_classification_candidates c
    join machimoa_review.portal_festival_reviews r
      on (r.source_item_id,r.revision,r.classification_version)=(c.source_item_id,c.revision_hash,c.classification_version)
    where c.candidate_id=p_id
$$;
revoke all on function public.admin_save_portal_session_review(uuid,text,text,bigint,jsonb,text,text,boolean,uuid,jsonb),
  public.admin_portal_candidate_session_notices(uuid) from public, anon, authenticated;
grant execute on function public.admin_save_portal_session_review(uuid,text,text,bigint,jsonb,text,text,boolean,uuid,jsonb),
  public.admin_portal_candidate_session_notices(uuid) to service_role;
commit;
