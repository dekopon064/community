"""Frozen rink fixture, actual PC generation and manual review, local PostgreSQL receipts."""
import json
from collections import Counter
from types import SimpleNamespace
from uuid import uuid4
from unittest.mock import Mock

from ingest.ai_chatgpt_plan import ChatGPTPlanAdapter
from ingest.pc_worker_existing import ExistingWorkers
from ingest.program_ai import ProgramAIAdapter
from ingest.review_assistance import CONTENT
from test_pc_worker_all import item, Queue
from test_reclassification_ai import context


def verify_rink(sql):
    counts = Counter()
    candidate = str(uuid4())
    version = 'b' * 64
    row = item(90, 'seoul_culture_portal', classificationVersion=1)
    queue = Queue([row])
    schedule = '10:00~21:30 (금,토 ~24:30)'
    ctx = context('event', row['sourceName'])
    ctx.update(title='합성 서울광장 스케이트장', body='스케이트장 운영: ' + schedule,
               portalSchedule=dict(overall=schedule, sessions=''),
               failurePolicy=dict(policy='no_retry', attempt='c'*64),
               sourceItemId=row['sourceItemId'], jobId=row['jobId'])

    def literal(value):
        value = json.dumps(value, ensure_ascii=False) if isinstance(value, (list, dict)) else value
        return "'" + value.replace("'", "''") + "'"

    def invoke(name, args):
        if name == 'admin_review_ai_queue':
            return queue.rpc(name, args)
        if name == 'claim_queued_classification_no_retry':
            ctx['workerId'] = args['p_worker_id']
            return ctx
        if name == 'finish_reclassified_content_ai':
            counts['candidate'] += 1
            output = args['p_output']
            detail = dict(version=version, revision=ctx['revision'], status='pending',
                          source=dict(body=ctx['body']), content={k:output[k] for k in CONTENT})
            sql(f"""set search_path=machimoa_review,public;
              insert into curation_candidates(id) values('{candidate}');
              insert into fixture(id,candidate) values('{candidate}',{literal(detail)});
              insert into review_classification_candidates values('{candidate}','{ctx["jobId"]}','{ctx["claimedAt"]}');
              insert into seoul_ai_no_retry_attempts values('{ctx["jobId"]}','{ctx["claimedAt"]}','{ctx["revision"]}',{literal(ctx)},now(),null);""")
            return dict(outcome='inserted', candidateId=candidate)
        assert name in ('assistance_quality_failed','assistance_quality_take','assistance_finish'), name
        result = sql('select public.' + name + '(' + ','.join(k+'=>'+literal(v) for k,v in args.items()) + ')')
        return True if result == 't' else False if result == 'f' else json.loads(result) if result else None

    class Model(ChatGPTPlanAdapter):
        def __init__(self):
            self._summary_ready = self._translation_attempted = False
            self._session = SimpleNamespace(model='fixture')
        def summarize_program_ko(self, *args, **kwargs):
            counts['summary'] += 1
            self._summary_ready = True
            return '[한 줄 요약]\n스케이트를 탑니다.\n[주요 내용]\n- 스케이트장 운영: '+schedule,'success','fixture'
        def _create(self, stage, user, instructions):
            assert stage == 'translation'
            counts['translation'] += 1
            # Respect the list order and protected sections actually supplied to translation.
            assert '- 스케이트장 운영: '+schedule in user
            return dict(title_ja='スケートリンク', content_ja="""[要約]
スケートを楽しめます。

[対象]
- **参加対象：** 全国から申込可能
- **参加条件：** 保護者同伴

[日程案内]
- 全体の営業時間：10:00～21:30（金・土は24:30まで）
- **開催期間：** 2099-10-09 ～ 2099-10-09

[主な内容]
- スケートリンク営業：10:00～21:30（金・土は24:45まで）

- **実施方法：** オンライン
- **費用：** 10,000ウォン

[申込方法]
- **申込方法：** 事前申込""")

    db = ProgramAIAdapter(invoke)
    worker = ExistingWorkers('fixture', ai_context=lambda:(db,Model(),lambda:None))
    generated = worker(dict(source='all', kind='ai', limit=1))
    assert generated['counts']['completed'] == 1, generated
    assert counts == dict(candidate=1, summary=1, translation=1)
    saved = sql(f"select candidate from public.fixture where id='{candidate}'")
    def read():
        return json.loads(sql(f"select public.assistance_read('quality','{candidate}','{version}')"))
    def prepare(run):
        return sql(f"select public.assistance_quality_prepare('{candidate}','{version}','{run}')") == 't'
    assert read()['startAllowed'] and not read()['started']

    def reviewer():
        model = Mock()
        def check(stage, payload):
            assert stage == 'candidate_quality'
            assert payload['facts']['translationChecks']
            counts['check'] += 1
            return dict(rows='malformed') if counts['check']==1 else dict(rows=[])
        model.review_advice.side_effect = check
        return model
    worker._program_db = lambda: db
    worker._plan_provider = reviewer
    first, other, second = map(str,(uuid4(),uuid4(),uuid4()))
    assert prepare(first) and prepare(other)
    assert worker.quality_retry(first)['code']=='quality_item'
    assert sql(f"select candidate from public.fixture where id='{candidate}'")==saved
    assert read()['retryAllowed'] and read()['qualityFailure']=='invalid_review'
    assert worker.quality_retry(other)['code']=='queue_snapshot_changed'
    assert counts['check']==1 and prepare(second)
    assert worker.quality_retry(second)['code']=='completed'
    findings = read()['result']
    assert any(f['kind']=='translation' and f['detail']['rule'] in ('dated_schedule_clock','clock') for f in findings), findings
    patches = [f['patch'] for f in findings if 'patch' in f]
    assert len(patches) == 1 and patches[0]['quote'] == ctx['body'], findings
    assert patches[0]['before'].replace('24:45','24:30') == patches[0]['after']
    assert not prepare(str(uuid4()))
    assert worker.quality_retry(second)['code']=='queue_snapshot_changed'
    assert sql(f"select candidate from public.fixture where id='{candidate}'")==saved
    assert counts == dict(summary=1, translation=1, candidate=1, check=2), counts
    print('PASS rink private generation 1/1/1, no automatic check; invalid first manual review, retry only, same candidate and bytes, review calls 2, stale and repeated clicks 0')
