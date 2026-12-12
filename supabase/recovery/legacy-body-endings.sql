-- Test-only. psql converts CRLF to LF; the original DDL guard compares exact pg_get_functiondef bytes.
-- Recreate only the five bodies whose CRLF form is verified by the following archived migration.
do $replay$
declare v record;
begin
  for v in select prosrc,pg_get_functiondef(oid) as ddl from pg_proc where oid in (
    'machimoa_review.admin_trash_version(uuid)'::regprocedure,
    'public.admin_review_trash(integer,integer)'::regprocedure,
    'public.admin_review_exclude_reason(uuid,text,text,text,text,uuid,uuid)'::regprocedure,
    'public.admin_review_restore(uuid,text,text,uuid,uuid)'::regprocedure,
    'machimoa_review.myseoul_ai_preparation_check(uuid,text,bigint)'::regprocedure)
  loop
    execute replace(v.ddl,v.prosrc,replace(replace(v.prosrc,E'\r\n',E'\n'),E'\n',E'\r\n'));
  end loop;
end $replay$;
