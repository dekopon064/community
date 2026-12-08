begin;
set local lock_timeout='5s';

-- Classifications and native facts have independent owners. Read the same
-- evidence for the review preview and again under the save transaction's lock.
create function machimoa_review.seoul_classified_participation(p_id uuid)
returns text language plpgsql stable set search_path='' as $$
declare s machimoa_review.source_items%rowtype; c machimoa_review.review_classifications%rowtype;
  pf machimoa_review.source_item_program_facts%rowtype; body text; title text;
  provider text := '(강사|지도자|운영자|운영[[:space:]]*(기관|업체)|수탁[[:space:]]*기관|진행자)';
  recruiting text := '(모집|채용|선발|공모|구인|위탁|초빙|구합니다|찾습니다|모십니다)';
begin
  select * into s from machimoa_review.source_items where id=p_id and source_id='seoul_reservation';
  if not found then return null; end if;
  select * into c from machimoa_review.review_classifications where source_item_id=p_id and revision_hash=s.revision_hash;
  if not found or c.facts->>'category' <> 'program' or c.facts->>'productType' <> 'event_program'
    or c.native_snapshot is distinct from machimoa_review.classification_native(p_id) then return null; end if;
  select * into pf from machimoa_review.source_item_program_facts where source_item_id=p_id and revision_hash=s.revision_hash;
  if not found or pf.manual_excluded or pf.facts->>'content_kind' is distinct from 'unknown'
    or not exists(select from machimoa_review.processing_jobs where source_item_id=p_id and revision_hash=s.revision_hash
      and processing_stage='content_review' and status='queued' and 'program_purpose_unconfirmed'=any(reason_codes))
    then return null; end if;
  body:=coalesce(s.normalized_payload->>'program_text','');
  title:=coalesce(s.normalized_payload->>'title','');
  if concat_ws(E'\n',title,body) ~ ('(지원|신청|응시)[[:space:]]*(대상|자격|분야)[[:space:]]*[:：][[:space:]]*'||provider)
    or concat_ws(E'\n',title,body) ~ (provider||'[[:space:]]*(를|을|님을|진)?[[:space:]]*(공개|신규|추가|공개경쟁)?[[:space:]]*'||recruiting||'|'||recruiting||'[[:space:]]*(대상|분야|부문)?[[:space:]:：-]*'||provider)
    or s.normalized_payload#>>'{image_alt_evidence,recruitment}'='true' then return 'provider_review'; end if;
  if body ~ '(참가자|참여자|수강생)[[:space:]]*(를|을)?[[:space:]]*모집[[:space:]]*(대상)?[[:space:]]*(미정|예정|하지[[:space:]]*않|안[[:space:]]*함)'
    or body='' or pf.facts->>'description' is distinct from body
    or exists(select from machimoa_review.admin_review_events where source_item_id=p_id and revision_hash=s.revision_hash
        and changed_fields && array['content_kind','resolved:program_purpose_unconfirmed'])
    or not coalesce(machimoa_review.seoul_program_source_participation(c.filters,pf.facts,s.normalized_payload,true),false)
    then return 'review'; end if;
  -- An individual can apply for a teaching job too. Require participant-side
  -- booking evidence in addition to the saved actor and existing safety rules.
  if body ~ '(참가자|참여자|수강생)[[:space:]]*(를|을)?[[:space:]]*모집|선착순[[:space:]]*(수강|참가|체험)[[:space:]]*(신청|접수)'
    or (body ~ '(수강생|참가자|참여자)' and body ~ '(체험비|수강료|참가비)[[:space:]]*(를|을)?[[:space:]]*(입금|결제|납부)')
    or (body ~ '(교육|체험|강좌|수업)[[:space:]]*(신청|예약)[[:space:]]*(방법|안내|대상)' and body ~ '(수강생|참가자|참여자|수강료|체험비)')
    then return 'supported'; end if;
  return 'review';
end $$;
revoke all on function machimoa_review.seoul_classified_participation(uuid) from public,anon,authenticated,service_role;

