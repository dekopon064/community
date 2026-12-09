"""Same synthetic public records, real worker projections, no network."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock
from uuid import uuid4

from ingest.ai_chatgpt_plan import ChatGPTPlanAdapter
from ingest.ai_claude import summary_system_prompt, translation_system_prompt
from ingest.connectors.seoul_reservation import parse_body
from ingest.editorial_evidence import source_evidence
from ingest.review_assistance import quality_rows
from ingest.reclassification_ai import classification_input, merge_visitor_information
from ingest.pc_worker_existing import ExistingWorkers
from ingest.program_ai import ProgramAIAdapter
from test_reclassification_ai import context

ROOT=Path(__file__).resolve().parents[1]
QUOTE='일반 단체는 해설을 원하는 경우 예약해야 합니다.'
KO='일반 단체는 예약해야 합니다.'
JA='一般団体は予約が必要です。'
CONTACT='10인 이상 단체는 문의해 주세요.'
JA_CONTACT='10人以上の団体はお問い合わせください。'


def result_row(field,before,after,quote,*,comparison='summary_omission',kind='fact',key='guided_visit',operation='insert_after',basis='source'):
    return dict(field=field,section='신청 방법' if field.endswith('Ko') else '申請方法',
                before=before,after=after,quote=quote,kind=kind,reason='해설 희망 조건을 확인하세요.',
                issueKey=key,operation=operation,comparison=comparison,basis=basis)


def group_packet():
    # A missing qualifier must replace the inaccurate claim without leaving it in place.
    fixes=[result_row(field,old,new,QUOTE,operation='qualify',comparison='summary_omission')
           for field,old,new in [('contentKo',KO,QUOTE),('contentJa',JA,'一般団体は解説を希望する場合に予約が必要です。')]]
    return dict(content=dict(titleKo='합성 단체 안내',titleJa='団体案内',summaryKo='해설 안내',summaryJa='解説案内',
        contentKo='[신청 방법]\n'+KO+'\n'+CONTACT,contentJa='[申請方法]\n'+JA+'\n'+JA_CONTACT),
        source=QUOTE+'\n'+CONTACT, fixes=fixes)


class EditorialTests(unittest.TestCase):
    def review(self,content,rows,facts=None,source=QUOTE):
        provider=Mock()
        provider.return_value.review_advice.return_value={'rows':rows}
        return quality_rows(provider,source,facts or {},content,{})

    def test_table_layout_and_legacy(self):
        for weekday,weekend,clock in [('평일','주말 및 공휴일','13:30'),('수요일','토요일','11:40')]:
            table=f'<table><tr><th>{weekday}</th><th>{weekend}</th></tr><tr><td>10:00</td><td rowspan="2">10:00</td></tr><tr><td>{clock}</td></tr><tr><td>15:00</td><td rowspan="2">15:00</td></tr><tr><td>16:30</td></tr></table>'
            captured=parse_body(table)
            ctx=context('event','seoul_reservation')
            ctx['editorialEvidence']={'tables':captured['tables']}
            evidence=source_evidence(ctx)
            self.assertEqual(json.loads(classification_input(ctx))['sourceEvidence'],evidence)
            cells=evidence['cellTables'][0]
            self.assertTrue(any(c['row']==3 and c['column']==1 and c['text']==clock for c in cells))
            for day,expected in [(weekday,0),(weekend,1)]:
                before=f'{day} {clock}'
                row=result_row('contentKo',before,'',clock,comparison='summary_change',basis='weekday_assignment',operation='manual')
                self.assertEqual(len(self.review({'contentKo':before},[row],{'sourceEvidence':evidence},captured['plain_text'])),expected)
                missing=self.review({'contentKo':before},[row],{},captured['plain_text'])
                self.assertEqual((missing[0]['kind'],missing[0]['after']),('evidence',''))
            for day in ['平日' if weekday=='평일' else '水曜日']:
                before=f'{day} {clock}'
                row=result_row('contentJa',before,'',clock,comparison='translation_change',basis='weekday_assignment',operation='manual')
                self.assertEqual(self.review({'contentJa':before},[row],{'sourceEvidence':evidence},captured['plain_text']),[])

    def test_scope_and_insertion(self):
        packet=group_packet()
        rows=self.review(packet['content'],packet['fixes'])
        self.assertEqual(len({r['issueKey'] for r in rows}),1)
        self.assertEqual(len(rows),2)
        old='- **진행 방식:** 오프라인'
        place='광화문광장 북측'
        row=result_row('contentKo',old,'- **관람 장소:** '+place,place)
        result=self.review({'contentKo':old},[row],source=place)
        self.assertEqual(result[0]['after'],old+'\n- **관람 장소:** '+place)
        self.assertEqual(self.review({'contentKo':old+'\n[관람 안내]\n관람 장소: '+place},[row],source=place),[])
        result=self.review({'contentKo':old+'\n'+old},[row],source=place)
        self.assertFalse(result[0]['after'])

    def test_generation_visitor_facts(self):
        for fee,age,venue in [('1회(1시간) 1,000원','5세 이상(2021년 포함 이전 출생자)','광화문광장 북측'),
                              ('1인 2시간 3,500원','7세 이상(2019년 포함 이전 출생자)','시민회관 서관')]:
            c=context('event','seoul_culture_portal')
            c['nativeConfirmedFacts']['programFacts']={}
            c['facts']['delivery']='offline'
            c.update(portalSchedule={'overall':'11:00~20:30','sessions':''},editorialEvidence={'officialFields':[
                {'origin':'structured','field':k,'value':v} for k,v in [('fee',fee),('venue',venue),('audience',age)]]})
            for text in ['[주요 내용]\n공연을 관람합니다.', '[주요 내용]\n'+fee]:
                body=merge_visitor_information('[한 줄 요약]\n합성 관람 안내입니다.\n'+text,c)
                for value in (fee,age,venue):
                    self.assertEqual(body.count(value),1,body)
                self.assertIn('오프라인',body)
            for value in (fee,age):
                ko='한국어 요약';ja='日本語の要約'
                rows=[result_row(field,before,value,value,key='condition') for field,before in [('contentKo',ko),('contentJa',ja)]]
                findings=self.review({'contentKo':ko,'contentJa':ja},rows,source=value)
                self.assertEqual({r['comparison'] for r in findings},{'summary_omission'})
                changed=result_row('contentJa',ja,value,value,comparison='translation_change',operation='replace')
                self.assertEqual(self.review({'contentKo':value,'contentJa':ja},[changed])[0]['comparison'],'translation_change')

    def test_free_materials_and_admission_keep_their_own_roles(self):
        ctx=context('event','seoul_culture_portal')
        ctx['nativeConfirmedFacts']['programFacts']={}
        ctx['facts']['delivery']='offline'
        ctx.update(portalSchedule={'overall':'11:00~20:30','sessions':''},
                   editorialEvidence={'officialFields':[dict(origin='structured',field='admission',value='무료')]})
        body=merge_visitor_information('[한 줄 요약]\n행사 안내\n\n[주요 내용]\n재료비: 무료',ctx)
        self.assertIn('입장료',body)
        self.assertIn('재료비',body)

    def test_native_generation_projectors_and_review(self):
        from test_myseoul_ai import context as my_context
        from test_program_ai import context as program_context
        from ingest.program_ai import program_input
        from ingest.myseoul_ai import myseoul_input
        from ingest.review_assistance import complete_quality
        for ctx,build in [(my_context(),myseoul_input),(program_context(),program_input)]:
            with self.subTest(source=ctx['source']):
                model=Mock()
                model.review_advice.return_value={'rows':[]}
                db=Mock()
                db.invoke.return_value=True
                packet=json.loads(build(ctx))
                saved=group_packet()['content']
                self.assertIsNone(complete_quality(db,lambda:model,'candidate','run',{'version':'v','body':'원문'},ctx,saved,{}))
                payload=model.review_advice.call_args.args[1]
                for key in ('sourceEvidence','sessionEvidence','weeklyScheduleEvidence','operatorSupplementedFields'):
                    if key in packet:
                        self.assertEqual(payload['facts'][key],packet[key])
                self.assertEqual(payload['fullContext'],saved)

    def test_review_of_flattened_historical_matrix(self):
        from test_program_ai import context as program_context
        from ingest.review_assistance import complete_quality
        ctx=program_context()
        ctx['facts']['description']='시간 / 요일\n평일\n주말\n13:30\n1회차'
        saved=group_packet()['content']
        saved['contentKo']='평일 13:30'
        row=result_row('contentKo','평일 13:30','요일 삭제','13:30',comparison='summary_change',operation='replace',basis='weekday_assignment')
        model=Mock()
        model.review_advice.return_value={'rows':[row]}
        db=Mock()
        db.invoke.return_value=True
        self.assertIsNone(complete_quality(db,lambda:model,'candidate','run',{'version':'v','body':'13:30'},ctx,saved,{}))
        self.assertTrue(model.review_advice.call_args.args[1]['facts']['weeklyScheduleEvidence']['missingCellPositions'])
        receipt=db.invoke.call_args.args[1]['p_result']
        self.assertEqual((receipt[0]['kind'],receipt[0]['after']),('evidence',''))

    def test_review_gets_the_same_omitted_session_as_generation(self):
        from ingest.review_assistance import complete_quality
        ctx=context('event','seoul_culture_portal')
        ctx['body']='춤.씬 17:00에 공연합니다.'
        ctx['portalSchedule']={'overall':'11:00~20:30','sessions':''}
        ctx['portalSessionNotices']=[dict(subject='2026-12-08 춤.씬',endpoint='시작 시각',
           evidence=[dict(source='기본 정보',quote=ctx['body'],prefix='춤.씬 ',literal='17:00',suffix='에 공연합니다.',time='17:00')])]
        model=Mock()
        model.review_advice.return_value={'rows':[]}
        db=Mock()
        db.invoke.return_value=True
        self.assertIsNone(complete_quality(db,lambda:model,'candidate','run',{'version':'v','body':ctx['body']},ctx,group_packet()['content'],{}))
        request=model.review_advice.call_args.args[1]
        self.assertEqual(request['facts']['omittedSessionTimes'],['2026-12-08 춤.씬 시작 시각'])
        self.assertNotIn('17:00',request['source'])
        self.assertEqual(db.invoke.call_args.args[1]['p_result'],[])

    def test_notation_optional_and_changed_clock(self):
        from ingest.review_assistance import translation_findings
        src='스케이트장 운영: 10:00~21:30 (금,토 ~24:30)'
        ctx={'source':'seoul_culture_portal','body':src,'portalSchedule':{'overall':'10:00~21:30 (금,토 ~24:30)'}}
        ko='- '+src
        base='スケートリンク営業：10:00～21:30（金・土は'
        for end,expected in [('24:30まで','ok'),('翌日0時30分まで','style'),('24:45まで','fact')]:
            ja=base+end+'）'
            saved=dict(contentKo='[주요 내용]\n'+ko,contentJa='[主な内容]\n- '+ja,titleKo='운영',titleJa='営業時間')
            rows=translation_findings(saved,{**ctx,'facts':{}})
            if expected=='fact':
                self.assertTrue(any(r.get('patch') or r.get('assessment')=='fact' for r in rows),rows)
            else:
                self.assertFalse(any(r.get('patch') or r.get('assessment')=='fact' for r in rows))
                feedback=[result_row('contentJa',end,'24:30まで','',kind='style',comparison='wording',operation='replace')] if expected=='style' else []
                self.assertEqual([r['kind'] for r in self.review(saved,feedback)],['style'] if feedback else [])

    def test_archived_rules_are_used_even_after_worker_update(self):
        from unittest.mock import patch
        from test_ingest_ai_chatgpt_plan import streamed, verified_session
        from test_ingest_ai_openai import response
        from ingest.chatgpt_plan_protocol import PROGRAM_PLAN_MODEL
        client=streamed([response('{"rows":[]}')],model=PROGRAM_PLAN_MODEL)
        model=ChatGPTPlanAdapter(session=verified_session(PROGRAM_PLAN_MODEL),client=client)
        self.addCleanup(model.close)
        with patch('ingest.ai_claude.quality_editorial_rules',side_effect=AssertionError('used latest edition')):
            quality_rows(lambda:model,QUOTE,{},group_packet()['content'],{},editorial_rules='합성 생성 당시 기준')
        self.assertIn('합성 생성 당시 기준',client.calls[0]['instructions'])
        self.assertNotIn('archivedEditorialRules',client.calls[0]['input'][0]['content'])

    def test_actual_composed_quality_request(self):
        from test_ingest_ai_chatgpt_plan import streamed, verified_session
        from test_ingest_ai_openai import response
        from ingest.chatgpt_plan_protocol import PROGRAM_PLAN_MODEL
        from ingest.ai_claude import BODY_FORMAT_RULES,TRANSLATION_TERMINOLOGY,MYSEOUL_FEE_RULES,SEOUL_SCHEDULE_DISPLAY_RULES
        for src,scope in [('seoul_reservation',SEOUL_SCHEDULE_DISPLAY_RULES),('myseoul_program',MYSEOUL_FEE_RULES),('seoul_culture_portal','confirmedFestivalSchedule')]:
            client=streamed([response('{"rows":[]}')],model=PROGRAM_PLAN_MODEL)
            model=ChatGPTPlanAdapter(session=verified_session(PROGRAM_PLAN_MODEL),client=client)
            self.addCleanup(model.close)
            content=group_packet()['content']
            self.assertEqual(quality_rows(lambda:model,QUOTE,{'sourceName':src},content,{}),[])
            request,=client.calls
            self.assertIn(scope,request['instructions'])
            self.assertIn(BODY_FORMAT_RULES,summary_system_prompt('{}'))
            self.assertIn(BODY_FORMAT_RULES,request['instructions'])
            self.assertIn(TRANSLATION_TERMINOLOGY,translation_system_prompt())
            self.assertEqual(json.loads(request['input'][0]['content'])['fullContext'],content)

def worker_fixture(sql):
    def rpc(name,args):
        assert name in {'assistance_quality_take','assistance_finish','assistance_quality_failed','assistance_read','assistance_quality_prepare',
                        'quality_batch_prepare','quality_batch_claim','quality_batch_step','quality_batch_take','quality_batch_status'}
        return sql('select public.'+name+'('+','.join(key+'=> $'+str(n) for n,key in enumerate(args,1))+')',list(args.values()))

    packet=group_packet()
    models=[]
    candidate,job,run=map(str,(uuid4(),uuid4(),uuid4()))
    version='f'*64
    ctx=context('event','seoul_culture_portal')
    ctx.update(jobId=job,portalSchedule=dict(overall='11:00~20:30',sessions=''),body=packet['source'])
    ctx['workerId']='fixture'
    snapshot=dict(source=dict(normalized_payload={'evidence':[dict(origin='structured',field='venue',value='합성 광장')]}),filterClaim={})
    sql("insert into machimoa_review.processing_jobs(id,source_item_id,status,claimed_by,claimed_at,claim_lease_until,revision_hash) values($1,$2,'claimed','fixture', $3,$4,$5)",
        [job,ctx['sourceItemId'],ctx['claimedAt'],ctx['leaseUntil'],ctx['revision']])
    sql('insert into public.source_fixture values($1,$2)',[job,snapshot])
    generation=sql("select machimoa_review.record_program_no_retry($1,'seoul_culture_portal')",[ctx])
    from ingest.ai_claude import editorial_finish_args
    policy=editorial_finish_args(generation,True)['p_editorial_rules']
    outcome=sql('select public.finish_reclassified_content_ai($1,$2,$3,$4,$5,$6,$7,$8)',
                [job,ctx['revision'],1,ctx['claimedAt'],ctx['leaseUntil'],'fixture',{'candidateId':candidate},policy])
    assert outcome['outcome']=='inserted'
    assert json.loads(classification_input(generation))['sourceEvidence']['officialFields'][0]['value']=='합성 광장'
    detail=dict(id=candidate,version=version,revision=ctx['revision'],status='pending',source=dict(name=ctx['source'],body=packet['source']),content=packet['content'])
    sql("insert into machimoa_review.curation_candidates(id,review_status) values($1,'pending')",[candidate])
    sql('insert into public.fixture(id,candidate) values($1,$2)',[candidate,detail])
    sql('insert into machimoa_review.review_classification_candidates values($1,$2,$3)',[candidate,job,ctx['claimedAt']])

    def fake(stage,data):
        assert stage=='candidate_quality'
        assert data['facts']['sourceEvidence']==source_evidence(generation)
        assert data['fullContext']==packet['content'] and data['archivedEditorialRules']==policy
        models.append(stage)
        return {'rows':packet['fixes']}

    worker=ExistingWorkers('fixture')
    worker._program_db=lambda:ProgramAIAdapter(rpc)
    provider=Mock()
    provider.review_advice.side_effect=fake
    worker._plan_provider=lambda:provider
    read=lambda:rpc('assistance_read',dict(p_kind='quality',p_id=candidate,p_version=version))
    assert read()['startAllowed'] and not models
    assert rpc('assistance_quality_prepare',dict(p_id=candidate,p_version=version,p_run=run))
    assert worker.quality_retry(run)['code']=='completed'
    result=read()['result']
    assert len(result)==2 and len({r['issueKey'] for r in result})==1,result
    assert sql('select public.quality_batch_catalog()',[])[0]['fact']
    assert worker.quality_retry(run)['code']=='queue_snapshot_changed' and models==['candidate_quality']
    assert sql('select candidate from public.fixture where id=$1',[candidate])==detail
    # Project source-check-only, style-only and historical receipts through the
    # same read API. Reloading and ordering have no worker side effects.
    other_cases=[([dict(result[0],kind='evidence',comparison='source_check',after='')],False,True,False),
                 ([dict(result[0],kind='style',comparison='wording')],False,False,True),
                 ([{k:v for k,v in result[0].items() if k in ('kind','field','before','after','section','quote','reason')}],True,False,False)]
    for findings,fact,manual,style in other_cases:
        identity=str(uuid4())
        sql('insert into public.fixture(id,candidate) values($1,$2)',[identity,{**detail,'id':identity}])
        sql("insert into machimoa_review.review_assistance(kind,item,version,run,input,result,started) values('quality',$1,$2,$3,'{}',$4,true)",
            [identity,version,str(uuid4()),findings])
        saved=rpc('assistance_read',dict(p_kind='quality',p_id=identity,p_version=version))
        assert saved['result']==findings
        row=next(r for r in sql('select public.quality_batch_catalog()',[]) if r['id']==identity)
        assert (row['fact'],row['manual'],row['style'])==(fact,manual,style)
    assert len(models)==1

    from unittest.mock import patch
    # A saved Dilkusha-like report, with stale editorial rules and one bilingual condition.
    prior=[dict(result[0],issueKey='issue_'+str(i),kind='fact' if i<4 else 'style',
                comparison='summary_omission' if i<4 else 'wording') for i in range(15)]
    sql("update machimoa_review.review_assistance set result=$1 where item=$2",[prior,candidate])
    def prepare(previous):
        attempt=str(uuid4())
        assert rpc('assistance_quality_prepare',dict(p_id=candidate,p_version=version,p_run=attempt,p_previous=previous))
        return attempt
    first,second=prepare(run),prepare(run)
    def recheck(stage,data):
        assert stage=='candidate_quality' and data['fullContext']==packet['content']
        assert data['facts']['sourceEvidence']==source_evidence(generation)
        assert data['archivedEditorialRules']=='최신 점검 기준'
        assert data['content']==packet['content'] and not data['alreadyChecked']
        current=read()
        assert current['pending'] and not current['retryAllowed'] and current['result']==prior
        models.append(stage)
        return {'rows':None if len(models)==2 else packet['fixes']}
    provider.review_advice.side_effect=recheck
    with patch('ingest.ai_claude.quality_editorial_rules',return_value='최신 점검 기준'):
        failed=worker.quality_retry(first)
        assert failed['code']=='quality_item',failed
        retained=read()
        assert retained['result']==prior and retained['retryAllowed'] and retained['qualityFailure']=='invalid_review'
        assert worker.quality_retry(second)['code']=='queue_snapshot_changed'
        assert worker.quality_retry(first)['code']=='queue_snapshot_changed' and len(models)==2
        successful=prepare(first)
        assert worker.quality_retry(successful)['code']=='completed'
        assert read()['result']==result and not read()['qualityFailure'] and read()['retryAllowed']
        assert sql('select result from machimoa_review.quality_history where item=$1 and run=$2',[candidate,run])==prior
        assert sql('select length(check_digest) from machimoa_review.review_assistance where item=$1',[candidate])==64
    assert len(models)==3 and sql('select candidate from public.fixture where id=$1',[candidate])==detail

    # Five untouched and fifteen completed. Leave two completed candidates unselected.
    ids=[]
    for i in range(20):
        item=str(uuid4())
        ids.append(item)
        sql("insert into machimoa_review.curation_candidates(id,review_status) values($1,'pending')",[item])
        sql('insert into public.fixture(id,candidate) values($1,$2)',[item,{**detail,'id':item}])
        sql('insert into machimoa_review.review_classification_candidates values($1,$2,$3)',[item,job,ctx['claimedAt']])
        if i>=5:
            sql("insert into machimoa_review.review_assistance(kind,item,version,run,input,result,started) values('quality',$1,$2,$3,'{}',$4,true)",
                [item,version,str(uuid4()),prior])
    catalog={r['id']:r for r in sql('select public.quality_batch_catalog()',[]) if r['id'] in ids}
    assert sum(r['quality']=='ready' for r in catalog.values())==5
    assert sum(bool(r['retryAllowed']) for r in catalog.values())==15
    batch=str(uuid4())
    assert rpc('quality_batch_prepare',dict(p_run=batch,p_items=[catalog[item] for item in ids[:18]]))
    def empty(stage,data):
        assert stage=='candidate_quality' and data['fullContext']==packet['content']
        models.append(stage)
        return {'rows':[]}
    provider.review_advice.side_effect=empty
    counts=worker.quality_batch(batch)
    assert counts['counts']['completed']==18,counts
    assert worker.quality_batch(batch)['code']=='queue_snapshot_changed'
    steps=rpc('quality_batch_status',dict(p_run=batch))
    assert len(steps)==18 and sum(s['recheck'] for s in steps)==13
    for i,item in enumerate(ids):
        assert rpc('assistance_read',dict(p_kind='quality',p_id=item,p_version=version))['result']==([] if i<18 else prior)
    assert len(models)==21
    # Lost receipt: keep the last success readable, block replay even on another tab.
    uncertain=prepare(successful)
    assert rpc('assistance_quality_take',dict(p_run=uncertain))['recheck']
    assert read()['pending'] and read()['result']==result and not read()['retryAllowed']
    assert not rpc('assistance_quality_prepare',dict(p_id=candidate,p_version=version,p_run=str(uuid4()),p_previous=uncertain))
    sql('update public.fixture set candidate=$1 where id=$2',[{**detail,'version':'d'*64},candidate])
    assert not rpc('assistance_finish',dict(p_kind='quality',p_id=candidate,p_version=version,p_run=uncertain,p_result=[]))
    assert read()['result']==result and len(models)==21
    return dict(source=packet['source'],content=packet['content'],result=result,prior=retained['result'])


if __name__=='__main__' and '--sql-fixture' in sys.argv:
    def query(statement,args):
        print(json.dumps({'query':statement,'args':args}),flush=True)
        reply=json.loads(input())
        if 'error' in reply:
            raise RuntimeError(reply['error'])
        return reply.get('value')
    print(json.dumps({'receipt':worker_fixture(query)}),flush=True)
