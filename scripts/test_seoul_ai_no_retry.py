"""Actual workers with fake Pro/auth/RPC only; all real connections fail."""
import copy
import io
import json
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from ingest.ai_errors import AiJobError
from ingest.ai_provider import create_provider_adapter
from ingest.program_ai import ProgramAIAdapter, process_seoul_program_job
from ingest.reclassification_ai import process_reclassified_job
from ingest.rpc_errors import RpcTimeout
from ingest.seoul_content import assemble_seoul_body
from ingest.seoul_workflow import process_seoul_queue
from test_seoul_fact_roles import replay_context, confirmed_case, fake_translation
from test_ingest_ai_chatgpt_plan import verified_session, streamed
from test_ingest_ai_openai import response
from test_reclassification_ai import context as other_source_context


class NoRetryTests(unittest.TestCase):
    def setUp(self):
        for name in ('socket.socket.connect', 'socket.create_connection', 'socket.getaddrinfo',
                     'ingest.supabase_store.create_ingest_client', 'ingest.chatgpt_plan_auth.authenticate_worker'):
            guard = patch(name, side_effect=AssertionError('real connection forbidden'))
            guard.start(); self.addCleanup(guard.stop)

    def replay(self, classified=False, mode='success', no_retry=True):
        _, c = replay_context(classified)
        c['failurePolicy'] = {'policy': 'no_retry', 'attempt': 'f'*64}
        original = copy.deepcopy(c)
        summary = copy.deepcopy(confirmed_case()['summary'])
        native = c['nativeConfirmedFacts']['programFacts'] if classified else c['facts']
        assembled = assemble_seoul_body(summary['content_ko'], native)
        japanese = {'title_ja': '合成の解説', 'content_ja': fake_translation(assembled)}
        if mode == 'ko_error':
            del summary['facts']['how_to_apply']
        if mode == 'ko_validation': summary['content_ko'] = summary['content_ko'].replace('10:00', '09:00')
        if mode == 'ja_error':
            del japanese['title_ja']
        if mode == 'ja_clock':
            japanese['content_ja'] = japanese['content_ja'].replace('| 10:00 |', '| 10:30 |', 1)
        if mode == 'ja_untranslated':
            japanese['content_ja'] += '\n受付の案内は사전예약です。'
        if mode == 'ja_date':
            japanese['content_ja'] = japanese['content_ja'].replace('2026-10-31', '2026-10-30', 1)
        if mode == 'ja_quantity':
            import re
            japanese['content_ja'], changed = re.subn(r'15\s*([名人])', r'16\1', japanese['content_ja'])
            self.assertGreater(changed, 0)
        client = streamed([response(json.dumps(summary, ensure_ascii=False)),
                           response(json.dumps(japanese, ensure_ascii=False))])
        provider = create_provider_adapter('chatgpt_plan', None, client=client, plan_session=verified_session())
        events, calls = [], []
        def ko(body, url, title):
            calls.append('summary')
            if mode == 'ko_unknown': raise TimeoutError('secret transport text')
            return provider.summarize_program_ko(body, url, title=title)
        def ja(title, body):
            calls.append('translation')
            self.assertIn('| 10:00 |', body)
            return provider.translate_ja(title, body)
        def rpc(name, args):
            events.append((name, copy.deepcopy(args)))
            if name in {'claim_seoul_program_ai_no_retry', 'claim_seoul_program_ai'}:
                return [c]
            if name in {'claim_seoul_reclassified_ai_no_retry', 'claim_reclassified_content_ai'}:
                return c
            if name.startswith('finish_'):
                if mode == 'finish_unknown': raise RpcTimeout()
                if mode == 'finish_malformed': return {'outcome': 'inserted'}
                return {'outcome': 'inserted', 'candidateId': c['sourceItemId']}
            if name in {'fail_seoul_ai_no_retry', 'fail_seoul_ai_with_draft'}:
                if name == 'fail_seoul_ai_with_draft':
                    self.assertEqual(args['p_error_code'], 'ai_schema_error')
                    self.assertTrue(args['p_draft']['ko'])
                    self.assertNotIn('failurePolicy', args['p_draft'])
                if mode == 'fail_unknown': raise RpcTimeout()
                self.assertEqual(args['p_attempt'], c['failurePolicy']['attempt'])
                self.assertEqual(args['p_revision'], c['revision'])
                return 'failed'
            if name == 'fail_seoul_program_ai': return 'queued'
            if name == 'reclassified_content_ai_status': return {'status': 'active', 'candidateId': None}
            raise AssertionError(name)
        if mode == 'fail_unknown':
            def ko(body, url, title):
                calls.append('summary'); raise AiJobError('ai_schema_error')
        try:
            kwargs = dict(source_item_id=c['sourceItemId'], revision=c['revision'],
                          worker_id=c['workerId'], summarize_ko=ko, translate_ja=ja, no_retry=no_retry)
            if classified:
                result = process_reclassified_job(ProgramAIAdapter(rpc), classification_version=c['classificationVersion'], **kwargs)
            else:
                result = process_seoul_program_job(ProgramAIAdapter(rpc), **kwargs)
            self.assertEqual(c, original, 'worker preserves current facts/claim input')
            self.assertLessEqual(len(client.calls), 2)
            self.assertTrue(all(x['model'] == 'gpt-6.1-sol' for x in client.calls))
            self.assertNotIn(c['failurePolicy']['attempt'], json.dumps(client.calls))
            return result, events, calls, len(client.calls)
        finally:
            provider.close()

    def test_anchored_language_evidence_reaches_failure_rpc(self):
        result, events, calls, count = self.replay(True, 'ja_untranslated')
        self.assertEqual((result.failed, result.completed, count), (1,0,2))
        self.assertEqual(calls, ['summary','translation'])
        rpc, args = events[-1]
        self.assertEqual(rpc, 'fail_seoul_ai_with_draft')
        self.assertEqual(args['p_diagnostic']['jaExcerpt'], '受付の案内は사전예약です。')
        self.assertEqual(args['p_diagnostic']['location']['field'], 'content_ja')

    def test_fake_pro_success_uses_existing_fenced_completion(self):
        for classified in (False, True):
            r, e, calls, count = self.replay(classified)
            self.assertEqual((r.completed, r.failed, r.retried), (1, 0, 0))
            self.assertEqual(calls, ['summary', 'translation']); self.assertEqual(count, 2)
            self.assertEqual(len(e), 2); self.assertTrue(e[0][0].endswith('no_retry'))
            self.assertTrue(e[1][0].startswith('finish_'))

    def test_known_summary_failure_no_translation_or_candidate(self):
        for classified in (False, True):
            r, e, calls, count = self.replay(classified, 'ko_error')
            self.assertEqual((r.failed, r.retried, r.completed), (1, 0, 0))
            self.assertEqual(r.failure_scope, 'item')
            self.assertEqual(r.failure_stage, 'summary')
            self.assertTrue(r.termination_confirmed)
            self.assertEqual(r.diagnostic, {'rule': 'summary_facts', 'reason': 'missing_field',
                                            'location': {'field': 'facts.how_to_apply'}})
            self.assertEqual(calls, ['summary']); self.assertEqual(count, 1)
            self.assertEqual([x[0] for x in e][1:], ['fail_seoul_ai_with_draft'])

    def test_schedule_validation_failure_before_translation(self):
        for classified in (False, True):
            r, e, calls, count = self.replay(classified, 'ko_validation')
            self.assertEqual((r.failed, r.retried, r.completed), (1, 0, 0))
            self.assertEqual(r.failure_scope, 'item')
            self.assertEqual(r.failure_stage, 'korean_validation')
            self.assertEqual(r.diagnostic, {'rule': 'weekly_schedule_cell', 'reason': 'mismatch',
                                            'location': {'row': 1, 'column': 1},
                                            'expected': [['time', 10, 0]], 'actual': [['time', 9, 0]]})
            self.assertEqual(calls, ['summary']); self.assertEqual(count, 1)
            self.assertEqual(e[-1][0], 'fail_seoul_ai_with_draft')

    def test_known_translation_failure_is_terminal(self):
        for classified in (False, True):
            r, e, calls, count = self.replay(classified, 'ja_error')
            self.assertEqual((r.failed, r.retried, r.completed), (1, 0, 0))
            self.assertEqual(r.failure_scope, 'item')
            self.assertEqual(calls, ['summary', 'translation']); self.assertEqual(count, 2)
            self.assertEqual(e[-1][0], 'fail_seoul_ai_with_draft')

    def test_translation_comparisons_keep_values_and_cell_position(self):
        for classified in (False, True):
            with self.subTest(classified=classified):
                result, events, calls, count = self.replay(classified, 'ja_clock')
                self.assertEqual(result.diagnostic,
                    {'rule': 'cell_date_time', 'reason': 'mismatch',
                     'location': {'field': 'body', 'table': 1, 'row': 1, 'column': 1},
                     'koExcerpt':'10:00', 'jaExcerpt':'10:30',
                     'expected': ['time', 10, 0], 'actual': ['time', 10, 30]})
                self.assertTrue(result.termination_confirmed)
                self.assertEqual((count, calls), (2, ['summary', 'translation']))
                self.assertEqual([name for name, _ in events][1:], ['fail_seoul_ai_with_draft'])
                result, _, _, _ = self.replay(classified, 'ja_quantity')
                self.assertEqual(result.diagnostic['rule'], 'quantity')
                self.assertIn(15, [item[0][0] for item in result.diagnostic['expected']])
                self.assertIn(16, [item[0][0] for item in result.diagnostic['actual']])
                result, _, calls, count = self.replay(classified, 'ja_date')
                self.assertEqual(result.diagnostic,
                    {'rule': 'period_date_time', 'reason': 'mismatch',
                     'location': {'field': 'body', 'item': 4, 'period_role': 'operation'},
                     'koExcerpt':'2026-10-01 ~ 2026-10-31', 'jaExcerpt':'2026-10-01~2026-10-30',
                     'expected': [['date', 2026, 10, 1], ['date', 2026, 10, 31]],
                     'actual': [['date', 2026, 10, 1], ['date', 2026, 10, 30]]})
                self.assertEqual((count, calls), (2, ['summary', 'translation']))

    def test_translation_table_date_reports_first_differing_value(self):
        from ingest.translation_validation import validate_translation_fidelity
        korean = '| 날짜 | 장소 |\n| --- | --- |\n| 2026년 11월 7일 | 합성 장소 |'
        japanese = '| 日付 | 場所 |\n| --- | --- |\n| 2026年11月8日 | 合成場所 |'
        with self.assertRaises(AiJobError) as raised:
            validate_translation_fidelity('합성', korean, '合成', japanese)
        self.assertEqual(raised.exception.diagnostic,
            {'rule': 'cell_date_time', 'reason': 'mismatch',
             'location': {'field': 'body', 'table': 1, 'row': 1, 'column': 1},
             'koExcerpt':'2026년 11월 7일', 'jaExcerpt':'2026年11月8日',
             'koDate':'2026년 11월 7일', 'jaDate':'2026年11月8日',
             'expected': ['date', 2026, 11, 7], 'actual': ['date', 2026, 11, 8]})

    def test_unknown_response_never_becomes_failed_or_retried(self):
        for classified in (False, True):
            for mode in ('ko_unknown', 'finish_unknown', 'finish_malformed', 'fail_unknown'):
                r, e, calls, count = self.replay(classified, mode)
                self.assertEqual((r.state_unknown, r.retried, r.failed), (1, 0, 0))
                self.assertEqual(r.failure_scope, 'batch')
                self.assertFalse(r.termination_confirmed)
                self.assertNotIn('fail_seoul_program_ai', [n for n, _ in e])
                self.assertEqual(sum(n == 'fail_seoul_ai_no_retry' for n, _ in e), int(mode == 'fail_unknown'))
                self.assertEqual(sum(n.startswith('finish_') for n, _ in e), int(mode.startswith('finish')))
                self.assertLessEqual(calls.count('summary'), 1); self.assertLessEqual(calls.count('translation'), 1)

    def test_default_behaviors_remain(self):
        r, e, _, _ = self.replay(False, 'ko_error', no_retry=False)
        self.assertEqual(r.retried, 1); self.assertEqual(e[-1][0], 'fail_seoul_program_ai')
        r, e, _, _ = self.replay(True, 'ko_error', no_retry=False)
        self.assertEqual(r.state_unknown, 1); self.assertEqual(e[-1][0], 'reclassified_content_ai_status')

    def test_missing_policy_or_other_source_cannot_call_provider(self):
        for classified in (False, True):
            for policy in (None, {'policy': 'existing', 'attempt': 'f'*64}, {'policy': 'no_retry', 'attempt': 'bad'}):
                _, c = replay_context(classified); c['failurePolicy'] = policy
                events = []
                def rpc(name, args): events.append(name); return c if classified else [c]
                def forbidden(*a, **k): raise AssertionError('provider not authorized')
                kwargs = dict(source_item_id=c['sourceItemId'], revision=c['revision'], worker_id=c['workerId'],
                              summarize_ko=forbidden, translate_ja=forbidden, no_retry=True)
                r = process_reclassified_job(ProgramAIAdapter(rpc), classification_version=c['classificationVersion'], **kwargs) if classified else process_seoul_program_job(ProgramAIAdapter(rpc), **kwargs)
                self.assertEqual(r.state_unknown, 1); self.assertEqual(len(events), 1)
        c = other_source_context(); c['failurePolicy'] = {'policy': 'no_retry', 'attempt': 'f'*64}
        r = process_reclassified_job(ProgramAIAdapter(lambda n, a: c), source_item_id=c['sourceItemId'],
            revision=c['revision'], classification_version=1, worker_id=c['workerId'],
            summarize_ko=forbidden, translate_ja=forbidden, no_retry=True)
        self.assertEqual(r.state_unknown, 1)

    @patch("ingest.ai_provider.STANDALONE_GENERATION_ENABLED", True)
    def test_cli_explicit_option_and_validation_only(self):
        from run_seoul_program_ai import main as normal
        from run_reclassified_content_ai import main as classified
        base = ['--project-ref', 'a'*20, '--source-item-id', '00000000-0000-4000-8000-000000000002', '--revision', 'a'*64]
        for entry, args in ((normal, base), (classified, base+['--classification-version', '1'])):
            with redirect_stdout(io.StringIO()) as out:
                self.assertEqual(entry(args+['--no-retry']), 0)
            value = json.loads(out.getvalue()); self.assertEqual(value['failure_policy'], 'no_retry')
            self.assertEqual(value['network_calls'], 0)
            result, _, _, _ = self.replay(entry is classified, 'ko_error')
            def execute(args):
                self.assertTrue(args.no_retry)
                return result
            with redirect_stdout(io.StringIO()) as out:
                self.assertEqual(entry(args+['--execute', '--no-retry'], execute=execute), 1)
            value = json.loads(out.getvalue())
            self.assertEqual(value['source_item_id'], base[3])
            self.assertEqual(value['failure_stage'], 'summary')
            self.assertTrue(value['termination_confirmed'])
            self.assertEqual(value['diagnostic']['location'], {'field': 'facts.how_to_apply'})

    def test_bounded_queue_continues_after_acknowledged_item_failure(self):
        _, c = replay_context(); c['failurePolicy'] = {'policy': 'no_retry', 'attempt': 'f'*64}
        item = dict(sourceName='seoul_reservation', status='queued', currentRevision=True, leaseState='none',
                    retryCount=0, nextRetryAt=None, sourceItemId=c['sourceItemId'], revision=c['revision'])
        second = {**item, 'sourceItemId': '00000000-0000-4000-8000-000000000004'}
        events = []
        def rpc(n, a):
            events.append(n)
            if n == 'admin_review_ai_queue': return {'items': [item, second], 'hasMore': False}
            if n == 'claim_seoul_program_ai_no_retry':
                current=copy.deepcopy(c);current['sourceItemId']=a['p_source_item_id'];return [current]
            if n == 'fail_seoul_ai_no_retry': return 'failed'
            raise AssertionError(n)
        def fail(*a, **k):
            from ingest.ai_errors import ValidationError
            raise ValidationError('required_text_field', 'missing_or_invalid', location={'field': 'content_ko'})
        r = process_seoul_queue(ProgramAIAdapter(rpc), max_jobs=2, queue_pages=1,
            summarize_ko=fail, translate_ja=fail, worker_id=c['workerId'], no_retry=True)
        self.assertEqual((r['failed'], r['unprocessed']), (2, 0))
        self.assertFalse(r['batch_stopped'])
        self.assertTrue(all(item['terminationConfirmed'] for item in r['items']))
        self.assertEqual(r['items'][0]['diagnostic']['location'], {'field': 'content_ko'})
        self.assertEqual(events, ['admin_review_ai_queue', 'claim_seoul_program_ai_no_retry',
            'fail_seoul_ai_no_retry', 'claim_seoul_program_ai_no_retry', 'fail_seoul_ai_no_retry'])

        events.clear()
        def uncertain_rpc(name, args):
            if name == 'fail_seoul_ai_no_retry':
                events.append(name)
                raise RpcTimeout()
            return rpc(name, args)
        r = process_seoul_queue(ProgramAIAdapter(uncertain_rpc), max_jobs=2, queue_pages=1,
            summarize_ko=fail, translate_ja=fail, worker_id=c['workerId'], no_retry=True)
        self.assertEqual((r['failed'], r['unprocessed'], r['state_unknown']), (0, 1, 1))
        self.assertTrue(r['batch_stopped'])
        self.assertFalse(r['items'][0]['terminationConfirmed'])
        self.assertEqual(r['items'][0]['diagnostic']['validation']['location'], {'field': 'content_ko'})
        self.assertEqual(events, ['admin_review_ai_queue', 'claim_seoul_program_ai_no_retry',
                                  'fail_seoul_ai_no_retry'])

    def test_comparison_diagnostics_drop_opaque_strings_and_bound_values(self):
        from ingest.ai_errors import ValidationError
        result = ValidationError('quantity', 'mismatch',
                                 expected=[('people', 15, 'opaque-secret')],
                                 actual=list(range(40)),
                                 location={'field': 'opaque-secret', 'line': 2, 'key': 3})
        self.assertEqual(result.diagnostic['expected'], [['people', 15, None]])
        self.assertEqual(result.diagnostic['actual'], [0, 1, 2, 3, 4, 5])
        self.assertNotIn('opaque-secret', repr(result.diagnostic))
        self.assertEqual(result.diagnostic['location'], {'line': 2})


if __name__ == '__main__': unittest.main()
