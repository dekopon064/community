begin;
set local lock_timeout='5s';

-- Keep the last successful result readable while a later attempt runs or fails.
alter table machimoa_review.review_assistance
  add column quality_running boolean not null default false,
  add column check_digest text;
create table machimoa_review.quality_history (
  item uuid not null, version text not null, run uuid not null,
  result jsonb, failure text, check_digest text, archived_at timestamptz not null default now(),
  primary key(item,version,run)
);
alter table machimoa_review.quality_history enable row level security;
revoke all on machimoa_review.quality_history from public,anon,authenticated,service_role;

create or replace function public.assistance_read(p_kind text,p_id uuid,p_version text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  current_check machimoa_review.review_assistance;
  d jsonb;
  allowed boolean;
  recovered boolean;
begin
  select * into current_check from machimoa_review.review_assistance
    where (kind,item,version)=(p_kind,p_id,p_version);
  if p_kind<>'quality' then
    if not found then return null; end if;
    return jsonb_build_object('started',current_check.started,'result',current_check.result);
  end if;
  d:=public.admin_review_detail('candidates',p_id);
  allowed:=coalesce(d->>'status'='pending' and d->>'version'=p_version
    and d#>>'{programInfo,inputChanged}' is distinct from 'true'
    and d#>>'{filterInfo,changed}' is distinct from 'true'
    and machimoa_review.candidate_quality_context(p_id,d->>'revision') is not null,false);
  if current_check.run is null then
    if allowed then return jsonb_build_object('startAllowed',true,'started',false,'result',null); end if;
    return null;
  end if;
  recovered:=current_check.result is null and current_check.quality_failure is null
    and machimoa_review.quality_run_stopped(p_id,p_version,current_check.run);
  return jsonb_build_object('result',current_check.result,'started',current_check.started,
    'lastRun',current_check.run,'pending',current_check.quality_running,
    'qualityFailure',current_check.quality_failure,'legacyRecovery',recovered,
    'retryAllowed',allowed and current_check.started and not current_check.quality_running
      and (current_check.result is not null or (not current_check.quality_retry_used
           and (current_check.quality_failure is not null or recovered))));
end $$;

-- A click carries the attempt the operator actually saw. A delayed request
-- cannot be silently converted into a new check after another tab finishes.
create function public.assistance_quality_prepare(p_id uuid,p_version text,p_run uuid,p_previous uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare receipt jsonb;
begin
  receipt:=public.assistance_read('quality',p_id,p_version);
  if p_previous is null then
    if receipt->>'startAllowed' is distinct from 'true' then return false; end if;
  elsif receipt->>'retryAllowed' is distinct from 'true'
    or (receipt->>'lastRun')::uuid is distinct from p_previous or p_previous=p_run then
    return false;
  end if;
  insert into machimoa_review.review_assistance_selections(run,item,version,quality_selected,previous_quality_run)
    values(p_run,p_id,p_version,true,p_previous) on conflict do nothing;
  return found;
end $$;
revoke all on function public.assistance_quality_prepare(uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.assistance_quality_prepare(uuid,text,uuid,uuid) to service_role;

create or replace function public.assistance_quality_prepare(p_id uuid,p_version text,p_run uuid)
returns boolean language sql security definer set search_path='' as $$
 select public.assistance_quality_prepare(p_id,p_version,p_run,null::uuid);
$$;

create or replace function public.assistance_quality_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare sel machimoa_review.review_assistance_selections; d jsonb; ctx jsonb; previous jsonb; prior machimoa_review.review_assistance;
begin
 select * into strict sel from machimoa_review.review_assistance_selections where run=p_run and quality_selected;
 perform 1 from machimoa_review.curation_candidates where id=sel.item for update;
 d:=public.admin_review_detail('candidates',sel.item);
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from sel.version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return null;end if;
 ctx:=machimoa_review.candidate_quality_context(sel.item,d->>'revision');
 if ctx is null then return null;end if;
 select review into previous from machimoa_review.seoul_ai_candidate_reviews where candidate_id=sel.item;
 if sel.previous_quality_run is null then
   insert into machimoa_review.review_assistance(kind,item,version,run,input,started,quality_running)
   values('quality',sel.item,sel.version,p_run,'{}',true,true) on conflict do nothing;
   if not found then return null;end if;
 else
   select * into strict prior from machimoa_review.review_assistance
     where (kind,item,version,run)=('quality',sel.item,sel.version,sel.previous_quality_run)
       and started and not quality_running for update;
   if prior.result is null and (prior.quality_retry_used or (prior.quality_failure is null
     and not machimoa_review.quality_run_stopped(sel.item,sel.version,prior.run))) then return null;end if;
   insert into machimoa_review.quality_history(item,version,run,result,failure,check_digest)
     values(prior.item,prior.version,prior.run,
       case when prior.quality_failure is null then prior.result end,prior.quality_failure,prior.check_digest);
   update machimoa_review.review_assistance set run=p_run,quality_running=true,
     quality_failure=null,quality_retry_used=true,check_digest=null
     where (kind,item,version)=('quality',sel.item,sel.version);
   update machimoa_review.legacy_quality_recovery l set recovered_by_run=p_run
   where (l.item,l.version)=(sel.item,sel.version) and l.verified_at is not null and l.recovered_by_run is null;
 end if;
 return jsonb_build_object('id',sel.item,'version',sel.version,'body',d#>>'{source,body}',
   'context',ctx,'previous',previous,'recordCheckEdition',true,
   'recheck',sel.previous_quality_run is not null,'content',d->'content');
exception when no_data_found then return null;
end $$;

create or replace function public.assistance_quality_failed(p_id uuid,p_version text,p_run uuid,p_reason text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  update machimoa_review.review_assistance set quality_failure=p_reason,quality_running=false
    where kind='quality' and item=p_id and version=p_version and run=p_run
      and started and (quality_running or result is null) and quality_failure is null and p_reason is not null;
  return found;
end $$;

create or replace function public.assistance_finish(p_kind text,p_id uuid,p_version text,p_run uuid,p_result jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare d jsonb;
begin
 if p_kind='quality' then
   if jsonb_typeof(p_result) is distinct from 'array' then return false;end if;
   perform 1 from machimoa_review.curation_candidates where id=p_id for update;
   d:=public.admin_review_detail('candidates',p_id);
   if d->>'status' is distinct from 'pending' or d->>'version' is distinct from p_version
     or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return false;end if;
 end if;
 update machimoa_review.review_assistance set result=p_result,quality_running=false
 where (kind,item,version,run)=(p_kind,p_id,p_version,p_run) and started and (quality_running or result is null) and quality_failure is null;
 return found;
end $$;


create function public.assistance_finish(p_kind text,p_id uuid,p_version text,p_run uuid,p_result jsonb,p_check_digest text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_kind is distinct from 'quality' or coalesce(p_check_digest,'') !~ '^[0-9a-f]{64}$' then return false;end if;
  if not public.assistance_finish(p_kind,p_id,p_version,p_run,p_result) then return false;end if;
  update machimoa_review.review_assistance set check_digest=p_check_digest
    where (kind,item,version,run)=(p_kind,p_id,p_version,p_run);
  return true;
end $$;
revoke all on function public.assistance_finish(text,uuid,text,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.assistance_finish(text,uuid,text,uuid,jsonb,text) to service_role;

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
      state:=case when receipt->>'pending'='true' then 'unknown'
        when receipt->>'qualityFailure' is not null then 'incomplete'
        when jsonb_typeof(findings)='array' then 'complete'
        when receipt->>'startAllowed'='true' then 'ready'
        when receipt->>'retryAllowed'='true' then 'incomplete'
        when receipt->>'started'='true' then 'unknown' else 'unavailable' end;
      rows:=rows||jsonb_build_array(entry||jsonb_build_object('version',d->>'version','quality',state,
        'lastRun',receipt->>'lastRun','retryAllowed',receipt->>'retryAllowed'='true',
        'retained',jsonb_typeof(findings)='array',
        'fact',jsonb_path_exists(findings,'$[*] ? (@.kind == "fact" || (@.kind == "translation" && (exists(@.patch) || @.assessment == "fact")))') is true,
        'manual',jsonb_path_exists(findings,'$[*] ? (@.kind == "evidence" || (@.kind == "translation" && !(exists(@.patch)) && (!(exists(@.assessment)) || @.assessment != "fact")))') is true,
        'style',jsonb_path_exists(findings,'$[*] ? (@.kind == "style")') is true));
    end loop;
    exit when jsonb_array_length(page)<25;
    offset_n:=offset_n+25;
  end loop;
  return rows;
end $$;
create or replace function public.quality_batch_prepare(p_run uuid,p_items jsonb) returns boolean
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
    eligible:=coalesce(case when entry->>'lastRun' is null then receipt->>'startAllowed'='true'
      else jsonb_typeof(receipt->'result')='array' and receipt->>'retryAllowed'='true'
        and receipt->>'lastRun'=entry->>'lastRun' end,false);
    insert into machimoa_review.candidate_quality_batch(run,position,item,version,title,state)
    values(p_run,n,target,entry->>'version',coalesce(d#>>'{content,titleKo}',left(entry->>'title',250),'상태가 변경된 후보'),case when eligible then 'waiting' else 'skipped' end)
    returning child into child_id;
    if eligible then
      insert into machimoa_review.review_assistance_selections(run,item,version,quality_selected,previous_quality_run)
      values(child_id,target,entry->>'version',true,(entry->>'lastRun')::uuid);
    end if;
    n:=n+1;
  end loop;
  return true;
exception when unique_violation then return false;
end $$;

create or replace function public.quality_batch_status(p_run uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',item,'title',title,'version',version,'state',state,
   'recheck',exists(select from machimoa_review.review_assistance_selections s
     where s.run=child and s.previous_quality_run is not null)) order by position),'[]')
 from machimoa_review.candidate_quality_batch where run=p_run;
$$;
commit;
