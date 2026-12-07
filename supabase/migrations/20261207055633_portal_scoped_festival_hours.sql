begin;
set local lock_timeout='5s';

-- Both entry points share the original locks, permission checks and enqueue.
-- Only the field-aware save path may finish without a festival-wide clock.
do $migration$
declare
  definition text := pg_get_functiondef('public.admin_confirm_portal_festival(uuid,text,text,bigint,jsonb,text,text,uuid)'::regprocedure);
  clock_guard text := 'or (exists(select from jsonb_array_elements(o.review->''issues'')';
  save_definition text := pg_get_functiondef('public.admin_save_portal_fact_values(uuid,text,text,bigint,jsonb,text,text,boolean,uuid)'::regprocedure);
  save_call text := 'public.admin_confirm_portal_festival(p_id,p_revision,p_version,p_classification_version,';
begin
  if cardinality(string_to_array(definition,clock_guard))<>2
     or cardinality(string_to_array(definition,'p_actor uuid)'))<>2
     or cardinality(string_to_array(save_definition,save_call))<>2 then
    raise exception 'Unexpected festival review function';
  end if;
  execute replace(replace(replace(definition,'FUNCTION public.admin_confirm_portal_festival(',
    'FUNCTION machimoa_review.confirm_festival('),'p_actor uuid)','p_actor uuid, require_overall boolean)'),
    clock_guard,'or (require_overall and exists(select from jsonb_array_elements(o.review->''issues'')');
  execute replace(replace(save_definition,save_call,
    'machimoa_review.confirm_festival(p_id,p_revision,p_version,p_classification_version,'),
    'p_overall,p_sessions,p_actor);','p_overall,p_sessions,p_actor,false);');
end $migration$;
revoke all on function machimoa_review.confirm_festival(uuid,text,text,bigint,jsonb,text,text,uuid,boolean)
  from public,anon,authenticated,service_role;

create or replace function public.admin_confirm_portal_festival(p_id uuid,p_revision text,p_version text,
  p_classification_version bigint,p_reasons jsonb,p_overall text,p_sessions text,p_actor uuid) returns jsonb
language sql security definer set search_path='' as $$
  select machimoa_review.confirm_festival(p_id,p_revision,p_version,p_classification_version,
    p_reasons,p_overall,p_sessions,p_actor,true)
$$;
commit;
