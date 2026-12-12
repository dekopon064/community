"""Synthetic observations for the three PC sources. No collection, providers or saved files."""
import json
from test_program_db import fixtures as seoul
from test_myseoul_db import fixtures as myseoul
from test_culture_portal import URL, assess, html, parse_detail


def value(data):
    return "'" + json.dumps(data, ensure_ascii=False).replace("'", "''") + "'::jsonb"


def seed():
    item = seoul(storage=True)[0]['item']
    item['program_facts'].update(missing=[], conflicts=[])
    for key in item['program_facts']['periods']:
        day = '2020-01-01' if key.endswith('BGNDT') else '2099-10-15'
        item['program_facts']['periods'][key] = dict(raw=day, value=day, status='ok', precision='day')
    other = myseoul()['fixtures'][0]['item']
    facts = other['myseoul_facts']
    facts.update(public_category='program', issues=[])
    for group in ['application', 'operation']:
        for period in facts['periods'][group]:
            period.update(status='ok', endpoints=[dict(value=v, precision='day') for v in ['2020-01-01','2099-10-15']])
    page = html(hours='15:00~19:30', alt='전체 행사 15:00~19:30 본 공연 18:00~19:30')
    event = parse_detail(page.replace('2026-11-14 ~ 2026-11-15','2099-10-09 ~ 2099-10-09'), URL)
    review = assess(event)
    review['issues'].append(dict(code='portal_information_conflict', field='hours',
        evidence=['15:00~19:30', next(e['value'] for e in event['evidence'] if e['origin']=='image_alt_unverified')]))
    review['reasons'].append('portal_information_conflict')
    return f"""
insert into machimoa_review.source_sync_state(source_id)
select source_id from machimoa_review.ingest_sources on conflict do nothing;
do $seed$
declare origin text; run uuid; sid uuid; rev text; d jsonb; f jsonb; arg jsonb;
    actor uuid := '00000000-0000-4000-8000-000000000001';
begin
    foreach origin in array array['seoul_reservation','myseoul_program','seoul_culture_portal'] loop
        select run_id into run from public.start_ingest_run(origin,3600);
        if origin='seoul_culture_portal' then
            sid:=(public.observe_culture_portal_event(run,{value(event)},{value(review)})->>'sourceItemId')::uuid;
            d:=public.admin_review_classification_detail(sid);
            rev:=d->>'revision';
            f:=(d#>'{{drafts,event,filters}}')||'{{
              "topic":{{"status":"known","value":"festival_exchange"}},
              "location":{{"status":"known","value":{{"scope":"specific","venues":[{{"province":"11","district":null,"facility":"","address":""}}]}}}},
              "schedule":{{"status":"known","value":{{"kind":"continuous","occurrences":[{{"start":{{"value":"2099-10-09","precision":"day"}},"end":{{"value":"2099-10-09","precision":"day"}}}}],"recurrence":null}}}}
            }}'::jsonb;
            arg:=(d#>'{{drafts,event,facts}}')||'{{"delivery":"offline","eventStart":"2099-10-09","eventEnd":"2099-10-09"}}'::jsonb;
            perform public.admin_review_reclassify(sid,rev,d->>'version',0,arg,f,'합성 행사',actor);
            d:=public.admin_review_classification_detail(sid);
            perform public.admin_save_portal_fact_values(sid,rev,d->>'version',1,
                '{{"portal_information_conflict:hours":"본 공연 18:00~19:30"}}','15:00~19:30','본 공연 18:00~19:30',true,actor);
        else
            if origin='seoul_reservation' then
                sid:=(public.observe_seoul_program_new_only(run,{value([item])},null)->0->>'id')::uuid;
                d:=public.admin_program_detail(sid);
            else
                sid:=(public.observe_myseoul_program(run,{value([other])},null)->0->>'id')::uuid;
                d:=public.admin_myseoul_program_detail(sid);
            end if;
            select revision_hash into rev from machimoa_review.source_items where id=sid;
            f:=(d#>'{{filterInfo,data}}')-'schema'-'category';
            f:=f||'{{
              "topic":{{"status":"known","value":"culture_experience"}},
              "location":{{"status":"known","value":{{"scope":"specific","venues":[{{"province":"11","district":"종로구","facility":"","address":""}}]}}}},
              "audience":{{"status":"known","value":"other"}},
              "foreignerProgram":{{"status":"known","value":"other"}}
            }}'::jsonb;
            if f#>>'{{application,status}}'<>'known' then
                f:=f||'{{"application":{{"status":"known","value":{{"deadlineKind":"fixed","start":{{"value":"2020-01-01","precision":"day"}},"end":{{"value":"2099-10-15","precision":"day"}},"sourceStatus":"unknown"}}}}}}'::jsonb;
            end if;
            raise notice 'probe program % status %',origin,d->>'status';
            if d->>'status' <> 'open' then continue; end if;
            perform public.admin_content_filter_save(sid,rev,d->>'version',(d#>>'{{filterInfo,filterVersion}}')::bigint,f,actor);
        end if;
    end loop;
end $seed$;
"""
