"""No network. Only explicit synthetic excerpts and positive RPC receipts."""
import json
import unittest
from unittest.mock import Mock
from ingest.review_assistance import fact_rows, quality_rows, review_saved, run_facts
from ingest.pc_worker_bridge import command
from ingest.ai_chatgpt_plan import plan_request
from ingest.chatgpt_plan_protocol import PROGRAM_PLAN_MODEL

class AssistanceTests(unittest.TestCase):
    def test_signed_command(self):
        self.assertEqual(command(dict(kind='fact_advice',source='all',limit='all'))['kind'],'fact_advice')
        with self.assertRaises(Exception):command(dict(kind='fact_advice',source='myseoul_program',limit=1))
        for stage in ('candidate_quality','fact_advice'):
            request=plan_request(instructions='local',user='local',stage=stage,model=PROGRAM_PLAN_MODEL)
            self.assertEqual(request['text']['format']['name'],'machimoa_'+stage)
            self.assertEqual(request['model'],PROGRAM_PLAN_MODEL)

    def test_venue_and_contact(self):
        row=dict(field='filter:location',value='서울 양천구',where='보존 본문',quote='교육장 주소: 서울특별시 양천구',question='')
        field=dict(key=row['field'],label='개최 지역',choices=[row['value']])
        provider=Mock()
        plan=dict(fixed=[row],fields=[field],sources={row['where']:row['quote']})
        self.assertEqual(fact_rows(plan,provider),[row]);provider.assert_not_called()
        row={**row,'quote':'문의처: 서울특별시 양천구'}
        provider.return_value.review_advice.return_value={'rows':[row]}
        result=fact_rows(dict(fields=[field],fixed=[],sources={row['where']:row['quote']}),provider)
        self.assertFalse(result[0]['value']);self.assertTrue(result[0]['question'])
        provider.return_value.review_advice.assert_called_once()

    def test_festival_preserves_activity_scope(self):
        passage='전시 상시 운영 · 일요일 프로그램 14:00 · 조각놀이터 16:00 · 무료'
        model=Mock()
        model.return_value.review_advice.return_value={'rows':[]}
        plan=dict(fields=[dict(key='filter:topic',label='대표 분야',choices=['culture_arts'])],sources={'운영 안내':passage},fixed=[])
        result=fact_rows(plan,model)
        self.assertFalse(result[0]['value'])
        self.assertEqual(model.return_value.review_advice.call_args.args[1]['sources']['운영 안내'],passage)
        self.assertNotIn('예약',str(result))

    def findings(self,source,content,payload,covered=None):
        provider=Mock()
        provider.return_value.review_advice.return_value={'rows':payload}
        result=quality_rows(provider,source,{},content,covered)
        return result,provider

    def test_workshop_both_languages(self):
        source='심리·정서 전문가 세미나와 트리 만들기. 정원 20명. 12월 10일 14시.'
        content=dict(summaryKo='트리를 만듭니다.',summaryJa='ツリーを作ります。',contentKo='정원 20명. 모집 인원 20명.',contentJa='12月10日14時。開催日時は12月10日14時です。')
        def finding(field,kind,reason):
            return dict(kind=kind,field=field,section='요약' if field.startswith('summary') else '대상',before=content[field],after='',quote='정원 20명' if kind=='style' else '심리·정서 전문가 세미나',reason=reason)
        rows,provider=self.findings(source,content,[finding('contentKo','style','정원이 반복됩니다.'),finding('summaryKo','fact','세미나 누락'),finding('summaryJa','fact','세미나 누락')])
        self.assertEqual([r['kind'] for r in rows],['fact','fact','style'])
        schedule={**finding('contentJa','style','일정 반복'),'section':'日程','quote':'12월 10일 14시'}
        rows,_=self.findings(source,content,[schedule])
        self.assertEqual(rows[0]['before'],content['contentJa'])
        provider.return_value.review_advice.assert_called_once()

    def test_dilkusha_valid_and_covered(self):
        source='제한 없음. 외국어 전시해설에는 내국인이 참여할 수 없습니다.'
        content={'contentJa':'韓国人は参加できません。'}
        f=dict(kind='fact',field='contentJa',section='対象',before=content['contentJa'],after='',quote=source,reason='외국어 해설에 한정된 제한입니다.')
        self.assertEqual(self.findings(source,content,[f])[0],[f])
        self.assertEqual(self.findings(source,{'contentKo':source},[])[0],[])
        reviewed=dict(field='contentJa',before=content['contentJa'],rule='participation_constraint',disposition='change',reviewOutcome='change')
        rows,model=self.findings(source,content,[],{'issues':[reviewed]})
        self.assertEqual(rows,[]);model.assert_not_called()
        rows,_=self.findings(source,content,[{**f,'quote':'없는 근거'}])
        self.assertEqual((rows[0]['kind'],rows[0]['quote'],rows[0]['after']),('evidence','',''))

    def test_same_line_uses_one_real_plan_request_with_both_edit_anchors(self):
        from test_ingest_ai_chatgpt_plan import streamed, verified_session
        from test_ingest_ai_openai import response
        from ingest.ai_chatgpt_plan import ChatGPTPlanAdapter

        source = '제한 없음. 외국어 전시해설에는 내국인이 참여할 수 없습니다.'
        excerpts = {'contentKo': '정원 20명.', 'contentJa': '定員20名。'}
        missed = {'contentKo': '내국인은 모든 전시에 참여할 수 없습니다.', 'contentJa': '韓国人はすべての展示に参加できません。'}
        content = {k: value + ' ' + missed[k] for k, value in excerpts.items()}
        issues = [dict(field=k, before=v, rule='participation_constraint',
                       disposition='change', reviewOutcome='change') for k, v in excerpts.items()]
        findings = [dict(kind='fact', field=k, before=value, after='', quote=source, section='대상', reason='예외 범위')
                    for k, value in missed.items()]
        client = streamed([response(json.dumps({'rows': findings}, ensure_ascii=False))], model=PROGRAM_PLAN_MODEL)
        adapter = ChatGPTPlanAdapter(session=verified_session(PROGRAM_PLAN_MODEL), client=client)
        self.addCleanup(adapter.close)
        result = quality_rows(lambda: adapter, source, {}, content, {'issues': issues})
        self.assertEqual(result, findings)
        self.assertEqual(len(client.calls), 1)
        packet = json.loads(client.calls[0]['input'][0]['content'])
        self.assertEqual(packet['fullContext'], content)
        for field, sentence in missed.items():
            self.assertEqual(packet['content'][field].strip(), sentence)
            self.assertEqual(content[field].count(sentence), 1)

    def test_prior_review_requires_exact_field_purpose_and_unique_excerpt(self):
        covered = '정원 20명.'
        issue = dict(field='contentKo', before=covered, rule='participation_constraint',
                     disposition='change', reviewOutcome='change')
        content = dict(contentKo=covered, summaryKo=covered, contentJa=covered)
        _, provider = self.findings('원문', content, [], {'issues': [issue]})
        packet = provider.return_value.review_advice.call_args.args[1]
        self.assertFalse(packet['content']['contentKo'].strip())
        self.assertEqual(packet['content']['summaryKo'], covered)
        self.assertEqual(packet['content']['contentJa'], covered)
        for record, text in [(issue, covered + ' ' + covered), ({**issue, 'field': None}, covered),
                             ({**issue, 'rule': 'official_link'}, covered),
                             ({**issue, 'reviewOutcome': 'provider_declined'}, covered)]:
            _, provider = self.findings('원문', {'contentKo': text}, [], {'issues': [record]})
            self.assertEqual(provider.return_value.review_advice.call_args.args[1]['content']['contentKo'], text)
        compound = covered + ' 다른 조건.'
        _, provider = self.findings('원문', {'contentKo': compound}, [], {'issues':[{**issue, 'before':compound}]})
        self.assertEqual(provider.return_value.review_advice.call_args.args[1]['content']['contentKo'], compound)
        other = '제한 없음.'
        _, provider = self.findings('원문', {'contentKo': other + ' ' + covered + ' 이후 안내.'}, [], {'issues':[issue]})
        packet = provider.return_value.review_advice.call_args.args[1]
        self.assertIn(other, packet['content']['contentKo'])
        self.assertIn('이후 안내.', packet['content']['contentKo'])
        self.assertNotIn(covered, packet['content']['contentKo'])

    def test_unconfirmed_schedule_cannot_be_supplied_by_model(self):
        period = '전체 운영 기간 2026-12-01 ~ 2026-12-31'
        question = period + ' · 실제 개최일은 언제인가요?'
        schedule = dict(key='filter:schedule', label='실제 개최 일정', choices=[], question=question)
        plan = dict(fixed=[], fields=[schedule], sources={'원문':period})
        provider = Mock()
        self.assertEqual(fact_rows(plan, provider)[0]['question'], question)
        provider.assert_not_called()
        plan['fields'].append(dict(key='filter:topic', label='대표 분야', choices=['culture_arts']))
        provider.return_value.review_advice.return_value = {'rows': [dict(
            field='filter:schedule', value='continuous', where='원문', quote=period, question='매일 개최됩니다.')]}
        row = fact_rows(plan, provider)[0]
        self.assertEqual((row['value'], row['question']), ('', question))
        provider.return_value.review_advice.assert_called_once()
        self.assertEqual([f['key'] for f in provider.return_value.review_advice.call_args.args[1]['fields']], ['filter:topic'])

    def test_quality_storage_failure_keeps_candidate_and_never_replays(self):
        for fail in ('response','save',None):
            db=Mock()
            data={k:'현재 문장' for k in ('titleKo','titleJa','summaryKo','summaryJa','contentKo','contentJa')}
            model=db.quality_provider.return_value
            model.review_advice.return_value={'rows':[]}
            if fail=='response':model.review_advice.side_effect=TimeoutError()
            claims=set();saved=[]
            def rpc(name,args):
                if name=='assistance_quality_claim':
                    if claims:return None
                    claims.add('v1');return dict(version='v1',body='확인된 원문')
                self.assertEqual(name,'assistance_finish')
                if fail=='save':raise TimeoutError()
                saved.append(args['p_result']);return True
            db.invoke.side_effect=rpc
            created={'candidateId':'private-id','outcome':'inserted'}
            first=review_saved(db,created,{'revision':'r','facts':{}},data,None)
            self.assertEqual(first,{'response':'quality_response_unknown','save':'quality_storage_unknown',None:None}[fail])
            review_saved(db,created,{'revision':'r','facts':{}},data,None)
            self.assertEqual(created['outcome'],'inserted')
            self.assertEqual(saved,[] if fail else [[]]);model.review_advice.assert_called_once()

    def test_fact_save_unknown_does_not_continue(self):
        db=Mock();db.invoke.side_effect=[dict(id='i',version='v',input=dict(fields=[],sources={},fixed=[])),TimeoutError()]
        model=Mock()
        self.assertEqual(run_facts('r',db,model,lambda _:None)['state'],'stopped')
        self.assertEqual(db.invoke.call_count,2);model.assert_not_called()
