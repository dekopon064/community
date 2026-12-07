begin;
set local lock_timeout='5s';

-- A partial review must never satisfy classification_ready, which reads only
-- portal_festival_reviews (written by the existing final queue transaction).
create table machimoa_review.portal_fact_progress (
  source_item_id uuid primary key references machimoa_review.source_items(id),
  base_version text not null, observed_id bigint not null references machimoa_review.culture_portal_observations(id),
  actor uuid not null, saved_at timestamptz not null default clock_timestamp(),
  token uuid not null, answers jsonb not null
);
alter table machimoa_review.portal_fact_progress enable row level security;
revoke all on machimoa_review.portal_fact_progress from public,anon,authenticated,service_role;

alter table machimoa_review.portal_festival_reviews
  add column fact_values jsonb not null default '{}'::jsonb;

-- Bind drafts to the complete original CAS version and the observation.
-- Also expose the saved schedule after the final review.
do $migration$
declare body text := pg_get_functiondef('public.admin_review_classification_detail(uuid)'::regprocedure);
  anchor text := 'return jsonb_build_object(''id'',requested_id';
begin
  if cardinality(string_to_array(body,anchor))<>2 then raise exception 'Unexpected classification detail'; end if;
  if cardinality(string_to_array(body,'declare s machimoa_review.source_items'))<>2 then raise exception 'Unexpected classification variables'; end if;
  body:=replace(body,'declare s machimoa_review.source_items','declare progress jsonb; progress_token uuid; s machimoa_review.source_items');
  body:=replace(body,anchor,$insert$
      if s.source_id='seoul_culture_portal' then
        select r.answers,r.token into progress,progress_token from machimoa_review.portal_fact_progress r
        where r.source_item_id=s.id and r.base_version=v and r.observed_id=(
          select max(o.id) from machimoa_review.culture_portal_observations o where o.external_key=s.external_key);
        if progress_token is not null then
          v:=encode(sha256(convert_to(v||progress_token::text,'UTF8')),'hex');
        else
          select jsonb_build_object('values',r.fact_values,'overall',r.overall_hours,'sessions',r.sessions)
          into progress from machimoa_review.portal_festival_reviews r
          where r.source_item_id=s.id and r.revision=s.revision_hash and r.classification_version=c.classification_version
            and r.observed_id=(select max(o.id) from machimoa_review.culture_portal_observations o where o.external_key=s.external_key);
        end if;
      end if;
      return jsonb_build_object('portalProgress',progress,'id',requested_id$insert$);
  execute body;
end $migration$;

create function public.admin_save_portal_fact_values(p_id uuid,p_revision text,p_version text,
  p_classification_version bigint,p_values jsonb,p_overall text,p_sessions text,p_finish boolean,p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s machimoa_review.source_items%rowtype; d jsonb; observed bigint;
begin
  select * into s from machimoa_review.source_items where id=p_id for update;
  if s.source_id is distinct from 'seoul_culture_portal' or s.revision_hash is distinct from p_revision then
    raise sqlstate 'PT409' using message='classification_conflict';
  end if;
  perform 1 from machimoa_review.processing_jobs where source_item_id=p_id order by id for update;
  d:=public.admin_review_classification_detail(p_id);
  if d->>'version' is distinct from p_version or (d->>'classificationVersion')::bigint is distinct from p_classification_version
    or p_classification_version<1 or not (d->>'editable')::boolean or (d->>'ready')::boolean
    or exists(select from machimoa_review.processing_jobs where source_item_id=p_id and processing_stage='ai_enrichment' and status in ('queued','claimed'))
    or exists(select from machimoa_review.curation_candidates where source=s.source_id and source_item_id=s.external_key and review_status in ('pending','published'))
    or not exists(select from machimoa_review.processing_jobs where source_item_id=p_id and revision_hash=p_revision and processing_stage='content_review' and status='queued')
    then raise sqlstate 'PT409' using message='classification_conflict'; end if;
  if not exists(select from machimoa_review.ingest_sources where source_id=s.source_id and enabled
      and permission_status in ('approved_noncommercial','approved_commercial') for share) then raise sqlstate 'PT403' using message='portal_permission_required'; end if;
  if p_actor is null or p_finish is null or jsonb_typeof(p_values) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_values))>64
    or exists(select from jsonb_each(p_values) kv where kv.key !~ '^portal_[a-z_]+:[a-z_]*$'
      or jsonb_typeof(kv.value)<>'string' or length(btrim(kv.value#>>'{}')) not between 1 and 500)
    or p_overall is null or length(p_overall)>500 or p_sessions is null or length(p_sessions)>2000
    then raise sqlstate 'PT422' using message='invalid_progress'; end if;
  select o.id into observed from (
    select id,revision from machimoa_review.culture_portal_observations
    where external_key=s.external_key order by id desc limit 1
  ) o where o.revision=p_revision;
  if observed is null then raise sqlstate 'PT409' using message='classification_conflict'; end if;
  if p_finish then
    perform public.admin_confirm_portal_festival(p_id,p_revision,p_version,p_classification_version,
      d->'sourceReasons',p_overall,p_sessions,p_actor);
    update machimoa_review.portal_festival_reviews set fact_values=p_values
      where source_item_id=p_id and revision=p_revision and classification_version=p_classification_version;
    delete from machimoa_review.portal_fact_progress where source_item_id=p_id;
    return public.admin_review_classification_detail(p_id);
  end if;
  -- Removing the previous draft in this transaction yields the unmodified base version.
  delete from machimoa_review.portal_fact_progress where source_item_id=p_id;
  d:=public.admin_review_classification_detail(p_id);
  insert into machimoa_review.portal_fact_progress(source_item_id,base_version,observed_id,actor,token,answers)
  values(p_id,d->>'version',observed,p_actor,gen_random_uuid(),
    jsonb_build_object('values',p_values,'overall',btrim(p_overall),'sessions',btrim(p_sessions)));
  return public.admin_review_classification_detail(p_id);
end $$;
revoke all on function public.admin_save_portal_fact_values(uuid,text,text,bigint,jsonb,text,text,boolean,uuid) from public,anon,authenticated;
grant execute on function public.admin_save_portal_fact_values(uuid,text,text,bigint,jsonb,text,text,boolean,uuid) to service_role;
-- Carry accepted corrections alongside the original evidence in the worker's
-- existing claim, without mixing booking, eligibility or fees into a schedule.
do $migration$
declare body text:=pg_get_functiondef('public.claim_reclassified_content_ai(uuid,text,bigint,text,integer)'::regprocedure);
  anchor text:='jsonb_build_object(''portalSchedule'',jsonb_build_object(';
begin
  if cardinality(string_to_array(body,anchor))<>2 then raise exception 'Unexpected festival claim'; end if;
  execute replace(body,anchor,'jsonb_build_object(''portalReviewedFacts'',r.fact_values,''portalSchedule'',jsonb_build_object(');
end $migration$;
commit;
