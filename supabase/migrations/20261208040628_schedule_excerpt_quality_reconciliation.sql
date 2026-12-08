begin;
set local lock_timeout='5s';
-- Freeze only already outstanding runs. New ambiguous responses remain blocked.
create table machimoa_review.legacy_quality_recovery (
 item uuid not null, version text not null, original_run uuid not null,
 evidence_ref text, verified_at timestamptz, recovered_by_run uuid,
 primary key (item,version,original_run)
);
alter table machimoa_review.legacy_quality_recovery enable row level security;
revoke all on machimoa_review.legacy_quality_recovery from public,anon,authenticated,service_role;
insert into machimoa_review.legacy_quality_recovery(item,version,original_run)
select item,version,run from machimoa_review.review_assistance
where kind='quality' and started and result is null and quality_failure is null and not quality_retry_used;

-- Database owner only. An independent record must establish termination of the
-- original request and its worker. Neither elapsed time nor absence of a result suffices.
create function machimoa_review.confirm_stopped_quality_run(p_id uuid,p_version text,p_original_run uuid,p_evidence_ref text)
returns boolean language plpgsql set search_path='' as $$
begin
 if p_evidence_ref is null or p_evidence_ref !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{4,127}$' then return false; end if;
 update machimoa_review.legacy_quality_recovery l
 set verified_at=clock_timestamp(),evidence_ref=p_evidence_ref
 where (l.item,l.version,l.original_run)=(p_id,p_version,p_original_run)
 and l.verified_at is null and exists(select from machimoa_review.review_assistance a
 where (a.kind,a.item,a.version,a.run)=('quality',l.item,l.version,l.original_run)
 and a.started and a.result is null and a.quality_failure is null and not a.quality_retry_used);
 return found;
end $$;
revoke all on function machimoa_review.confirm_stopped_quality_run(uuid,text,uuid,text) from public,anon,authenticated,service_role;
create function machimoa_review.quality_run_stopped(p_id uuid,p_version text,p_original_run uuid)
returns boolean language sql stable set search_path='' as $$
 select exists(select from machimoa_review.legacy_quality_recovery
 where (item,version,original_run)=(p_id,p_version,p_original_run) and verified_at is not null and recovered_by_run is null)
