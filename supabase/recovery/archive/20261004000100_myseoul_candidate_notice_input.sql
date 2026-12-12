-- Read-only, generation snapshot projection for NON-BLOCKING My notices.
-- No candidate/facts/job writes and no changes to publish/finish contracts.
begin;
create function public.admin_myseoul_candidate_notice_input(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('candidateId',m.candidate_id,'source','myseoul_program',
   'revision',m.revision_hash,'factsVersion',m.facts_version,'schema',m.schema_version,'profile',m.profile,
   'facts',coalesce((select jsonb_object_agg(key,value) from jsonb_each(m.input_facts)
     where key in ('target','conditions','age','companion','language','residence','qualification_note',
       'venue','fees','periods','session_evidence','meeting_evidence','application_methods','application_links','source_status')),'{}'::jsonb))
 from machimoa_review.program_candidate_inputs m
 join machimoa_review.curation_candidates c on c.id=m.candidate_id
 join machimoa_review.source_items s on s.id=m.source_item_id
 where m.candidate_id=p_id and c.source='myseoul_program' and s.source_id='myseoul_program'
   and c.source_item_id=s.external_key and c.source_revision_hash=m.revision_hash
   and m.schema_version='myseoul-program-facts-v1-local' and m.profile='myseoul-program-v1-local';
$$;
revoke all on function public.admin_myseoul_candidate_notice_input(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_myseoul_candidate_notice_input(uuid) to service_role;
notify pgrst,'reload schema';
commit;
