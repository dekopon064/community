"""First-check batches against the actual SQL receipts, with a local reviewer."""
import json
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock
from uuid import uuid4

from ingest.pc_worker_existing import ExistingWorkers
from ingest.program_ai import ProgramAIAdapter


def verify_batch(sql):
    def literal(value):
        if not isinstance(value, str):
            value = json.dumps(value, ensure_ascii=False)
        return "'" + value.replace("'", "''") + "'"

    def invoke(name, args):
        result = sql('select public.' + name + '(' +
                     ','.join(k+'=>'+literal(v) for k,v in args.items()) + ')')
        if result in ('t','f'):
            return result == 't'
        return json.loads(result) if result else None

    # Clone generation snapshots from verify_rink into independent synthetic candidates.
    ids = [str(uuid4()) for _ in range(27)]
    version = 'b'*64
    sql("""alter table machimoa_review.curation_candidates add column review_status text default 'pending';
       create or replace function public.admin_review_list(text,integer,integer) returns jsonb language sql as $$
       select coalesce(jsonb_agg(to_jsonb(t)), '[]') from
        (select id,candidate#>>'{content,titleKo}' title, candidate#>>'{source,name}' as "sourceName"
         from public.fixture where candidate#>>'{source,name}'='seoul_culture_portal' order by id limit $3 offset $2)t $$;""")
    original=sql("select id from public.fixture where candidate#>>'{content,titleJa}' is not null limit 1")
    sql("set search_path=machimoa_review,public;" + ''.join(
        f"""insert into curation_candidates(id) values('{i}');
        insert into fixture(id,candidate) select '{i}',jsonb_set(jsonb_set(candidate,'{{version}}',to_jsonb('{version}'::text)),
            '{{source,name}}','"seoul_culture_portal"') from fixture where id='{original}';
        insert into review_classification_candidates select '{i}',job_id,claimed_at from review_classification_candidates where candidate_id='{original}';""" for i in ids))
    catalog=invoke('quality_batch_catalog',{})
    assert len(catalog)==27 and all(r['quality']=='ready' for r in catalog)
    def prepare(run, items):
        return invoke('quality_batch_prepare',dict(p_run=run,p_items=[dict(id=i,version=version) for i in items]))
    def status(run):
        return [r['state'] for r in invoke('quality_batch_status',dict(p_run=run))]
    runs=[str(uuid4()) for _ in range(6)]
    assert prepare(runs[0],ids[:4]) and not prepare(runs[0],ids[:4])
    assert prepare(runs[1],ids[:1])
    sql(f"""update public.fixture set candidate=jsonb_set(candidate,'{{version}}','"changed"') where id='{ids[3]}'""")
    calls=[]
    model=Mock()
    def review(stage,payload):
        assert stage=='candidate_quality'
        calls.append(stage)
        return dict(rows='bad') if len(calls)==2 else dict(rows=[])
    model.review_advice.side_effect=review
    worker=ExistingWorkers('fixture')
    worker._program_db=lambda:ProgramAIAdapter(invoke)
    worker._plan_provider=lambda:model
    outcome=worker.quality_batch(runs[0])
    assert outcome['state']=='partial' and status(runs[0])==['completed','failed','completed','skipped'],outcome
    assert len(calls)==3 and worker.quality_batch(runs[0])['code']=='queue_snapshot_changed'
    assert worker.quality_batch(runs[1])['counts']['state_skipped']==1 and len(calls)==3
    by_id={r['id']:r for r in invoke('quality_batch_catalog',{})}
    assert by_id[ids[0]]['fact'] and by_id[ids[1]]['quality']=='incomplete'
    assert prepare(runs[2],ids[:2]) and status(runs[2])==['skipped','skipped']
    assert prepare(runs[3],ids[5:6]) and prepare(runs[4],ids[5:6])
    with ThreadPoolExecutor(2) as pool:
        outcomes=list(pool.map(worker.quality_batch,runs[3:5]))
    assert sorted(o['counts']['completed'] for o in outcomes)==[0,1] and len(calls)==4
    assert prepare(runs[5],ids[6:8])
    from ingest import review_assistance
    from unittest.mock import patch
    with patch.object(review_assistance,'retry_quality',return_value=dict(code='quality_provider_stop')) as stop:
        assert worker.quality_batch(runs[5])['state']=='stopped' and stop.call_count==1
    assert status(runs[5])==['failed','unprocessed']
    run=str(uuid4())
    assert prepare(run,ids[8:10])
    with patch.object(review_assistance,'retry_quality',return_value=dict(code='quality_storage_unknown')) as unknown:
        assert worker.quality_batch(run)['state']=='unknown' and unknown.call_count==1
    assert status(run)==['unknown','unprocessed']
    # Simulate the real detail RPC rejecting a changed source revision, both
    # before preparing a bulk selection and after the selection was frozen.
    sql("""alter function public.admin_review_detail(text,uuid) rename to fixture_review_detail;
      create function public.admin_review_detail(text,uuid) returns jsonb language plpgsql as $$
      declare d jsonb:=public.fixture_review_detail($1,$2);begin
      if d ? 'sourceConflict' then raise sqlstate 'PT409' using message='review_conflict';end if;
      return d;end $$;""")
    def conflict(i):
        sql(f"""update public.fixture set candidate=candidate||'{{"sourceConflict":true}}' where id='{ids[i]}'""")
    conflict(10)
    run=str(uuid4())
    assert prepare(run,ids[10:13])
    conflict(11)
    assert worker.quality_batch(run)['counts']['state_skipped']==2
    assert status(run)==['skipped','skipped','completed'] and len(calls)==5
    assert len(invoke('quality_batch_catalog',{}))==27
    assert sql("select has_function_privilege('authenticated','public.quality_batch_prepare(uuid,jsonb)','execute')")=='f'
    print('PASS batch eligibility 27 across pages, 3 actual fake checks / 2 completed / 1 incomplete / 1 stale skipped; replay, competing tabs, stop and unknown')
