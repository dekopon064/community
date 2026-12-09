begin;
set local lock_timeout='5s';

-- Terminal failures may be retried by a new explicit request. An unresolved
-- attempt still requires independent verification and cannot be replayed.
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
      and (current_check.result is not null or current_check.quality_failure is not null
           or (not current_check.quality_retry_used and recovered)));
end $$;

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
   if prior.result is null and prior.quality_failure is null and
     (prior.quality_retry_used or not machimoa_review.quality_run_stopped(sel.item,sel.version,prior.run))
     then return null;end if;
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
      else receipt->>'retryAllowed'='true'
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

commit;
