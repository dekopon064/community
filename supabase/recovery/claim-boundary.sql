-- Execute in the disposable cluster only. No provider, network or production rows.
begin;
do $$
declare
    origin text;
    sid uuid;
    rev text;
    d jsonb;
    patch jsonb;
    bodies text[];
begin
    if not exists (select from (select count(*) tables, count(*) filter(where relrowsecurity) rls, md5(string_agg(relname,',' order by relname)) inventory from pg_class where relnamespace='machimoa_review'::regnamespace and relkind in ('r','p')) t
       where t.tables=91 and t.rls=89 and t.inventory='d016963753641c7f8d98a3d1738da0ee')
       or exists (select from pg_class where relnamespace='machimoa_review'::regnamespace
       and relkind='r' and not relrowsecurity and (relname not in ('candidate_quality_batch','editorial_rule_editions')
         or has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE')
         or has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE')))
    then raise exception 'table / RLS inventory mismatch'; end if;
    select array_agg(md5(replace(prosrc,chr(13),'')) order by proname)
    into bodies from pg_proc where pronamespace='machimoa_review'::regnamespace
      and proname in ('category_period_ready','claim_processing_jobs','content_filter_ready');
    if bodies is distinct from array['1a27e8df5c025efbbb684cbfa6c12bc3','7ca9b15016202e80ade56d8af28139c1','ce5d6e5c1a22e8f2336d35f9d6aa6afb']
    then raise exception 'claim dependencies drifted %', bodies; end if;
    if has_function_privilege('anon','public.claim_processing_jobs(text,integer,text,integer)','execute')
      or has_function_privilege('authenticated','public.claim_processing_jobs(text,integer,text,integer)','execute')
      or not has_function_privilege('service_role','public.claim_processing_jobs(text,integer,text,integer)','execute')
    then raise exception 'unexpected public claim ACL'; end if;
    foreach origin in array array['seoul_reservation','myseoul_program','seoul_culture_portal','youthcenter_policy','youthcenter_content'] loop
        insert into machimoa_review.ingest_sources(source_id,provider,source_kind,connector_type,enabled,permission_status,legacy_curation_source)
        values(origin,'synthetic','content','rest',true,'approved_noncommercial',origin)
        on conflict(source_id) do update set enabled=true,permission_status='approved_noncommercial';
        sid:=gen_random_uuid();
        rev:=md5(sid::text)||md5(origin);
        insert into machimoa_review.source_items(id,source_id,external_key,revision_hash,first_seen_at,last_seen_at,
            source_created_parse_status,source_updated_parse_status,disposition,min_fields,normalized_payload,has_source_url,body_usable)
        values(sid,origin,sid::text,rev,now(),now(),'missing','missing',
            case when origin like 'youthcenter%' then 'observe_only' else 'target' end,'{}',
            '{"plcyNm":"합성 정책","pstTtl":"합성 안내","plain_text":"합성 전국 정책 안내 본문이며 실제 콘텐츠가 아닙니다.","source_url":"https://example.invalid/synthetic"}',true,true);
        if origin like 'youthcenter%' then
            insert into machimoa_review.processing_jobs(source_item_id,revision_hash,processing_stage,status,queued_at,available_at,reason_codes)
            values(sid,rev,'content_review','queued',now(),now(),array['policy_lifecycle_uncertain','user_category_unconfirmed']);
            d:=public.admin_review_detail('facts',sid);
            foreach patch in array array[
                '{"productType":"policy_reference","scope":"nationwide","foreignEligibility":"eligible","evidence":"합성 전국 대상 안내"}'::jsonb,
                '{"category":"policy"}'::jsonb,'{"deadlineKind":"none"}'::jsonb] loop
                d:=public.admin_review_save_facts(sid,rev,d->>'version',(d->'facts')||patch,'00000000-0000-4000-8000-000000000001');
            end loop;
        else
            -- A current PC queue shape, with no legacy product-type approval.
            insert into machimoa_review.processing_jobs(source_item_id,revision_hash,processing_stage,status,queued_at,available_at,reason_codes)
            values(sid,rev,'ai_enrichment','queued',now(),now(),array['ready_for_ai']);
        end if;
    end loop;
end $$;
-- Counterfactual: keep all generic prerequisites, change the source only.
set local client_min_messages=notice;
savepoint widened;
do $$
declare origin text; hits int;
begin
    foreach origin in array array['seoul_reservation','myseoul_program','seoul_culture_portal'] loop
        update machimoa_review.source_items set source_id=origin where source_id='youthcenter_policy';
        select count(*) into hits from public.claim_processing_jobs('ai_enrichment',5,'synthetic-probe',600) where source_id=origin;
        raise notice 'probe % %',origin,hits;
        if hits <> (case when origin='myseoul_program' then 0 else 1 end)
        then raise exception 'generic gate boundary changed %', origin; end if;
        update machimoa_review.processing_jobs set status='queued',claimed_at=null,claimed_by=null,claim_lease_until=null
        where claimed_by='synthetic-probe';
        update machimoa_review.source_items set source_id='youthcenter_policy'
        where source_id=origin and normalized_payload->>'plcyNm'='합성 정책' and exists
        (select from machimoa_review.source_item_product_types p where p.source_item_id=source_items.id);
    end loop;
end $$;
rollback to widened;
-- PC observation fixtures
commit;
begin;
savepoint lease_test;
set local role service_role;
select 'PC_QUEUE='||public.admin_review_ai_queue(0,25,array[]::uuid[])::text;
select 'PC_QUEUE='||public.admin_review_ai_queue(0,25,array[]::uuid[])::text;
-- Let the PC claim first. The scheduled selector must not acquire any of these jobs.
do $pc$
declare item jsonb; c jsonb; sid uuid; rev text; actual int:=0;
begin
    for item in select value from jsonb_array_elements(public.admin_review_ai_queue(0,25,array[]::uuid[])->'items') loop
        sid:=(item->>'sourceItemId')::uuid;
        rev:=item->>'revision';
        case item->>'sourceName'
          when 'seoul_reservation' then c:=public.claim_seoul_program_ai_no_retry(sid,rev,'pc-ai-local',600);
          when 'myseoul_program' then c:=public.claim_myseoul_program_ai_no_retry(sid,rev,'pc-ai-local',600);
          when 'seoul_culture_portal' then c:=public.claim_queued_classification_no_retry(
            (item->>'jobId')::uuid,sid,rev,(item->>'classificationVersion')::bigint,'pc-ai-local',600);
          else continue;
        end case;
        if (case when item->>'sourceName'='seoul_culture_portal' then c->>'jobId' else c->0->>'jobId' end) is distinct from item->>'jobId' then
            raise exception 'PC claim rejected for %',item->>'sourceName'; end if;
        actual:=actual+1;
    end loop;
    if actual<>3 then raise exception 'PC expected 3, got %',actual; end if;
    if (select array_agg(source_id order by source_id) from public.claim_processing_jobs('ai_enrichment',5,'synthetic-post-pc',600))
       is distinct from array['youthcenter_content','youthcenter_policy'] then raise exception 'overlapping claims'; end if;
end $pc$;
rollback to lease_test;
update machimoa_review.processing_jobs set status='failed' where processing_stage='ai_enrichment';
set local role service_role;
do $$ begin
    if exists(select from public.claim_processing_jobs('ai_enrichment',5,'synthetic-failed',600))
    then raise exception 'retried a failed job'; end if;
end $$;
rollback to lease_test;
-- Artificial inconsistency: same revision already has a candidate but a queue row is open.
insert into machimoa_review.curation_candidates(source,source_item_id,source_revision_hash,slug,title,summary,content,raw_payload,ai_status)
select 'youthcenter',external_key,revision_hash,'synthetic-existing','title','summary','content','{}','success'
from machimoa_review.source_items where source_id='youthcenter_policy';
select 'prior-candidate',source_id from public.claim_processing_jobs('ai_enrichment',5,'synthetic-prior',600);
rollback to lease_test;
update machimoa_review.processing_jobs set status='completed',completed_at=now() where processing_stage='ai_enrichment';
set local role service_role;
do $$ begin
    if exists(select from public.claim_processing_jobs('ai_enrichment',5,'synthetic-completed',600))
    then raise exception 'repeated a completed job'; end if;
end $$;
rollback to lease_test;
set local role service_role;
do $$
declare picked text[];
begin
    select array_agg(source_id order by source_id) into picked
    from public.claim_processing_jobs('ai_enrichment',5,'synthetic-scheduled',600);
    if picked is distinct from array['youthcenter_content','youthcenter_policy'] then
        raise exception 'unexpected scheduled sources %',picked; end if;
    if exists(select from public.claim_processing_jobs('ai_enrichment',1,'synthetic-dispatch',600))
    then raise exception 'unexpected second claim'; end if;
end $$;
reset role;
update machimoa_review.processing_jobs set claimed_at=now()-interval '1 hour',claim_lease_until=now()-interval '1 minute'
where claimed_by='synthetic-scheduled';
-- Seed the prior-capture branch for one job only. Policy/reference jobs here have no filter.
insert into machimoa_review.source_item_content_filters(source_item_id,revision_hash,data,observed_data,origins,evidence,source_binding)
select id,revision_hash,'{}','{}','{}','{}','{}' from machimoa_review.source_items where source_id='youthcenter_content';
insert into machimoa_review.content_filter_claim_inputs(job_id,claimed_at,lease_until,worker_id,source_item_id,revision_hash,filter_version,data)
select j.id,j.claimed_at,j.claim_lease_until,j.claimed_by,s.id,j.revision_hash,1,'{}'
from machimoa_review.processing_jobs j join machimoa_review.source_items s on s.id=j.source_item_id
where s.source_id='youthcenter_content' and j.claimed_by='synthetic-scheduled';
set local role service_role;
do $$
declare picked text[];
begin
    select array_agg(source_id) into picked from public.claim_processing_jobs('ai_enrichment',5,'synthetic-expired',600);
    if picked is distinct from array['youthcenter_policy'] then raise exception 'unexpected reclaim %',picked; end if;
end $$;
rollback to lease_test;
set local role service_role;
-- Hold one uncommitted claim while a second session competes for the same queue.
select source_id from public.claim_processing_jobs('ai_enrichment',1,'synthetic-owner',600);
\! psql -X -h /tmp -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 -c "set statement_timeout='4s'; set role service_role; select source_id from public.claim_processing_jobs('ai_enrichment',5,'synthetic-peer',600)"
reset role;
do $$ begin
    if (select count(*) from machimoa_review.processing_jobs where claimed_by='synthetic-owner')<>1
       or (select count(*) from machimoa_review.processing_jobs where claimed_by='synthetic-peer')<>1
    then raise exception 'parallel claim did not isolate the locked job'; end if;
end $$;
rollback;
