"""Operator-only content AI. Signed local bridge, synthetic RPCs, no external services."""
import contextlib
import io
import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import run_chatgpt_plan_probe as probe
import run_ingest_architecture as legacy
import run_myseoul_program_ai as myseoul
import run_one_off_ai_10799 as single
import run_reclassified_content_ai as classified
import run_seoul_program_ai as seoul
from ingest.pc_worker_bridge import ControlError, PcWorkerControl
from ingest.pc_worker_existing import ExistingWorkers
from ingest.pc_worker_sources import SOURCES
from ingest.program_ai import ProgramAIAdapter
from ingest.run import run_ingest_architecture
from test_ingest import ClaimCountingStore, NO_SLEEP, _ai_deps, _complete_connector, _seed_ai_jobs
from test_pc_worker import KEY, ORIGIN, PROJECT, ticket
from test_pc_worker_all import Queue, item
from test_portal_event_editorial import packet
from test_program_target_cli import ARGS


class OperatorPolicyTests(unittest.TestCase):
    def setUp(self):
        for name in ('socket.socket.connect', 'socket.getaddrinfo', 'ingest.chatgpt_plan_auth.authenticate_worker',
                     'ingest.supabase_store.create_ingest_client'):
            guard = patch(name, side_effect=AssertionError('external access forbidden'))
            guard.start()
            self.addCleanup(guard.stop)

    def test_legacy_generation_stops_before_provider_evidence_or_database(self):
        target = ['--ai-source-item-id', str(uuid4()), '--ai-revision-hash', 'b'*64]
        for args in (['--ai-only', '--ai-limit', '5'], ['--ai-only', '--ai-limit', '1', *target],
                     ['--source', 'youthcenter_policy', '--run-ai', '--ai-limit', '1']):
            with self.subTest(args=args), patch.object(legacy, 'require_configured_provider') as auth, \
                    patch.object(legacy, 'create_ingest_client') as db, contextlib.redirect_stderr(io.StringIO()) as err, \
                    patch.dict(os.environ, {'AI_PROVIDER':'anthropic', 'STANDALONE_GENERATION_ENABLED':'true'}):
                self.assertEqual(legacy.main([*args, '--execute']), 1)
                self.assertIn('standalone_generation_disabled', err.getvalue())
                auth.assert_not_called()
                db.assert_not_called()
        with patch('sys.argv', ['one-off', '--execute']), patch.object(single, 'load_evidence') as read, \
                contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(single.main(), 1)
            self.assertIn('standalone_generation_disabled', err.getvalue())
            read.assert_not_called()

    def test_probe_cannot_generate_outside_worker(self):
        with patch('sys.argv', ['probe', '--execute']), patch.object(probe, 'execute') as call, \
                contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(probe.main(), 1)
            self.assertIn('standalone_generation_disabled', err.getvalue())
            call.assert_not_called()

    def test_standalone_targets_and_queue_blocked(self):
        for cli, args in ((myseoul, ARGS), (seoul, ARGS), (classified, [*ARGS, '--classification-version', '1']),
                          (seoul, ['--project-ref', PROJECT, '--max-jobs', '1', '--queue-pages', '1'])):
            with self.subTest(cli=cli), contextlib.redirect_stderr(io.StringIO()) as err:
                execute = Mock()
                self.assertEqual(cli.main([*args, '--execute'], execute=execute), 1)
                self.assertIn('standalone_generation_disabled', err.getvalue())
                execute.assert_not_called()

    def test_collection_defaults_to_no_ai_even_with_helpers(self):
        store = ClaimCountingStore()
        _seed_ai_jobs(store, 2)
        # End the fixture's seeding run so the next collection really completes.
        run_id, = store.runs
        store.finish_ingest_run(run_id, status='complete', stop_reason='natural_end',
                                http_request_count=1, batches_ok=1, bootstrap_complete=True)
        result = run_ingest_architecture(store=store, connectors=[_complete_connector()],
                                         sleep=NO_SLEEP, **_ai_deps())
        self.assertEqual(result.source_results[0].status, 'complete')
        self.assertEqual(result.ai.status, legacy.AI_DISABLED)
        self.assertEqual(store.claim_calls, 0)
        self.assertEqual(store.ai_job_counts()['queued'], 2)

    def control(self, worker):
        return PcWorkerControl(project=PROJECT, origin=ORIGIN, key=lambda:KEY,
                               execute=worker, clock=lambda:1001)

    def submit_twice(self, control, token, kind, limit):
        command = dict(source='all', kind=kind, limit=limit)
        signed = ticket(control, 'run', cmd=command)
        with contextlib.redirect_stdout(io.StringIO()):
            control.submit(token, signed)
            control.wait()
            control.submit(token, signed)
            control.wait()
        status = control.status(token)
        self.assertFalse(status['busy'])
        self.assertEqual(status['run']['state'], 'completed', status)
        return status['run']['counts']['completed']

    def test_signed_request_only_mixed_queue_and_reconnect(self):
        self.assertEqual(set(SOURCES), {'seoul_reservation', 'myseoul_program', 'seoul_culture_portal'})
        for limit, expected in [(1, 1), (3, 3), ('all', 3)]:
            q = Queue([item(1, 'youthcenter_policy'), item(2), item(3, 'youthcenter_content'),
                       item(4, 'myseoul_program'), item(5, 'seoul_culture_portal', classificationVersion=1),
                       item(6, 'unknown_source'), item(7) | {'status':'failed'}, item(8) | {'leaseState':'expired'},
                       item(9) | {'status':'completed'}, item(10) | {'currentRevision':False}])
            events = []
            class Provider:
                def summarize_program_ko(self): events.append('summary')
                summarize_myseoul_ko = summarize_program_ko
                def translate_ja(self): events.append('translation')
            def job(adapter, **args):
                self.assertTrue(args['manual_quality'] and args['no_retry'])
                q.claims.append(args['source_item_id'])
                args['summarize_ko']()
                args['translate_ja']()
                return SimpleNamespace(status='processed', completed=1, failed=0, retried=0, state_unknown=0)
            factory = Mock(return_value=(ProgramAIAdapter(q.rpc), Provider(), Mock()))
            worker = ExistingWorkers(PROJECT, ai_context=factory)
            control = self.control(worker)
            control.hello()
            token = control.connect(ticket(control))['token']
            self.assertIsNone(control.status(token)['run'])
            with self.assertRaises(ControlError):
                control.submit(token, ticket(control, 'run', cmd=dict(source='all', kind='ai', limit=limit),
                                             change={'exp':999}))
            token = control.connect(ticket(control))['token']
            factory.assert_not_called()
            self.assertEqual((q.reads, q.claims, events), ([], [], []))
            with patch('ingest.program_ai.process_seoul_program_job', job), \
                    patch('ingest.myseoul_ai.process_myseoul_job', job), \
                    patch('ingest.reclassification_ai.process_reclassified_job', job):
                self.assertEqual(self.submit_twice(control, token, 'ai', limit), expected)
            factory.assert_called_once()
            self.assertEqual(q.claims, [item(n)['sourceItemId'] for n in (2, 4, 5)][:expected])
            self.assertEqual(events, ['summary', 'translation'] * expected)

    def test_signed_batch_check_and_recheck_only(self):
        context, draft = packet()
        saved = dict(titleKo='행사', titleJa='行事', summaryKo='빛', summaryJa='光',
                     contentKo=draft, contentJa='[要約]\n光の行事です。')
        children = [str(uuid4()), str(uuid4())]
        for recheck in (False, True):
            finished = []
            def rpc(name, args):
                if name == 'quality_batch_claim':
                    return [dict(child=c, state='ready') for c in children]
                if name == 'quality_batch_step':
                    return True
                if name == 'quality_batch_take':
                    return dict(id=args['p_run'], context=context, version='a'*64, content=saved, recheck=recheck)
                self.assertEqual(name, 'assistance_finish')
                finished.append(args['p_id'])
                return True
            generation = Mock(side_effect=AssertionError('no regeneration'))
            worker = ExistingWorkers(PROJECT, ai_context=generation)
            worker._program_db = lambda: ProgramAIAdapter(rpc)
            model = Mock()
            model.review_advice.return_value = {'rows':[]}
            worker._plan_provider = lambda:model
            control = self.control(worker)
            token = control.connect(ticket(control))['token']
            self.assertEqual(self.submit_twice(control, token, 'quality_batch', 'all'), 2)
            self.assertEqual(finished, children)
            self.assertEqual([c.args[0] for c in model.review_advice.call_args_list], ['candidate_quality']*2)
            generation.assert_not_called()
