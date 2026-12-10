begin;
set local lock_timeout = '5s';

-- Only new generation claims. An explicit keep decision can preserve the
-- exact API timestamp without changing a byte of the stored period.
create function machimoa_review.reservation_source_operation_periods(snapshot jsonb)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_object_agg(k, dates->k), '{}'::jsonb)
 from (values ('SVCOPNBGNDT'), ('SVCOPNENDDT')) as fields(k)
 cross join lateral (select snapshot#>'{source,normalized_payload,dates}' as dates) as source
 where jsonb_typeof(dates->k) = 'object'
   and snapshot#>>'{source,revision_hash}' = snapshot#>>'{job,revision_hash}'
   and not exists (
     select from machimoa_review.admin_review_events as e
     where e.source_item_id = (snapshot#>>'{source,id}')::uuid
       and e.revision_hash = snapshot#>>'{job,revision_hash}'
       and e.changed_fields && array['periods','period_evidence','reconfirmed:periods','period:keep','period:edit','period:hold','period:annual']
   );
$$;
revoke all on function machimoa_review.reservation_source_operation_periods(jsonb) from public,anon,authenticated,service_role;

-- Extend the already revision-fenced capture before the receipt hash is made.
do $migration$
declare
 definition text := pg_get_functiondef('machimoa_review.record_program_no_retry(jsonb,text)'::regprocedure);
 marker text := 'attempt:=encode(';
begin
 if cardinality(string_to_array(definition, marker)) <> 2 then
   raise exception 'unexpected generation capture';
 end if;
 execute replace(definition, marker, $capture$
 if p_source = 'seoul_reservation' then
   p_context := p_context || jsonb_build_object('reservationSourcePeriods',
     machimoa_review.reservation_source_operation_periods(snapshot));
 end if;
 $capture$ || marker);
end $migration$;
commit;
