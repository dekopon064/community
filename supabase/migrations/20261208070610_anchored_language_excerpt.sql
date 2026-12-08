begin;
-- Keep the existing receipt and its grants. Only anchored Japanese language
-- diagnostics may carry this small vocabulary; all other fields use the old gate.
alter function machimoa_review.valid_program_failure_detail(jsonb) rename to before_language_excerpt_detail;
create function machimoa_review.valid_program_failure_detail(d jsonb) returns boolean
language sql immutable set search_path='' as $$
 select case when d->>'rule'='translation_language' and d->>'reason'='untranslated_hangul'
     and d#>>'{location,field}' in ('title_ja','content_ja') and d#>'{location,column}' is not null
     and d ? 'jaExcerpt'
   then not d ? 'koExcerpt' and jsonb_typeof(d->'jaExcerpt')='string'
     and length(d->>'jaExcerpt') between 1 and 64 and octet_length(d::text)<=4096
     and d->>'jaExcerpt' ~ '^(?:ご確認ください|してください|となります|できます|されます|あります|について|についての|となる|とする|します|ません|ください|当日|会場|体験|入場|公演|受付|申込|案内|予約|開始|時間|終了|観覧|参加|対象|料金|無料|有料|展示|運営|開催|場所|日程|詳細|です|ます|から|まで|その|には|へ|は|の|を|に|が|と|で|も|、|。|「|」|・| )*(?:안내|예약|신청|접수|관람객|관람|입장|공연장|공연|공연시간|개막공연|개막식|폐막식|개막|폐막|행사장|행사|공연자|참가자|수강생|참가|참여|일정|운영|시간|기간|프로그램|체험|전시|무용|전통무용|전통춤|춤|무료|유료|한국어|해설|당일|사전예약|좌석|공예|무대|강좌|교육|평일|주말|야외|실내|입구|출구|현장)(?:으로|에서|에는|은|는|이|가|을|를|에|의|과|와|로)?(?:ご確認ください|してください|となります|できます|されます|あります|について|についての|となる|とする|します|ません|ください|当日|会場|体験|入場|公演|受付|申込|案内|予約|開始|時間|終了|観覧|参加|対象|料金|無料|有料|展示|運営|開催|場所|日程|詳細|です|ます|から|まで|その|には|へ|は|の|を|に|が|と|で|も|、|。|「|」|・| )*$'
     and machimoa_review.before_language_excerpt_detail(d-'jaExcerpt')
   when d ? 'scopeLabel' then d->>'rule'='dated_schedule_clock' and jsonb_typeof(d->'scopeLabel')='string'
     and d->>'scopeLabel' ~ '^(공연|전시|장소|프로그램|홀|관)( [A-Z0-9]{1,3})?$' and octet_length(d::text)<=4096
     and machimoa_review.before_language_excerpt_detail(d-'scopeLabel')
   else machimoa_review.before_language_excerpt_detail(d) end
$$;
revoke all on function machimoa_review.valid_program_failure_detail(jsonb) from public,anon,authenticated,service_role;
commit;
