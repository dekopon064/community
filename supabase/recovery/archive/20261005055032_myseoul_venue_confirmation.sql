-- Local follow-up only. Explicit administrator confirmation is an audit fact,
-- not a manufactured source quotation. No backfill or facts schema change.
begin;
do $$ begin
 if (select md5(prosrc) from pg_proc where oid='public.admin_myseoul_program_save_v2(uuid,text,text,jsonb,uuid)'::regprocedure)
    is distinct from 'b631af200dc104a084e4b6a316d0ab40' or
    (select md5(prosrc) from pg_proc where oid='machimoa_review.myseoul_evaluate(jsonb,timestamptz)'::regprocedure)
    is distinct from '4e7932302598a2cf3d3dd1a1b5512e31' then
 raise exception 'myseoul_venue_predecessor_changed';end if;
end $$;

create table machimoa_review.myseoul_venue_confirmation_backup(
 name text primary key, definition text not null, installed text
);
alter table machimoa_review.myseoul_venue_confirmation_backup enable row level security;
revoke all on machimoa_review.myseoul_venue_confirmation_backup from public,anon,authenticated,service_role;
insert into machimoa_review.myseoul_venue_confirmation_backup(name,definition)
select oid::regprocedure::text,pg_get_functiondef(oid) from pg_proc where oid in (
 'public.admin_myseoul_program_save_v2(uuid,text,text,jsonb,uuid)'::regprocedure,
 'machimoa_review.myseoul_evaluate(jsonb,timestamptz)'::regprocedure);

alter table machimoa_review.myseoul_fact_edits add column activity_confirmed boolean not null default false;
comment on column machimoa_review.myseoul_fact_edits.activity_confirmed is
 'Server-verified submission of mode, region and venue together; distinct from original source evidence. Existing edits are not retroactively confirmed.';

create function machimoa_review.myseoul_activity_confirmed(f jsonb) returns boolean
language sql stable set search_path='' as $$
 select exists(
 select 1 from machimoa_review.admin_review_events e
 join machimoa_review.myseoul_fact_edits x on x.event_id=e.id
 join machimoa_review.source_items s on s.id=e.source_item_id and s.source_id='myseoul_program'
 join machimoa_review.source_item_program_facts p on p.source_item_id=s.id and p.revision_hash=e.revision_hash
 where e.action='save_facts' and x.activity_confirmed
 and e.revision_hash=f->>'source_revision'
 and p.observed_facts->>'official_url'=f->>'official_url'
 and x.after_patch->'delivery_mode'=f->'delivery_mode'
 and x.after_patch->'activity_region'=f->'activity_region'
 and x.after_patch->'venue'=f->'venue'
 );
$$;
revoke all on function machimoa_review.myseoul_activity_confirmed(jsonb) from public,anon,authenticated,service_role;

do $migration$
declare d text; old text; replacement text;
begin
 d:=pg_get_functiondef('machimoa_review.myseoul_evaluate(jsonb,timestamptz)'::regprocedure);
 old:='f->''activity_evidence''=''[]''::jsonb';
 replacement:='(f->''activity_evidence''=''[]''::jsonb and not machimoa_review.myseoul_activity_confirmed(f))';
 if position(old in d)=0 then raise exception 'myseoul_venue_evaluator_fragment_missing';end if;
 execute replace(d,old,replacement);

 d:=pg_get_functiondef('public.admin_myseoul_program_save_v2(uuid,text,text,jsonb,uuid)'::regprocedure);
 if position('declare item jsonb;' in d)=0 then raise exception 'myseoul_venue_save_declaration_missing';end if;
 d:=replace(d,'declare item jsonb;',E'<<myseoul_save>>\ndeclare item jsonb;');
 old:='perform machimoa_review.myseoul_validate(f);';
 replacement:=$fragment$perform machimoa_review.myseoul_validate(f);
 -- Insert the server audit in this same transaction before scoped evaluation.
 -- Only a complete, valid three-field submission can confirm a venue.
 insert into machimoa_review.admin_review_events(source_item_id,revision_hash,action,actor,note,changed_fields)
 values(p_id,p_revision,'save_facts',p_actor,'사실 확인 저장 · 시스템 처리 기록',changed) returning id into event_id;
 insert into machimoa_review.myseoul_fact_edits(event_id,before_patch,after_patch,activity_confirmed)
 values(event_id,before_patch,after_patch,
 submitted @> array['delivery_mode','activity_region','venue'] and
 f->>'delivery_mode' in ('offline','mixed') and f->>'activity_region'='capital' and btrim(f->>'venue')<>'');
$fragment$;
 if position(old in d)=0 then raise exception 'myseoul_venue_save_validation_fragment_missing';end if;
 d:=replace(d,old,replacement);
 old:=$fragment$insert into machimoa_review.admin_review_events(source_item_id,revision_hash,action,actor,note,changed_fields)
 values(p_id,p_revision,'save_facts',p_actor,'사실 확인 저장 · 시스템 처리 기록',changed||array(select 'resolved:'||q.code from unnest(resolved) q(code))) returning id into event_id;
 insert into machimoa_review.myseoul_fact_edits values(event_id,before_patch,after_patch);$fragment$;
 -- Qualify variables/columns explicitly, so UPDATE cannot target other audits.
 replacement:=$fragment$update machimoa_review.admin_review_events
 set changed_fields=changed||array(select 'resolved:'||q.code from unnest(resolved) q(code)) where id=event_id;
 update machimoa_review.myseoul_fact_edits x
 set before_patch=myseoul_save.before_patch,after_patch=myseoul_save.after_patch
 where x.event_id=myseoul_save.event_id;$fragment$;
 if position(old in d)=0 then raise exception 'myseoul_venue_save_audit_fragment_missing';end if;
 execute replace(d,old,replacement);
end $migration$;
update machimoa_review.myseoul_venue_confirmation_backup set installed=pg_get_functiondef(to_regprocedure(name));
-- CREATE OR REPLACE retains the predecessor ACLs; new helper/table are private.
commit;
