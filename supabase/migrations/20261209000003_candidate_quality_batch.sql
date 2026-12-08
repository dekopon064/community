begin;

create table machimoa_review.candidate_quality_batch (
  run uuid not null, position integer not null, item uuid not null, version text not null,
  title text not null, child uuid unique not null default gen_random_uuid(),
  state text not null default 'waiting' check (state in ('waiting','checking','completed','failed','skipped','unknown','unprocessed')),
  claimed boolean not null default false,
  primary key (run,position), unique(run,item)
);
revoke all on machimoa_review.candidate_quality_batch from public,anon,authenticated,service_role;

create function public.quality_batch_catalog() returns jsonb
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
        'fact',jsonb_path_exists(findings,'$[*] ? (@.kind == "fact" || (@.kind == "translation" && exists(@.patch)))') is true,
        'manual',jsonb_path_exists(findings,'$[*] ? (@.kind == "translation" && !(exists(@.patch)))') is true,
        'style',jsonb_path_exists(findings,'$[*] ? (@.kind == "style")') is true));
    end loop;
    exit when jsonb_array_length(page)<25;
    offset_n:=offset_n+25;
  end loop;
  return rows;
end $$;

create function public.quality_batch_prepare(p_run uuid,p_items jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare entry jsonb; d jsonb; receipt jsonb; target uuid; child_id uuid; n integer:=0; eligible boolean;
begin
  if p_run is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 5000 then return false;end if;
  for entry in select value from jsonb_array_elements(p_items) loop
    target:=(entry->>'id')::uuid;
    if target is null or coalesce(entry->>'version','') !~ '^[a-f0-9]{64}$' then raise exception 'invalid selection';end if;
    d:=null;
    if exists(select 1 from machimoa_review.curation_candidates where id=target and review_status='pending') then
      begin
        d:=public.admin_review_detail('candidates',target);
      exception when sqlstate 'PT409' or sqlstate 'PT404' then d:=null;
      end;
    end if;
    receipt:=null;
    if d->>'version'=entry->>'version' and d#>>'{source,name}' in ('seoul_reservation','myseoul_program','seoul_culture_portal') then
      receipt:=public.assistance_read('quality',target,entry->>'version');
    end if;
    eligible:=coalesce(receipt->>'startAllowed'='true',false);
    insert into machimoa_review.candidate_quality_batch(run,position,item,version,title,state)
    values(p_run,n,target,entry->>'version',coalesce(d#>>'{content,titleKo}',left(entry->>'title',250),'상태가 변경된 후보'),case when eligible then 'waiting' else 'skipped' end)
    returning child into child_id;
    if eligible then
      -- Only a first check. The existing take revalidates the saved version and exclusively acquires its receipt.
      insert into machimoa_review.review_assistance_selections(run,item,version,quality_selected)
      values(child_id,target,entry->>'version',true);
    end if;
    n:=n+1;
  end loop;
  return true;
exception when unique_violation then return false;
end $$;

create function public.quality_batch_status(p_run uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',item,'title',title,'version',version,'state',state) order by position),'[]')
 from machimoa_review.candidate_quality_batch where run=p_run;
$$;
create function public.quality_batch_claim(p_run uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 update machimoa_review.candidate_quality_batch set claimed=true where run=p_run and not claimed;
 if not found then return null;end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('child',child,'state',state) order by position),'[]')
 from machimoa_review.candidate_quality_batch where run=p_run);
end $$;
-- An item-specific source change may raise a deterministic conflict in the detail RPC.
-- Keep that distinct from a transport or database failure of unknown outcome.
create function public.quality_batch_take(p_run uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from machimoa_review.candidate_quality_batch where child=p_run and claimed and state='checking') then return null;end if;
 return public.assistance_quality_take(p_run);
exception when sqlstate 'PT409' or sqlstate 'PT404' then return null;
end $$;
create function public.quality_batch_step(p_run uuid,p_child uuid,p_state text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update machimoa_review.candidate_quality_batch set state=p_state where run=p_run and child=p_child and claimed and
 ((state='waiting' and p_state in ('checking','unprocessed')) or (state='checking' and p_state in ('completed','skipped','failed','unknown')));
 return found;
end $$;
revoke all on function public.quality_batch_catalog(),public.quality_batch_prepare(uuid,jsonb),public.quality_batch_status(uuid),public.quality_batch_claim(uuid),public.quality_batch_take(uuid),public.quality_batch_step(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.quality_batch_catalog(),public.quality_batch_prepare(uuid,jsonb),public.quality_batch_status(uuid),public.quality_batch_claim(uuid),public.quality_batch_take(uuid),public.quality_batch_step(uuid,uuid,text) to service_role;
commit;
