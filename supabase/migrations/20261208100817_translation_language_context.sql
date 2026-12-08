begin;
alter function machimoa_review.valid_program_failure_detail(jsonb) rename to before_language_context_detail;
create function machimoa_review.valid_program_failure_detail(d jsonb) returns boolean
language sql immutable set search_path='' as $$
 select case when d ? 'languageContext' then coalesce(
   octet_length(d::text) <= 4096
   and d->>'rule'='translation_language' and d->>'reason'='untranslated_hangul'
   and d#>>'{location,field}'='content_ja'
   and (d#>>'{location,line}') ~ '^[1-9][0-9]{0,5}$'
   and (d#>>'{location,column}') ~ '^[1-9][0-9]{0,5}$'
   and d->>'languageContext' in ('summary','audience','schedule','main','application','application_unmatched_literal','unknown')
   and machimoa_review.before_language_context_detail(d-'languageContext'),false)
 else machimoa_review.before_language_context_detail(d) end
$$;
revoke all on function machimoa_review.valid_program_failure_detail(jsonb) from public,anon,authenticated,service_role;
commit;
