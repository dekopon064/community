-- Project only the collected event links from the same observation as the reasons.
-- No writes to observations, classification, or review versions.
do $migration$
declare
  definition text := pg_get_functiondef('machimoa_review.admin_review_item(text,uuid)'::regprocedure);
  anchor text := $old$'matches',obs.matches,'observedRevision',obs.revision$old$;
begin
  if array_length(string_to_array(definition,anchor),1) <> 2 then
    raise exception 'unexpected culture portal review projection';
  end if;
  execute replace(definition,anchor,anchor || $new$,'officialLinks',obs.event->'official_links'$new$);
end $migration$;
