begin;
-- Reading legacy observations creates no decision or backfill.
create or replace function machimoa_review.admin_review_item(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
  obs machimoa_review.culture_portal_observations%rowtype;
  review jsonb;
begin
  result := machimoa_review.admin_review_item_before_culture_portal(p_kind,p_id);
  if p_kind='facts' and result->'source'->>'name'='seoul_culture_portal' then
    select o.* into obs from machimoa_review.culture_portal_observations o
      join machimoa_review.source_items s on s.external_key=o.external_key and s.source_id='seoul_culture_portal'
      where s.id=p_id order by o.id desc limit 1;
    review := jsonb_build_object('outcome',obs.outcome,'issues',obs.review->'issues',
      'matches',obs.matches,'observedRevision',obs.revision);
    -- Legacy v1 observations came exclusively from the FESTIVAL list collector.
    -- Future list groups/contracts and pending source changes must not inherit its default.
    if obs.event->>'contract'='seoul-culture-portal-v1'
       and (not (obs.event ? 'list_category') or obs.event->>'list_category'='FESTIVAL')
       and obs.outcome='new_review' and obs.revision=result->>'revision' then
      review := review || jsonb_build_object('festival',jsonb_build_object(
        'category',obs.event->>'source_category',
        'facilityOnly',coalesce(obs.review->>'scope'='out_of_scope' or
          btrim(obs.event->>'description') ~ '^상설\s*시설\s*이용\s*안내(입니다|만\s*(제공합니다|있습니다))?[.![:space:]]*$' or
          (obs.event->>'description' ~ '상설\s*(시설|관람)|시설\s*이용\s*안내'
           and obs.event->>'description' ~ '(별도|특별)\s*(의?\s*)?(축제|행사|프로그램)(가|는|이|은|도)?\s*(없|열리지 않|진행되지 않)'),false),
        'fields',(select coalesce(jsonb_agg(e order by n),'[]') from (
          select jsonb_build_object('field',v->>'field','value',v->>'value') e,n
          from jsonb_array_elements(obs.event->'evidence') with ordinality t(v,n)
          where v->>'origin'='structured' and v->>'field' in ('venue','period','hours','audience','fee')
        ) structured),
        'periodConflict',exists(select 1 from jsonb_array_elements(obs.review->'issues') i where i->>'field'='period')
          or exists(
            -- Only compare a labelled overall festival period. A programme's
            -- advertised dates and hours can legitimately be narrower.
            select from jsonb_array_elements(obs.event->'evidence') stored
            cross join lateral regexp_matches(obs.event->>'description',
              '(?:전체\s*행사\s*기간|전체\s*축제\s*기간|축제\s*개최\s*기간)\s*[:：]\s*(\d{4}-\d{2}-\d{2})\s*[~～]\s*(\d{4}-\d{2}-\d{2})','g') as spans(days)
            where stored->>'origin'='structured' and stored->>'field'='period'
              and regexp_replace(stored->>'value','\s','','g') <> (days[1] || '~' || days[2])
          )
      ));
    end if;
    result := result || jsonb_build_object('collectionReview',review,
      'version',encode(sha256(convert_to((result->>'version')||':'||obs.id::text,'UTF8')),'hex'));
  end if;
  return result;
end $$;

-- Category confirmation can settle the category and schedule. Booking, poster
-- content, duplicates and other open portal questions still need independent review.
do $migration$
declare
  definition text := pg_get_functiondef('machimoa_review.classification_reasons(uuid,jsonb)'::regprocedure);
  anchor text := 'if s.source_id is distinct from ''seoul_reservation''';
  portal text := $branch$
 if s.source_id = 'seoul_culture_portal' then
   return array(select distinct reason from unnest(codes || array(
     select reason from machimoa_review.processing_jobs j cross join lateral unnest(j.reason_codes) reason
     where j.source_item_id=p_id and j.revision_hash=s.revision_hash
       and j.processing_stage='content_review' and j.status in ('queued','claimed')
       and starts_with(reason,'portal_') and reason <> 'portal_facts_review'
   )) reason order by reason);
 end if;
 $branch$;
begin
  if array_length(string_to_array(definition,anchor),1) <> 2 then
    raise exception 'culture portal classification predecessor changed';
  end if;
  execute replace(definition,anchor,portal || anchor);
end $migration$;
commit;
