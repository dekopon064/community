begin;
alter function machimoa_review.valid_program_failure_detail(jsonb) rename to before_excerpt_omission_detail;
create function machimoa_review.valid_program_failure_detail(d jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare
 base jsonb := d - array['koCandidateQuotes','jaCandidateQuotes'];
 side text; readings jsonb; quotes jsonb; quote jsonb;
begin
 if octet_length(d::text)>4096 then return false; end if;
 if base is distinct from d then
   if base->>'rule' is distinct from 'dated_schedule_clock' or base->>'reason' is distinct from 'ambiguous'
      or machimoa_review.before_excerpt_omission_detail(base) is distinct from true then return false; end if;
   foreach side in array array['ko','ja'] loop
     quotes := d->(side||'CandidateQuotes');
     if quotes is null then continue; end if;
     readings := base->(case when side='ko' then 'expected' else 'actual' end);
     if jsonb_typeof(quotes) is distinct from 'array' or jsonb_typeof(readings) is distinct from 'array'
       then return false; end if;
     if jsonb_array_length(quotes) not between 1 and 6
        or jsonb_array_length(quotes)<>jsonb_array_length(readings) then return false; end if;
     for quote in select value from jsonb_array_elements(quotes) loop
       if quote <> 'null'::jsonb and (jsonb_typeof(quote)<>'string' or
         machimoa_review.before_excerpt_omission_detail(base||jsonb_build_object(side||'Excerpt',quote)) is distinct from true)
         then return false; end if;
     end loop;
   end loop;
   return true;
 end if;
 return case when d ? 'excerptOmission' then coalesce(
   d->>'rule'='translation_language' and d->>'reason'='untranslated_hangul'
   and d#>>'{location,field}' in ('title_ja','content_ja')
   and (d#>>'{location,column}') ~ '^[1-9][0-9]{0,5}$'
   and not (d ?| array['koExcerpt','jaExcerpt'])
   and d->>'excerptOmission' in ('protected_line','outside_vocabulary')
   and octet_length(d::text)<=4096
   and machimoa_review.before_excerpt_omission_detail(d-'excerptOmission'), false)
 else machimoa_review.before_excerpt_omission_detail(d) end;
end $$;
revoke all on function machimoa_review.valid_program_failure_detail(jsonb) from public,anon,authenticated,service_role;
commit;