alter function public.admin_program_detail(uuid) rename to before_classified_participation_detail;
alter function public.before_classified_participation_detail(uuid) set schema machimoa_review;
revoke all on function machimoa_review.before_classified_participation_detail(uuid) from public,anon,authenticated,service_role;
create function public.admin_program_detail(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select machimoa_review.before_classified_participation_detail(p_id)
    || jsonb_build_object('participationReview',machimoa_review.seoul_classified_participation(p_id))
$$;

create function public.admin_save_classified_participation(p_id uuid,p_revision text,p_version text,p_actor uuid,p_decision text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s machimoa_review.source_items%rowtype; detail jsonb; c jsonb; new_facts jsonb; remaining text[];
begin
  select * into s from machimoa_review.source_items where id=p_id and source_id='seoul_reservation' for update;
  if not found or s.revision_hash is distinct from p_revision then raise sqlstate 'PT409' using message='source_revision_conflict'; end if;
  perform 1 from machimoa_review.processing_jobs where source_item_id=p_id order by id for update;
  detail:=public.admin_program_detail(p_id);
  c:=public.admin_review_classification_detail(p_id);
  if p_actor is null or detail->>'version' is distinct from p_version or detail->>'status'<>'open'
    or not (c->>'editable')::boolean or detail->>'participationReview' is null
    or machimoa_review.ai_recheck_pending(p_id,p_revision) or machimoa_review.admin_trash_pending(p_id,p_revision)
    or not exists(select from machimoa_review.ingest_sources where source_id=s.source_id and enabled
      and permission_status in ('approved_noncommercial','approved_commercial') for share)
    or exists(select from machimoa_review.processing_jobs where source_item_id=p_id and
      (status='claimed' or revision_hash=p_revision and processing_stage='ai_enrichment'))
    or exists(select from machimoa_review.curation_candidates where machimoa_review.canonical_source_id(source)=s.source_id
      and source_item_id=s.external_key and (source_revision_hash=p_revision or review_status in ('pending','published')))
    then raise sqlstate 'PT409' using message='program_version_conflict'; end if;
  if p_decision is null or not ((p_decision='evidence' and detail->>'participationReview'='supported')
    or (p_decision='participant' and detail->>'participationReview'='review')) then
    raise sqlstate 'PT422' using message='participation_not_confirmed'; end if;
  select jsonb_set(facts,'{content_kind}','"program"') into strict new_facts from machimoa_review.source_item_program_facts
    where source_item_id=p_id and revision_hash=p_revision for update;
  perform machimoa_review.program_validate(new_facts);
  update machimoa_review.source_item_program_facts set facts=new_facts,
    result=machimoa_review.program_evaluate(new_facts,statement_timestamp()),facts_version=facts_version+1,
    updated_by=p_actor,updated_at=clock_timestamp()
    where source_item_id=p_id and revision_hash=p_revision;
  insert into machimoa_review.admin_review_events(source_item_id,revision_hash,action,actor,note,changed_fields)
    values(p_id,p_revision,'save_facts',p_actor,case p_decision when 'evidence' then '저장된 신청 주체와 원문에서 참가자 모집 확인' else '운영자가 참가자 모집으로 확인' end,array['content_kind']);
  update machimoa_review.review_classifications set native_snapshot=machimoa_review.classification_native(p_id)
    where source_item_id=p_id and revision_hash=p_revision;
  select array(select distinct r from unnest(array_remove(j.reason_codes,'program_purpose_unconfirmed') ||
    machimoa_review.classification_reasons(p_id,c->'facts')) r order by r) into remaining
    from machimoa_review.processing_jobs j where source_item_id=p_id and revision_hash=p_revision and processing_stage='content_review' and status='queued';
  update machimoa_review.processing_jobs set reason_codes=remaining,
    status=case when cardinality(remaining)=0 then 'completed' else 'queued' end,
    completed_at=case when cardinality(remaining)=0 then clock_timestamp() end
    where source_item_id=p_id and revision_hash=p_revision and processing_stage='content_review' and status='queued';
  c:=public.admin_review_classification_detail(p_id);
  if (c->>'ready')::boolean then
    perform machimoa_review.classification_validate(c->'facts',c->'filters');
    perform public.admin_queue_confirmed_classification(p_id,p_revision,(c->>'classificationVersion')::bigint,c->>'version');
  end if;
  return public.admin_program_detail(p_id);
end $$;
revoke all on function public.admin_program_detail(uuid),public.admin_save_classified_participation(uuid,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.admin_program_detail(uuid),public.admin_save_classified_participation(uuid,text,text,uuid,text) to service_role;
commit;
