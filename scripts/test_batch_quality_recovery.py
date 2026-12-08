"""Offline regressions for generation, independent quality review, and midnight hours."""
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from ingest.ai_errors import AiJobError, ValidationError
from ingest.ai_worker import AiWorkerResult
from ingest.ai_failure_policy import terminal_failure_result
from ingest.pc_worker_existing import ExistingWorkers
from ingest.review_assistance import CONTENT, review_saved, retry_quality
from ingest.translation_validation import _validate_cell, validate_translation_fidelity
from ingest.program_failure_diagnostic import safe_detail
from test_pc_worker_all import item, Queue
from ingest.program_ai import ProgramAIAdapter


def exercise_batch(mode):
    """Run the frozen eleven-item scenario through the PC worker using acknowledged fake stores."""
    sources={1:'seoul_reservation',2:'myseoul_program',9:'seoul_reservation'}
    rows=[item(i+1,sources.get(i,'seoul_culture_portal'),classificationVersion=1) for i in range(11)]
    queue=Queue(rows)
    storage=Mock(); model=storage.quality_provider.return_value
    storage.invoke.side_effect=lambda name,args: (dict(version='v',body='근거') if name=='assistance_quality_claim' else
        False if mode=='receipt' and name=='assistance_quality_failed' else True)
    summarize=Mock();translate=Mock();candidates=[]
    def generate(db,**kwargs):
        i=summarize.call_count
        summarize(kwargs['source_item_id'])
        translate(kwargs['source_item_id'])
        if i in (0,3,5):
            return terminal_failure_result(ValidationError('cell_date_time','added'),'translation')
        candidate={'candidateId':str(uuid4()),'outcome':'inserted'}
        candidates.append(candidate)
        model.review_advice.side_effect=None
        model.review_advice.return_value={'rows':[]}
        if i==8:
            if mode in ('item','receipt'): model.review_advice.return_value={'rows':'broken'}
            else: model.review_advice.side_effect={'timeout':TimeoutError(),'quota':AiJobError('ai_http_429'),'auth':AiJobError('ai_http_401')}[mode]
        stop=review_saved(storage,candidate,{'revision':'r','facts':{}},dict.fromkeys(CONTENT,'후보 문장'),None)
        return AiWorkerResult(status='processed',completed=1,quality_stop=stop)
    adapter=ProgramAIAdapter(queue.rpc)
    provider=Mock()
    worker=ExistingWorkers('fixture',ai_context=lambda:(adapter,provider,lambda:None))
    with patch('ingest.reclassification_ai.process_reclassified_job',generate):
        result=worker({'source':'all','kind':'ai','limit':'all'})
    return result, summarize, translate, model, candidates


class BatchQualityTests(unittest.TestCase):
    def test_extended_weekday_hours(self):
        for source, target in [
            ('금요일 24:30','土曜日 00:30'), ('금,토 ~24:30','金・土は翌日00:30まで'),
            ('금·토요일 10:00 ~ 00:30','金・土曜日 10:00〜翌日00:30'),
            ('금·토요일 다음 날 오전 0시 30분','金・土曜日は翌日午前0時30分'),
            ('운영 시간 금요일 24:30','営業時間 金曜日 翌日00:30')]:
            with self.subTest(source=source): _validate_cell(source,target)
        for target in ['金曜日 00:30','日曜日 00:30','土曜日 00:60']:
            with self.assertRaises(ValidationError): _validate_cell('금요일 24:30',target)
        with self.assertRaises(ValidationError): _validate_cell('금,토 ~24:64','金・土は翌日00:04')

    def test_date_in_same_cell(self):
        for date in ('2026-06-04','2026/6/4','2026. 6. 4.', '2026년 6월 4일'):
            _validate_cell(date,'2026年6月4日')
        def table(a,b): return '| A | B |\n|---|---|\n| '+a+' | '+b+' |'
        with self.assertRaises(ValidationError) as err:
            validate_translation_fidelity('공연',table('공연','2026-06-04'),'公演',table('2026年6月4日','公演'))
        d=safe_detail('translation','ai_schema_error',err.exception.diagnostic)
        self.assertEqual((d['location']['row'],d['location']['column'],d['jaDate']),(1,1,'2026年6月4日'))
        self.assertNotIn('koDate',d)
        self.assertEqual(d['koLabel'],'공연')

    def test_dance_festival_diagnostics(self):
        from ingest.region_ja_glossary import validate_japanese_output
        from ingest.ai_claude import validate_translation_payload
        historic=safe_detail('translation','ai_schema_error',None)
        self.assertEqual((historic['rule'],historic['reason']),('unknown','unknown'))
        with self.assertRaises(ValidationError) as failure:
            validate_japanese_output('公演','公演の案内。\n残った한국어','공연')
        detail=safe_detail('translation','ai_schema_error',failure.exception.diagnostic)
        self.assertEqual((detail['rule'],detail['location']),('translation_language',{'field':'content_ja','line':2}))
        with self.assertRaises(ValidationError) as failure:
            validate_translation_payload([])
        detail=safe_detail('translation','ai_schema_error',failure.exception.diagnostic)
        self.assertEqual((detail['rule'],detail['reason']),('translation_payload','invalid_object'))
        self.assertNotIn('line',detail.get('location',{}))

    def test_eleven_frozen_targets(self):
        for mode in ('item','quota','auth','receipt','timeout'):
            with self.subTest(mode=mode):
                result, summarize, translate, model, candidates = exercise_batch(mode)
                self.assertEqual(summarize.call_count,11 if mode=='item' else 9)
                self.assertEqual(translate.call_count,summarize.call_count)
                self.assertEqual(model.review_advice.call_count,len(candidates))
                self.assertEqual((result['counts']['completed'],result['counts']['failed'],result['counts']['unprocessed']),
                                 (8,3,0) if mode=='item' else (6,3,2))
                self.assertEqual(len(result['jobIds']),11)
                if mode in ('receipt','timeout'):
                    self.assertEqual(result['state'],'unknown')
                if mode!='item':
                    self.assertEqual(result['code'],{'quota':'quality_provider_stop','auth':'quality_provider_stop',
                                    'timeout':'quality_response_unknown','receipt':'quality_storage_unknown'}[mode])

    def test_quality_only_retry(self):
        db=Mock();model=Mock();model.review_advice.return_value={'rows':[]}
        claim=dict(id='candidate',version='v',body='원문',context={'facts':{}},content=dict.fromkeys(CONTENT,'후보'))
        db.invoke.side_effect=[claim,True,None]
        self.assertEqual(retry_quality(db,lambda:model,'run')['state'],'completed')
        self.assertEqual(retry_quality(db,lambda:model,'duplicate')['counts'].get('completed',0),0)
        self.assertEqual([call.args[0] for call in db.invoke.call_args_list],['assistance_quality_take','assistance_finish','assistance_quality_take'])
        model.review_advice.assert_called_once()
        model.summarize_ko.assert_not_called()
        model.translate_ja.assert_not_called()
