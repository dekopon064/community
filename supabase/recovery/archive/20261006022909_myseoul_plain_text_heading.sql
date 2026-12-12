-- Guarded My-only plain-text inspection. No data/source/permission changes.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $$ begin
 if current_user<>'postgres' then raise exception 'postgres_required';end if;
 if (select md5(prosrc) from pg_proc where oid=to_regprocedure('machimoa_review.myseoul_validate(jsonb)')) is distinct from '7c96b470baf2fbc3b359d4c74a459b23' then raise exception 'myseoul_heading_predecessor_changed';end if;
 if (select md5(prosrc) from pg_proc where oid=to_regprocedure('machimoa_review.myseoul_strings(jsonb)')) is distinct from '1a464e4440d73ffe0d0bc80433fb9673' then raise exception 'myseoul_heading_predecessor_changed';end if;
end $$;

-- This validates inert TEXT; it does not sanitize HTML or permit HTML rendering.
-- Known HTML/SVG/MathML tags, declarations, closing/self-closing tags,
-- attributes/quotes and ambiguous single-word/custom-element forms stay blocked.
-- Unregistered multiword bracket headings with plain text stay verbatim.
create function machimoa_review.myseoul_has_markup(v text) returns boolean
language plpgsql immutable set search_path='' as $helper$
declare token text[]; heading text; name text;
begin
 if v is null then return false;end if;
 for token in select regexp_matches(v,'<[/!A-Za-z][^>]*>','g') loop
 heading:=token[1];
 name:=lower(substring(heading from '^<([A-Za-z][A-Za-z0-9]*)'));
 if name=any(array[
 'a','abbr','acronym','address','applet','area','article','aside','audio','b','base','basefont','bdi','bdo','bgsound','big','blink','blockquote','body','br','button',
 'canvas','caption','center','cite','code','col','colgroup','command','content','data','datalist','dd','del','details','dfn','dialog','dir','div','dl','dt','em','embed',
 'fieldset','figcaption','figure','font','footer','form','frame','frameset','h1','h2','h3','h4','h5','h6','head','header','hgroup','hr','html','i','iframe','image','img','input','ins',
 'kbd','keygen','label','legend','li','link','listing','main','map','mark','marquee','math','menu','menuitem','meta','meter','multicol','nav','nextid','nobr','noembed','noframes','noscript',
 'object','ol','optgroup','option','output','p','param','picture','plaintext','portal','pre','progress','q','rb','rp','rt','rtc','ruby','s','samp','script','search','section','select','shadow',
 'slot','small','source','spacer','span','strike','strong','style','sub','summary','sup','svg','table','tbody','td','template','textarea','tfoot','th','thead','time','title','tr','track','tt','u','ul','var','video','wbr','xmp',
 'animate','animatemotion','animatetransform','circle','clippath','defs','desc','ellipse','filter','foreignobject','g','line','lineargradient','marker','mask','metadata','mpath','path','pattern','polygon','polyline','radialgradient','rect','set','stop','switch','symbol','text','textpath','tspan','use','view',
 'feblend','fecolormatrix','fecomponenttransfer','fecomposite','feconvolvematrix','fediffuselighting','fedisplacementmap','fedistantlight','fedropshadow','feflood','fefunca','fefuncb','fefuncg','fefuncr','fegaussianblur','feimage','femerge','femergenode','femorphology','feoffset','fepointlight','fespecularlighting','fespotlight','fetile','feturbulence',
 'annotation','annotation-xml','maction','menclose','merror','mfenced','mfrac','mglyph','mi','mlabeledtr','mmultiscripts','mn','mo','mover','mpadded','mphantom','mroot','mrow','ms','mspace','msqrt','mstyle','msub','msubsup','msup','mtable','mtd','mtext','mtr','munder','munderover','semantics'])
 or heading !~ '^<[A-Za-z][A-Za-z0-9]*[[:space:]]+[^<>"''=/\`]+>$'
 or heading ~ '^<[A-Za-z][A-Za-z0-9]*[[:space:]]+>$'
 or heading ~ '[[:cntrl:]]' or strpos(heading,chr(92))>0
 or heading ~* '[[:space:]](on[a-z]+|xmlns|allowfullscreen|async|autofocus|autoplay|checked|controls|default|defer|disabled|enabled|formnovalidate|hidden|inert|ismap|itemscope|loop|multiple|muted|nomodule|novalidate|open|playsinline|readonly|required|reversed|selected)([[:space:]>]|$)'
 then return true;end if;
 end loop;
 return false;
end $helper$;
revoke all on function machimoa_review.myseoul_has_markup(text) from public,anon,authenticated,service_role;

create table machimoa_review.myseoul_plain_text_heading_backup(
 name text primary key,definition text not null,installed text
);
alter table machimoa_review.myseoul_plain_text_heading_backup enable row level security;
revoke all on machimoa_review.myseoul_plain_text_heading_backup from public,anon,authenticated,service_role;
insert into machimoa_review.myseoul_plain_text_heading_backup(name,definition)
select oid::regprocedure::text,pg_get_functiondef(oid) from pg_proc where oid in
 ('machimoa_review.myseoul_validate(jsonb)'::regprocedure,'machimoa_review.myseoul_strings(jsonb)'::regprocedure);

-- Patch only the original predicates; CREATE OR REPLACE preserves existing ACLs.
do $patch$
declare d text;old text;replacement text;r record;
begin
 d:=pg_get_functiondef('machimoa_review.myseoul_validate(jsonb)'::regprocedure);
 old:='(f->>k) ~ ''<[/!A-Za-z][^>]*>''';replacement:='machimoa_review.myseoul_has_markup(f->>k)';
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'myseoul_heading_scalar_match';end if;d:=replace(d,old,replacement);
 old:='(f->>''source_category'') ~ ''<[/!A-Za-z][^>]*>''';replacement:='machimoa_review.myseoul_has_markup(f->>''source_category'')';
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'myseoul_heading_category_match';end if;d:=replace(d,old,replacement);
 old:='entry->>''value'' ~ ''<[/!A-Za-z][^>]*>''';replacement:='machimoa_review.myseoul_has_markup(entry->>''value'')';
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'myseoul_heading_evidence_match';end if;execute replace(d,old,replacement);
 d:=pg_get_functiondef('machimoa_review.myseoul_strings(jsonb)'::regprocedure);
 old:='(x#>>''{}'') ~ ''<[/!A-Za-z][^>]*>''';replacement:='machimoa_review.myseoul_has_markup(x#>>''{}'')';
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'myseoul_heading_array_match';end if;execute replace(d,old,replacement);
 for r in select name from machimoa_review.myseoul_plain_text_heading_backup loop
 update machimoa_review.myseoul_plain_text_heading_backup set installed=pg_get_functiondef(to_regprocedure(r.name)) where name=r.name;
 end loop;
 insert into machimoa_review.myseoul_plain_text_heading_backup(name,definition,installed)
 values('machimoa_review.myseoul_has_markup(text)','',pg_get_functiondef('machimoa_review.myseoul_has_markup(text)'::regprocedure));
end $patch$;
commit;