$$;
revoke all on function machimoa_review.quality_run_stopped(uuid,text,uuid) from public,anon,authenticated,service_role;
create or replace function public.assistance_read(p_kind text,p_id uuid,p_version text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('result',result,'started',started,'qualityFailure',quality_failure,
   'legacyRecovery',kind='quality' and started and result is null and quality_failure is null and machimoa_review.quality_run_stopped(item,version,run),
   'retryAllowed',kind='quality' and started and result is null and (quality_failure is not null or machimoa_review.quality_run_stopped(item,version,run)) and not quality_retry_used)
 from machimoa_review.review_assistance where (kind,item,version)=(p_kind,p_id,p_version)
$$;

create or replace function public.assistance_quality_prepare(p_id uuid,p_version text,p_run uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare d jsonb:=public.admin_review_detail('candidates',p_id);
begin
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from p_version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return false;end if;
 insert into machimoa_review.review_assistance_selections(run,item,version)
 select p_run,item,version from machimoa_review.review_assistance where kind='quality' and
   item=p_id and version=p_version and result is null and (quality_failure is not null or machimoa_review.quality_run_stopped(item,version,run)) and not quality_retry_used
 on conflict do nothing;
 return found;
end $$;

create or replace function public.assistance_quality_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare sel machimoa_review.review_assistance_selections; d jsonb; ctx jsonb; previous jsonb;
begin
 select * into strict sel from machimoa_review.review_assistance_selections where run=p_run;
 perform 1 from machimoa_review.curation_candidates where id=sel.item for update;
 d:=public.admin_review_detail('candidates',sel.item);
 if d->>'status' is distinct from 'pending' or d->>'version' is distinct from sel.version
   or d#>>'{programInfo,inputChanged}'='true' or d#>>'{filterInfo,changed}'='true' then return null;end if;
 select a.input_context into ctx from (
   select job_id,claimed_at from machimoa_review.review_classification_candidates where candidate_id=sel.item
   union select job_id,claimed_at from machimoa_review.program_candidate_inputs where candidate_id=sel.item
 ) c join machimoa_review.seoul_ai_no_retry_attempts a using(job_id,claimed_at)
 where a.revision_hash=d->>'revision';
 if ctx is null then return null;end if;
 select review into previous from machimoa_review.seoul_ai_candidate_reviews where candidate_id=sel.item;
 update machimoa_review.review_assistance set quality_retry_used=true,quality_failure=null,run=p_run
 where kind='quality' and item=sel.item and version=sel.version and started and result is null
 and (quality_failure is not null or machimoa_review.quality_run_stopped(item,version,run)) and not quality_retry_used;
 if not found then return null;end if;
 update machimoa_review.legacy_quality_recovery l set recovered_by_run=p_run
 where (l.item,l.version)=(sel.item,sel.version) and l.verified_at is not null and l.recovered_by_run is null;
 return jsonb_build_object('id',sel.item,'version',sel.version,'body',d#>>'{source,body}',
   'context',ctx,'previous',previous,'content',d->'content');
exception when no_data_found then return null;
end $$;

alter function machimoa_review.valid_program_failure_detail(jsonb) rename to before_schedule_excerpt_detail;
create function machimoa_review.valid_program_failure_detail(d jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare k text; v text;
begin
 foreach k in array array['koExcerpt','jaExcerpt'] loop
   if d ? k then
     v:=d->>k;
     if d->>'rule' not in ('cell_date_time','period_date_time','calendar_date','calendar_weekday','clock','date_year','dated_schedule_clock','translation_language','translation_currency','fee_amount','quantity','official_link','session_number','participation_constraint','opaque_numeric_identifier','per_session','per_person','duration_minutes','session_allocation','table_role_label','weekday_cell','weekday_label') or jsonb_typeof(d->k)<>'string' or length(v) not between 1 and 64
       or v ~ '[[:cntrl:]]|[0-9]{5}|[0-9]{2,4}[- ][0-9]{3,4}[- ][0-9]{4}'
       or v !~ '[[:alnum:]가-힣一-龯ぁ-ヿ]' or v !~ '^(クリスマスイブ|プログラム|開幕公演|개막공연|성탄전야|프로그램|FRI|MON|SAT|SUN|THU|TUE|WED|します|금요일|목요일|수요일|월요일|일요일|입니다|토요일|합니다|화요일|から|です|まで|会場|体験|入場|公演|午前|午後|平日|日時|日程|時間|曜日|毎日|終了|翌日|観覧|週末|運営|閉場|閉幕|開場|開始|開幕|개막|개장|공연|관람|까지|다음|매일|부터|시간|시작|오전|오후|운영|익일|일시|일정|입장|장소|종료|주말|체험|평일|폐막|폐장|행사|に|は|分|土|年|日|時|月|木|水|火|金|금|날|년|는|목|분|수|시|에|월|은|일|토|화|[0-9]{4} ?[년年] ?[0-9]{1,2} ?[월月] ?[0-9]{1,2} ?[일日]|[0-9]{1,2} ?[월月] ?[0-9]{1,2} ?[일日]|[0-9]{4}[./-] ?[0-9]{1,2}[./-] ?[0-9]{1,2}|[0-9]{1,2}[./][0-9]{1,2}|[0-9]{1,2}:[0-9]{2}|[0-9]{1,2}[시時]([0-9]{1,2}[분分])?|[ .,:/()（）~〜～·、–-])+$' then return false; end if;
   end if;
 end loop;
 return octet_length(d::text)<=4096 and machimoa_review.before_schedule_excerpt_detail(d-array['koExcerpt','jaExcerpt']);
end $$;
revoke all on function machimoa_review.valid_program_failure_detail(jsonb) from public,anon,authenticated,service_role;
commit;
