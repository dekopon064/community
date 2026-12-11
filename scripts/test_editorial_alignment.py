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
from ingest.review_assistance import quality_rows, operator_findings, QualityInputError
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

    def test_partial_references_and_language_isolation(self):
        packet=group_packet()
        ko,ja=packet['fixes']
        for source in ('seoul_reservation','myseoul_program','seoul_culture_portal'):
            for invalid in (dict(ja,quote=''),dict(ja,quote='가짜 인용'),dict(ja,before='없는 위치')):
                rows=self.review(packet['content'],[ko,invalid],{'sourceName':source})
                self.assertEqual([r['kind'] for r in rows],['fact','evidence'])
                self.assertEqual(rows[0]['after'],QUOTE)
                self.assertFalse(rows[1]['after'])
                self.assertNotIn('가짜 인용',str(rows))
                self.assertNotIn('없는 위치',str(rows))
        rows=self.review({'contentKo':KO+'\n'+KO},[ko])
        self.assertEqual((rows[0]['kind'],rows[0]['before'],rows[0]['after']),('evidence','',''))
        self.assertEqual(self.review(packet['content'],[]),[])
        with self.assertRaises(ValueError):
            self.review(packet['content'],[ko,dict(ja,field='bad')])

    def test_exact_source_whitespace_and_boundaries(self):
        packet=group_packet()
        for wrap in ('  ','\r\n','\u00a0'):
            original=QUOTE.replace('해설을 원하는','해설을'+wrap+'원하는')
            row,=self.review(packet['content'],packet['fixes'][:1],source=original)
            self.assertEqual((row['kind'],row['quote']),('fact',original))
        for gap in ('\t','\n\n',' | ','\n- ','\n[안내]\n'):
            original=QUOTE.replace('해설을 원하는','해설을'+gap+'원하는')
            row,=self.review(packet['content'],packet['fixes'][:1],source=original)
            self.assertEqual((row['kind'],row['after'],row['quote']),('evidence','',''))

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
                disguised=dict(row,kind='style',comparison='wording')
                flagged=operator_findings(self.review({'contentKo':before},[disguised],{'sourceEvidence':evidence},captured['plain_text']))
                self.assertEqual([r['kind'] for r in flagged],['fact']*expected)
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
                self.assertNotIn('오프라인',body)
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

    def test_minimal_bilingual_edit_and_protected_conditions(self):
        p=booking_packet()
        ko,ja=p['fixes']
        def check(row,source=p['source']):
            return self.review(p['content'],[row],source=source)[0]
        for row in [ko,ja]:
            self.assertEqual(check(row),row)
            confirmed=self.review(p['content'],[row],{'confirmed':{'conditions':['한 사람씩 신청해야 합니다.']}},p['source'])[0]
            self.assertEqual(confirmed['guard']['code'],'booking_unit')
            unrelated='일반 단체도 동일한 요금으로 예약합니다.'
            self.assertEqual(check(dict(row,quote=unrelated),unrelated)['guard']['code'],'booking_unit')
            for condition in ['참가자 각자 예약해야 합니다.', '대표자가 예약해야 합니다.']:
                refused=check(row,p['source']+'\n'+condition)
                self.assertEqual(refused['guard']['code'],'booking_unit')
                self.assertFalse(refused['after'])
        for term,code in [('予約者優先で、','priority'),('当日','same_day'),('残りの定員分のみ','remaining'),
                          ('のみ','remaining'),('事前','prebook')]:
            unsafe=ja['after'].replace(term,'')
            result=check(dict(ja,after=unsafe))
            self.assertEqual(result['guard'],dict(operation='replace',assessment='fact',code=code,focus='個人ごとに'))
            self.assertNotIn(unsafe,json.dumps(result,ensure_ascii=False))
            self.assertEqual((result['operation'],result['after']),('manual',''))
        for reason in ['‘없는 표현’','‘当日’ ‘予約者優先’','위치를 알 수 없음']:
            self.assertNotIn('focus',check(dict(ja,reason=reason,after=unsafe))['guard'])
        old='日曜の入場は各自で予約し、予約者優先で残席のみ当日参加できます。'
        source='일요일은 성인과 같은 방식으로 별관 방문을 예약합니다.'
        row=dict(ja,quote=source,before=old,after=old.replace('各自で',''),reason='‘各自で’는 예약 단위를 바꿉니다.')
        self.assertEqual(self.review({'contentJa':old},[row],source=source),[row])
        repeated=self.review({'contentJa':old+old},[row],source=source)[0]
        self.assertEqual(repeated['guard']['code'],'location_multiple')
        self.assertNotIn('focus',repeated['guard'])

    def test_actual_composed_quality_request(self):
        from test_ingest_ai_chatgpt_plan import streamed, verified_session
        from test_ingest_ai_openai import response
        from ingest.chatgpt_plan_protocol import PROGRAM_PLAN_MODEL
        from ingest.ai_claude import BODY_FORMAT_RULES,TRANSLATION_TERMINOLOGY,MYSEOUL_FEE_RULES,SEOUL_SCHEDULE_DISPLAY_RULES
        for src,scope in [('seoul_reservation','회당 정원과 예약 한도'),('myseoul_program','환불 보증금'),('seoul_culture_portal','confirmedFestivalSchedule')]:
            client=streamed([response('{"rows":[]}')],model=PROGRAM_PLAN_MODEL)
            model=ChatGPTPlanAdapter(session=verified_session(PROGRAM_PLAN_MODEL),client=client)
            self.addCleanup(model.close)
            content=group_packet()['content']
            self.assertEqual(quality_rows(lambda:model,QUOTE,{'sourceName':src},content,{}),[])
            request,=client.calls
            self.assertIn(scope,request['instructions'])
            self.assertIn('잘못된 표현만 최소 범위로 변경',request['instructions'])
            self.assertIn('표현 정리만을 위한 직접 편집 요청은 생략',request['instructions'])
            self.assertNotIn(SEOUL_SCHEDULE_DISPLAY_RULES,request['instructions'])
            self.assertNotIn(MYSEOUL_FEE_RULES,request['instructions'])
            self.assertIn(BODY_FORMAT_RULES,summary_system_prompt('{}'))
            self.assertIn(BODY_FORMAT_RULES,request['instructions'])
            self.assertIn(TRANSLATION_TERMINOLOGY,translation_system_prompt())
            self.assertEqual(json.loads(request['input'][0]['content'])['fullContext'],content)

def workload_packet(case):
    if case=='workshop':
        p=split_packet()
        p['source']=p['source'].replace('신청 당일 체험비를 입금해주세요.',
            '예약금 입금 확인 후 예약이 최종 확정 되오니 신청 당일 체험비를 입금해주세요.')
        for row in p['fixes']:
            if row['issueKey']=='payment':
                row.update(kind='style',comparison='wording')
        rule='미입금 상태가 지속될 경우 예약이 취소되며, 이후 클래스 이용이 제한될 수 있습니다.'
        ko=rule
        ja='未入金が続くと予約が取り消され、以後の利用が制限される場合があります。'
        p['source']+='\n'+rule
        p['content']['contentKo']+='\n'+ko
        p['content']['contentJa']+='\n'+ja
        p['fixes'].append(dict(result_row('contentJa',ja,
            '未入金が続くと予約は取り消されます。以後の利用が制限される場合があります。',rule,
            comparison='translation_change',key='cancel',operation='replace'),reason='취소와 이후 제한의 확실성이 다릅니다.'))
        return p
    p=limit_packet()
    for row in p['fixes']:
        row.update(kind='style',comparison='wording',reason='표현을 정리합니다.')
    for key,ko,ja,new in [
        ('exceptions','안내견 이외의 반려동물과 음식물은 반입할 수 없습니다.',
         '盲導犬以外のペットと食べ物は持ち込めません。','ペットと食べ物は持ち込めません。'),
        ('sessions','해설 11:00, 14:00, 16:00','解説 11時、14時、16時','解説 11:00、14:00、16:00'),
        ('visit','관람 09:00~18:00, 입장 마감 17:30','観覧 9時～18時、最終入場17時30分','観覧 09:00～18:00、最終入場17:30')]:
        p['source']+='\n'+ko
        p['content']['contentKo']+='\n'+ko
        p['content']['contentJa']+='\n'+ja
        p['fixes'].append(dict(result_row('contentJa',ja,new,ko,key=key,operation='replace',
                                kind='style',comparison='wording'),reason='표현을 통일합니다.'))
    return p


def booking_packet(unsafe=False):
    source=('전시 해설은 사전 예약이 우선이며, 잔여 인원에 한해 현장 참여가 가능합니다.\n'
            '단체용 전시 해설은 제공되지 않습니다. 일반 단체가 해설을 원할 경우, 개인 관람객과 동일하게 서울시 공공서비스예약을 통해 사전 예약해 주시기 바랍니다.')
    ko='한국어 해설은 서울시 공공서비스예약에서 개인별로 사전 예약하며, 예약자 우선으로 잔여 인원만 현장 참여할 수 있습니다.'
    ja='韓国語の解説はソウル市公共サービス予約で個人ごとに事前予約し、予約者優先で、残りの定員分のみ当日参加できます。'
    packet=group_packet()
    packet['content'].update(contentKo='[신청 방법]\n'+ko+'\n'+CONTACT,contentJa='[申請方法]\n'+ja+'\n'+JA_CONTACT)
    packet['source']=source+'\n'+CONTACT
    packet['fixes']=[]
    for field,before,unit in [('contentKo',ko,'개인별로 '),('contentJa',ja,'個人ごとに')]:
        after=before.replace(unit,'')
        if unsafe and field=='contentJa':
            after=after.replace('予約者優先で、','')
        row=result_row(field,before,after,source,key='guidedbooking',comparison='summary_change',operation='replace')
        row['reason']=f'‘{unit.strip()}’는 한 명씩 예약해야 한다는 뜻으로 읽힙니다. 원문은 개인과 단체의 예약 경로가 같다고 안내합니다.'
        packet['fixes'].append(row)
    return packet


def safety_packet(case):
    if case in ('booking','blocked'):
        return booking_packet(case=='blocked')
    if case in ('workshop','museum'):
        return workload_packet(case)
    if case=='split':
        return split_packet()
    if case=='limits':
        return limit_packet()
    if case in ('craft','exhibit'):
        return realistic_packet(case)
    if case=='scope':
        return scope_packet()
    packet=group_packet()
    fixes=[]
    if case=='capacity':
        source='개인 : 총 15명 정원 / 단체 : 총 30명 정원'
        ko='정원은 개인 해설 15명, 단체 해설 30명입니다.'
        ja='定員は個人向けの回が15名、団体向けの回が30名です。'
        for field,before,after in [('contentKo',ko,'정원은 개인 15명, 단체 30명입니다.'),
                                   ('contentJa',ja,'定員は個人15名、団体30名です。')]:
            fixes.append(dict(result_row(field,before,after,source,comparison='summary_change',operation='replace'),
                              reason='별도 회차로 오해할 수 있습니다.'))
    else:
        source='사진 촬영을 원하지 않는 경우 사전에 말씀해 주시면 제외해드립니다.'
        for field,fragment,anchor,suffix in [
                ('contentKo','- **참가 조건:** 제외해드립니다.','촬영을 원하지 않으면 미리 말씀해 주세요.',' 사진 촬영 대상에서 제외해 드립니다.'),
                ('contentJa','- **参加条件**：除外します。','撮影を希望しない場合は、事前にお申し出ください。','撮影対象から除外します。')]:
            value=anchor+'\n'+('[대상]\n성인\n' if field.endswith('Ko') else '[対象]\n大人\n')+fragment
            if field.endswith('Ko'):
                ko=value
            else:
                ja=value
            for before,after,operation in [(fragment,'','move_from'),(anchor,anchor+suffix,'move_to')]:
                fixes.append(dict(result_row(field,before,after if case=='move' else '',source,
                                              operation=operation if case=='move' else 'replace'),
                                  reason='촬영 제외 안내가 참가 조건으로 잘못 분리됐습니다.'))
    packet.update(source=source,fixes=fixes)
    packet['content'].update(contentKo='[주요 내용]\n'+ko, contentJa='[主な内容]\n'+ja)
    return packet


def scope_packet():
    packet=safety_packet('move')
    rows=packet['fixes']
    rows[3]['after']='撮影を希望されない方は、事前にお申し出ください。撮影の対象から除外します。'
    payment='신청 당일 이용자 이름으로 체험비를 입금해 주세요.'
    rule='체험판에 부착된 자개 외에 잔여 재료의 개인 소장 및 외부 반출은 불가합니다.'
    venue='관람 장소: 합성 체험관'
    packet['source']+='\n'+'\n'.join([payment,rule,venue])
    for row in rows:
        row.update(issueKey='photo',comparison='summary_change')
    for field,place,visit,old,anchor,narrow,broad in [
        ('contentKo','진행 방식: 오프라인',venue,'- **참가 조건:** 신청 당일 체험비를 입금해주세요.',
         '**신청 당일** 이용자 이름으로 체험비를 입금해 주세요.',
         '체험판에 붙이고 남은 자개는 개인 소장하거나 외부로 가져갈 수 없습니다.',rule),
        ('contentJa','実施方法：対面','会場：合成体験館','- **参加条件**：申込当日に体験料を振り込んでください。',
         '申込当日に利用者名で体験料を振り込んでください。',
         '体験用の板に貼り付けた後に余った貝片は、個人で保管したり、外部へ持ち出したりすることはできません。',
         '体験用の板に貼り付けた貝片以外の余った材料を、個人で保管したり、外部へ持ち出したりすることはできません。')]:
        heading='[신청 방법]' if field.endswith('Ko') else '[申請方法]'
        body=packet['content'][field].splitlines()
        body[2:2]=[place,narrow]
        packet['content'][field]='\n'.join([*body,broad,old,heading,anchor])
        rows.extend([dict(result_row(field,old,'',payment,key='payment',comparison='summary_change',operation='move_from'),reason='입금 안내가 참가 자격으로 표시됐습니다.'),
                     dict(result_row(field,anchor,anchor,payment,key='payment',comparison='summary_change',operation='move_to'),reason='더 구체적인 입금 안내를 유지합니다.'),
                     dict(result_row(field,narrow,broad,rule,key='materials',comparison='wording',kind='style',operation='replace'),reason='표현 통일'),
                     dict(result_row(field,place,visit,venue,key='venue'),reason='실제 방문 장소가 빠졌습니다.')])
    for r in rows:
        if r['issueKey']!='payment':
            r['section']='주요 내용' if r['field']=='contentKo' else '主な内容'
    return packet


def realistic_packet(case):
    if case=='exhibit':
        p=safety_packet('capacity')
        quote='16세기 조선시대 한양의 흔적을 직접 마주하고'
        p['source']+='\n'+quote
        for field,summary,body in [
                ('contentKo','전문 안내원과 함께 16세기 조선시대 한양의 흔적과 유물 이야기를 살펴보는 전시해설입니다.',
                 '도시유적을 원형 그대로 보존한 전시관에서 유물 이야기를 들을 수 있습니다.'),
                ('contentJa','専門案内員とともに16世紀の朝鮮時代の漢陽の痕跡と遺物の物語をたどる展示解説です。',
                 '都市遺跡を原形のまま保存した展示館で遺物の物語を聞くことができます。')]:
            p['content']['summary'+field[-2:]]=summary
            p['content'][field]+='\n'+body
            p['fixes'].append(dict(result_row(field,body,'',quote,key='view',operation='manual'),
                                   reason='주요 내용에도 현장에서 유적을 직접 보는 활동을 명시하세요.'))
        return p
    p=scope_packet()
    p['source']+='\n신청 당일 체험비를 입금해주세요.'
    for field in ('contentKo','contentJa'):
        ko=field=='contentKo'
        def find(key,op):
            return next(r for r in p['fixes'] if r['field']==field and r['issueKey']==key and r['operation']==op)
        photo=find('photo','move_to')
        photo['after']=('미리 말씀해 주시면 사진 촬영에서 제외됩니다.' if ko else
                        '撮影を希望しない場合は、事前にお申し出ください。その場合は撮影対象から除外されます。')
        pay=find('payment','move_from')
        dest=find('payment','move_to')
        if not ko:
            pay['before']='- **参加条件**：申込当日に体験料をお振り込みください。'
            dest['before']='**申込当日**に、利用者名義で体験料をお振り込みください。'
            dest['after']=dest['before']
        for r in (pay,dest):
            r.update(kind='style',comparison='wording')
        mat=find('materials','replace')
        broad=('- **참가 조건:** ' if ko else '- **参加条件**：')+mat['after']
        intro='자개와 프레임은 수시로 바뀝니다.' if ko else '貝片とフレームは随時変わります。'
        promo='수업 중 홍보용 사진을 촬영해 SNS와 홍보 자료에 사용할 수 있습니다.' if ko else 'クラス中に広報用の写真を撮影し、SNSや広報資料に使用する場合があります。'
        p['fixes'].extend([dict(mat,issueKey='placement'+field,operation='move_from',before=broad,after=''),
                           dict(mat,issueKey='placement'+field,operation='move_to',before=intro,after=intro)])
        venue=find('venue','insert_after')
        p['content'][field]='\n'.join([
            '[대상]' if ko else '[対象]', '성인' if ko else '大人',pay['before'],find('photo','move_from')['before'],broad,'',
            '[주요 내용]' if ko else '[主な内容]',venue['before'],intro+'\\',mat['before'],'',promo+'\\',photo['before'],'',
            '[신청 방법]' if ko else '[申請方法]',dest['before']+'\\',
            '입금 확인 후 예약이 확정됩니다.' if ko else '入金確認後に予約が確定します。'])
    return p


def split_packet():
    # No single sentence states both the date and payer. The model sends only
    # the source half of a move alongside a complete scope correction.
    p=realistic_packet('craft')
    p['source']=p['source'].replace('신청 당일 이용자 이름으로 체험비를 입금해 주세요.\n','')
    p['source']+='\n입금시에는 이용자명으로 입금을 부탁드립니다.'
    p['fixes']=[r for r in p['fixes'] if not (r['issueKey'].startswith('placement') and r['operation']=='move_to')]
    for r in p['fixes']:
        if r['issueKey']=='payment' or r['issueKey'].startswith('placement'):
            r.update(kind='fact',comparison='summary_change')
            if r['issueKey']=='payment':
                r['quote']='신청 당일 체험비를 입금해주세요.'
            if r['issueKey'].startswith('placement'):
                r['issueKey']='material_position'
        if r['operation']=='move_to':
            r.update(operation='move_target',after='')
    return p


def limit_packet():
    p=safety_packet('capacity')
    grade='초등 고학년 (3~6 학년) 이상 신청 권장'
    p['source']+='\n'+grade
    for field,before,after in [('contentKo','초등학교 3~6학년 이상에게 신청을 권장합니다.','초등학생에게 신청을 권장합니다.'),
                               ('contentJa','小学校3～6年生以上の方におすすめします。','小学生におすすめします。')]:
        p['content'][field]+='\n'+before
        p['fixes'].append(result_row(field,before,after,grade,key='grades',operation='replace',kind='style',comparison='wording'))
    p['fixes'][0]['after']='정원은 개인 20명, 단체 30명입니다.'
    p['fixes'][1]['after']='定員は団体を含め合計45名です。'
    return p


class AdviceSafetyTests(unittest.TestCase):
    def run_packet(self,packet):
        provider=Mock()
        provider.return_value.review_advice.return_value={'rows':packet['fixes']}
        rows=quality_rows(provider,packet['source'],{},packet['content'],{})
        provider.return_value.review_advice.assert_called_once()
        return rows

    def test_workload_projection(self):
        for case,expected,remaining in [('workshop',(4,1,4),(4,0,0)),('museum',(0,5,5),(0,2,0))]:
            def counts(rows):
                return (*(len({(r['issueKey'],r['quote']) for r in rows if r['kind']==k})
                          for k in ('fact','style')),sum(r['operation']=='manual' for r in rows))
            raw=self.run_packet(safety_packet(case))
            self.assertEqual(counts(raw),expected)
            with self.assertLogs('ingest.review_assistance',level='DEBUG') as logs:
                visible=operator_findings(raw)
            self.assertEqual(len(logs.output),expected[-1])
            self.assertEqual(counts(visible),remaining)
            self.assertEqual(len(visible),7 if case=='workshop' else 2)
            self.assertTrue(all(r['after'] and not r.get('guard') for r in visible))

    def test_mislabelled_edits_compare_saved_facts_not_model_rewrite(self):
        for source,before,kind in [
            ('집결지: 별관','집결지: 본관','evidence'),
            ('운영 시간: 11:00~16:00','운영 시간: 11:00~18:00','evidence'),
            ('입장료: 2만원','입장료: 2천원','evidence'),
            ('개인 12명, 단체 26명','個人26名、団体12名','fact'),
            ('초등학교 2~5학년 권장','小学校3～5年生','fact'),
            ('신청 당일 수강료를 입금해주세요.','신청 다음날 수강료를 입금해주세요.','fact'),
            ('신청 당일 이용자 명의로 참가비를 입금해주세요.','申込当日に申込者名義で参加費を振り込んでください。','fact'),
            ('어린이 보호자 동반 필수','어린이 보호자 동반 권장','fact'),
            ('미입금 시 예약이 취소됩니다.','未入金の場合は予約が取り消される場合があります。','fact'),
            ('누구나 가능, 어린이 보호자 동반 필수','누구나 참여 가능','evidence'),
            ('안내견 이외의 동물 반입 금지','동물 반입 금지','evidence')]:
            field='contentJa' if '。' in before or '個人' in before or '年生' in before else 'contentKo'
            row=result_row(field,before,'',source,kind='style',comparison='wording',operation='manual')
            result=operator_findings(self.run_packet(dict(source=source,content={field:before},fixes=[row])))
            self.assertEqual([(r['kind'],r['after']) for r in result],[(kind,'')],source)

    def test_mixed_valid_invalid_and_incomplete_edits(self):
        p=safety_packet('capacity')
        p['fixes'][1]['after']=''
        only,=operator_findings(self.run_packet(p))
        self.assertEqual(only['field'],'contentKo')
        p['fixes'][1].update(quote='근거 없음',comparison='translation_change',kind='fact')
        self.assertEqual([r['kind'] for r in operator_findings(self.run_packet(p))],['evidence','style'])
        p=safety_packet('workshop')
        p['fixes']=[r for r in p['fixes'] if r['issueKey']=='payment' and r['operation']=='move_from']
        self.assertEqual(operator_findings(self.run_packet(p)),[])
        p=safety_packet('empty')
        self.assertTrue(all(r['kind']=='fact' for r in operator_findings(self.run_packet(p))))
        with self.assertRaises(QualityInputError):
            self.run_packet(dict(p,fixes=[{'kind':'style'}]))
        self.assertEqual(operator_findings(self.run_packet(dict(p,fixes=[]))),[])

    def test_cosmetic_unsafe_values_and_mixed_diagnostic(self):
        for before,after in [('수요일 11:10','금요일 11:10'),('오후 3시','오후 3시 15분'),
                             ('금액 2만원','금액 2천원'),('예약 가능','예약 가능 30명')]:
            row=result_row('contentKo',before,after,'',kind='style',comparison='wording',operation='replace')
            raw=self.run_packet(dict(source='합성 자료',content={'contentKo':before},fixes=[row]))
            check={'kind':'translation','assessment':'fact'}
            self.assertEqual(operator_findings([check,*raw]),[check],before)

    def test_manual(self):
        packet=safety_packet('empty')
        for after in ('',' \n','수정 방향: 촬영 안내를 보완','촬영 조건을 추가해 주세요',packet['fixes'][1]['before']):
            packet['fixes'][1]['after']=after
            rows=self.run_packet(packet)
            self.assertEqual(len(rows),4)
            self.assertTrue(all(r['kind']=='fact' and not r['after'] and r['operation']=='manual' for r in rows))

    def test_move(self):
        packet=safety_packet('move')
        ko,ja=self.run_packet(packet)
        self.assertIn('사진 촬영 대상에서 제외해 드립니다.',ko['after'])
        self.assertIn('성인',ko['after'])
        self.assertNotIn('참가 조건',ko['after'])
        self.assertIn('撮影対象から除外します。',ja['after'])
        packet['fixes'][1]['after']=''
        rows=self.run_packet(packet)
        self.assertEqual([r['operation'] for r in rows],['manual','manual','relocate'])
        packet['fixes'].pop(0)
        self.assertEqual(self.run_packet(packet)[0]['operation'],'manual')

    def test_capacity(self):
        packet=safety_packet('capacity')
        self.assertEqual([r['kind'] for r in self.run_packet(packet)],['style','style'])
        for suffix in (' 별도 회차 예약 필수',' 회당',' 단체 15명'):
            ko=packet['fixes'][0]
            changed=dict(ko,before=ko['before']+suffix)
            self.assertEqual(self.run_packet(dict(packet,fixes=[changed],content={'contentKo':changed['before']}))[0]['kind'],'fact')
        for old,new in [('15명','18명'),('15명','30명'),('개인','총')]:
            before=ko['before'].replace(old,new)
            self.assertEqual(self.run_packet(dict(packet,fixes=[dict(ko,before=before)],content={'contentKo':before}))[0]['kind'],'fact')
        another=json.loads(json.dumps(packet,ensure_ascii=False).replace('15','12').replace('30','26'))
        self.assertEqual([r['kind'] for r in self.run_packet(another)],['style','style'])

    def test_validated_pair_and_scope(self):
        for p in (scope_packet(), json.loads(json.dumps(scope_packet(),ensure_ascii=False)
                    .replace('체험판','공예판').replace('자개','조각').replace('貝片','木片')
                    .replace('체험비','참가비').replace('体験料','参加費'))):
            rows=self.run_packet(p)
            self.assertEqual(len(rows),8)
            self.assertEqual(len({(r['issueKey'],r['comparison']) for r in rows}),4)
            self.assertEqual(sum(r['operation']=='relocate' for r in rows),6)
            self.assertTrue(all(r['kind']==('style' if r['issueKey']=='payment' else 'fact') and r['after'] for r in rows))
            for r in rows:
                if r['issueKey']=='materials':
                    self.assertEqual(r['comparison'],'summary_change')
                    self.assertIn('좁아졌습니다',r['reason'])
                    self.assertNotIn('余った貝片は',r['after'])
                if r['issueKey']=='payment':
                    self.assertRegex(r['after'], '이용자 이름으로|利用者名で')
                    self.assertNotRegex(r['after'], '참가 조건|参加条件')

    def test_no_unverified_destination(self):
        for replacement in ('参加対象から除外します。','撮影禁止です。','事前の連絡は不要です。','撮影対象から外します。入場できません。',''):
            p=scope_packet()
            p['fixes'][3]['after']=p['fixes'][3]['after'].replace('撮影の対象から除外します。',replacement)
            rows=[r for r in self.run_packet(p) if r.get('issueKey')=='photo' and r['field']=='contentJa']
            self.assertTrue(rows and all(not r['after'] for r in rows))
        p=scope_packet()
        p['fixes'][3]['after']='事前にお申し出いただければ、写真撮影の対象から外します。'
        self.assertEqual(self.run_packet(p)[1]['operation'],'relocate')
        for key,value in [('issueKey','another'),('after',''),('quote','다른 근거')]:
            p=scope_packet()
            p['fixes'][3][key]=value
            self.assertFalse(any(r['field']=='contentJa' and r.get('issueKey') in ('photo','another') and r['after'] for r in self.run_packet(p)))

    def test_payment_or_material_mismatch(self):
        for old,new in [('申込当日に利用者名で','申込翌日に利用者名で'),('申込当日に利用者名で','申込当日に'),('[申請方法]','[注意事項]')]:
            p=json.loads(json.dumps(scope_packet(),ensure_ascii=False).replace(old,new))
            rows=[r for r in self.run_packet(p) if r.get('issueKey')=='payment' and r['field']=='contentJa']
            self.assertTrue(rows and all(r['operation']=='manual' for r in rows))
        for part in ('以外','個人で保管したり、','できません'):
            p=scope_packet()
            fix=next(r for r in p['fixes'] if r['issueKey']=='materials' and r['field']=='contentJa')
            fix['after']=fix['after'].replace(part,'')
            row=next(r for r in self.run_packet(p) if r.get('issueKey')=='materials' and r['field']=='contentJa')
            self.assertEqual((row['kind'],row['operation']),('fact','manual'))

    def test_museum_obligations_and_scope(self):
        for before,after in [
                ('어린이 및 노약자 보호자 동반 필수. 초등 3~6학년 이상 권장.', '어린이 보호자 동반 필수. 초등 3~6학년 이상 권장.'),
                ('어린이 및 노약자 보호자 동반 필수. 초등 3~6학년 이상 권장.', '어린이 및 노약자 보호자 동반 권장. 초등 3~6학년 이상 필수.'),
                ('子供と高齢者は保護者同伴必須。3年生以上推奨。','子供と高齢者は保護者同伴推奨。3年生以上必須。'),
                ('신청 당일 입금하지 않으면 취소됩니다.', '신청 당일 입금하지 않으면 취소될 수 있습니다.'),
                ('회당 15명', '총 15명'),('거주자 무료','방문자 무료'),('잔여 재료는 반출 금지','남은 나무만 반출 금지')]:
            row=result_row('contentKo',before,after,before,comparison='wording',kind='style',operation='replace')
            checked=self.run_packet(dict(content={'contentKo':before},fixes=[row],source=before))
            self.assertEqual(checked[0]['operation'],'manual',before)

    def test_missing_or_ambiguous_material_evidence(self):
        for action in ('missing','wrong_target','duplicate','no_quote'):
            p=scope_packet()
            row=next(r for r in p['fixes'] if r['issueKey']=='materials' and r['field']=='contentJa')
            broad=row['after']
            if action=='no_quote':
                row['quote']=''
            else:
                p['content']['contentJa']=p['content']['contentJa'].replace(broad,{
                    'missing':'','wrong_target':broad.replace('貝片','木片'),'duplicate':broad+'\\n'+broad}[action])
            result=self.run_packet(p)
            self.assertFalse(any(r['field']=='contentJa' and '余った貝片は' in r['before'] and r['after']
                                 for r in result if r.get('issueKey')=='materials'))
            self.assertTrue(any(r.get('issueKey')=='venue' and r['after'] for r in result))

    def test_intent_only_refs_and_independent_languages(self):
        p=realistic_packet('craft')
        for r in p['fixes']:
            if r['operation']=='move_to' and r['issueKey'] in ('photo','payment'):
                lines=p['content'][r['field']].splitlines()
                i=next(i for i,line in enumerate(lines,1) if line.rstrip('\\')==r['before'])
                r.update(before=f'@L{i}',after='',operation='move_target')
        rows=self.run_packet(p)
        self.assertEqual(len(rows),8)
        self.assertEqual(len({r['issueKey'] for r in rows}),4)
        self.assertEqual(sum(r['operation']=='relocate' for r in rows),6)
        self.assertTrue(all(r['after'] for r in rows))
        self.assertNotIn('@L',str(rows))
        for r in rows:
            if r['issueKey']=='payment':
                self.assertTrue(r['after'].endswith('\\'))
            if r['issueKey']=='photo':
                self.assertIn('SNS',r['after'])
        for bad in ('@L99999','@L0'):
            p['fixes'][3]['before']=bad
            bad_rows=self.run_packet(p)
            self.assertTrue(any(r.get('guard',{}).get('code')=='location_missing' for r in bad_rows))
            self.assertTrue(any(r.get('guard',{}).get('code')=='destination_missing' for r in bad_rows))
            self.assertTrue(any(r['field']=='contentKo' and r.get('issueKey')=='photo' and r['after'] for r in bad_rows))

    def test_direct_material_pair(self):
        p=realistic_packet('craft')
        fixes=[]
        for lang in ('contentKo','contentJa'):
            old=next(r for r in p['fixes'] if r['field']==lang and r['issueKey'].startswith('placement') and r['operation']=='move_from')
            target=next(r for r in p['fixes'] if r['field']==lang and r['issueKey']=='materials')
            fixes.extend([old,dict(target,issueKey=old['issueKey'],after='',operation='move_target')])
        p['fixes']=fixes
        rows=self.run_packet(p)
        self.assertEqual([(r['kind'],r['operation']) for r in rows],[('fact','relocate')]*2)
        self.assertEqual(rows[0]['issueKey'],rows[1]['issueKey'])
        self.assertIn('잔여 재료',rows[0]['after'])
        self.assertIn('余った材料',rows[1]['after'])

    def test_anchor_and_guard_reason(self):
        p=realistic_packet('craft')
        row=p['fixes'][3]
        p['content']['contentJa']+='\n'+row['before']
        result=self.run_packet(p)
        self.assertIn('location_multiple',[r.get('guard',{}).get('code') for r in result])
        for changes,code in [({'quote':'없는 근거'},'quote'),({'after':''},'empty'),
                             ({'after':'수정 방향: 바꾸기'},'instruction'),
                             ({'after':'정원 90명'},'capacity_mapping')]:
            data=safety_packet('capacity')
            data['fixes']=[dict(data['fixes'][0],**changes)]
            rejected,=self.run_packet(data)
            self.assertEqual(rejected['guard']['code'],code)
            self.assertEqual(rejected['after'],'')
        row=result_row('contentKo','참여 안내','보호자 010-0000-1111','참여 안내',operation='replace',comparison='summary_omission')
        result=self.run_packet(dict(fixes=[row],source='참여 안내',content={'contentKo':'참여 안내'}))
        self.assertNotIn('010-',str(result))

    def test_role_change_guards(self):
        for before,after in [('일부 장비 대여 가능','장비 전체 대여 가능'),
              ('어린이만 보호자 동반 필수','모든 참가자는 보호자 동반 필수'),
              ('해설을 원하는 단체는 예약 필수','단체는 예약 필수'),
              ('수강료 무료','재료비까지 전체 무료'),('본인만 참여 가능','동반자 참여 가능'),
              ('1회 예약 5명','총 5명'),('미입금 시 취소됩니다','미입금 시 취소될 수 있습니다'),
              ('잔여 재료 외부 반출 금지','남은 목재만 외부 반출 금지')]:
            r=result_row('contentKo',before,after,before,kind='style',comparison='wording',operation='replace')
            checked,=self.run_packet(dict(content={'contentKo':before},source=before,fixes=[r]))
            self.assertFalse(checked['after'],before)
            self.assertIn('guard',checked)

    def test_activity_coverage_is_not_an_exemption(self):
        p=realistic_packet('exhibit')
        self.assertTrue(all(r['kind']=='style' for r in self.run_packet(p)))
        for bad in ('온라인으로만 ', '현장 관람 불가. ', '사전 예약 필수. '):
            altered=json.loads(json.dumps(p,ensure_ascii=False).replace('도시유적을',bad+'도시유적을'))
            self.assertTrue(any(r['kind']=='fact' and r['field']=='contentKo' for r in self.run_packet(altered)))
        p['content']['summaryKo']='별도 전시입니다.'
        self.assertEqual(sum(r['kind']=='fact' for r in self.run_packet(p)),2)

    def test_same_material_issue_different_ids_and_layout(self):
        p=realistic_packet('craft')
        data=json.dumps(p,ensure_ascii=False).replace('체험판','공예판').replace('자개','목재').replace('貝片','木片')
        data=data.replace('참가 조건:**','참가 조건：**').replace('参加条件**：','参加条件**:')
        p=json.loads(data)
        p['fixes'].reverse()
        rows=self.run_packet(p)
        self.assertEqual(len(rows),8)
        self.assertEqual(len({r['issueKey'] for r in rows}),4)
        self.assertEqual(sum(r['operation']=='relocate' for r in rows),6)
        self.assertEqual(sum(r['kind']=='fact' for r in rows),6)

    def test_split_payment_and_orphan_are_resolved_after_assembly(self):
        p=split_packet()
        for label in ('original','reverse','new keys'):
            if label=='reverse':
                p['fixes'].reverse()
            if label=='new keys':
                orphan=next(r for r in p['fixes'] if r['issueKey']=='material_position')
                p['fixes'].extend([dict(orphan,issueKey='also_move'),dict(orphan)])
            rows=self.run_packet(p)
            self.assertEqual((len(rows),sum(r['operation']=='manual' for r in rows)),(8,0))
            self.assertEqual(len({r['issueKey'] for r in rows if r['kind']=='fact'}),3)
            self.assertEqual(len({r['issueKey'] for r in rows if r['kind']=='style'}),1)
            for r in rows:
                if r['kind']=='style':
                    self.assertIn('입금시에는 이용자명으로',r['quote'])
                    self.assertIn(r['quote'],p['source'])
                    self.assertRegex(r['after'],'이용자 이름으로|利用者名義で')
                    self.assertEqual(r['operation'],'relocate')
                self.assertTrue(r['after'])
                self.assertNotIn('guard',r)

    def test_new_procedure_and_three_sentences(self):
        from ingest.review_assembly import payment_proof
        for fee,ja in [('수강료','受講料'),('참가비','参加費')]:
            short=f'신청 다음 날 {fee}를 입금해 주세요.'
            owner='입금할 때는 신청자 명의로 입금을 부탁드립니다.'
            dest=f'申込翌日に、申込者名義で{ja}をお振り込みください。'
            for first in (short,fee+' 입금 안내입니다.\n입금 기한은 신청 다음 날입니다.'):
                for sep in ('\n',' '):
                    proof=first+sep+owner
                    for quote in [proof,first.splitlines()[0]]:
                        self.assertEqual(payment_proof(short,dest,quote,[proof]),(proof,''))

    def test_no_crossing_evidence_boundaries(self):
        from ingest.review_assembly import payment_proof
        src='신청 당일 체험비를 입금해주세요.'
        dst='신청 당일 이용자 이름으로 체험비를 입금해 주세요.'
        payer='입금시에는 이용자명으로 입금을 부탁드립니다.'
        ok=src+'\n'+payer
        for texts in ([src,payer],[src+'\t'+payer],[src+'\n\t'+payer],[src+' | '+payer],
                      [ok,'신청 당일 신청자 명의로 체험비를 입금해 주세요.'],[src+'\n\n'+payer],['[A]\n'+src+'\n[B]\n'+payer],
                      [src+'\n| 다른 비용 |\n'+payer],[src+'\n예약 마감\n'+payer],
                      ['성인 참가자만 '+ok],['성인 참가자만\n'+ok],
                      [ok+'\n단, 단체는 제외합니다.'],[ok+'\n입금시에는 신청자명으로 입금을 부탁드립니다.'],
                      [ok+'\n[다른 강좌]\n'+ok],[src+'\n보증금 '+payer],[src+'\n'+payer.replace('이용자','보호자')]):
            self.assertEqual(payment_proof(src,dst,src,texts),('','payment_context'),texts)
        for change in ('다음 날','보호자','보증금'):
            altered=dst.replace({'다음 날':'당일','보호자':'이용자','보증금':'체험비'}[change],change)
            self.assertFalse(payment_proof(src,altered,src,[ok])[0])

    def test_orphan_not_removed_without_complete_proof(self):
        for bad in ('other field','distinct quote','missing correction','conflict'):
            p=split_packet()
            rows=p['fixes']
            orphan=next(r for r in rows if r['issueKey']=='material_position' and r['field']=='contentKo')
            correction=next(r for r in rows if r['issueKey']=='materials' and r['field']=='contentKo')
            if bad=='other field':
                rows.remove(next(r for r in rows if r['issueKey']=='materials' and r['field']=='contentJa'))
                orphan=next(r for r in rows if r['issueKey']=='material_position' and r['field']=='contentJa')
            if bad=='distinct quote':
                orphan['quote']='신청 당일 체험비를 입금해주세요.'
            if bad=='missing correction':
                rows.remove(correction)
            if bad=='conflict':
                rows.append(dict(orphan,operation='move_target',before='진행 방식: 오프라인'))
            result=self.run_packet(p)
            self.assertTrue(any(r.get('issueKey')=='material_position' and r['field']==orphan['field']
                                and r.get('guard') and not r['after'] for r in result),bad)

    def test_limits_belong_to_receipt_not_candidate(self):
        rows=self.run_packet(limit_packet())
        self.assertTrue(all(r['kind']=='style' and r['operation']=='manual' and not r['after'] for r in rows))
        self.assertEqual(rows[0]['guard'],dict(operation='replace',assessment='fact',code='capacity_person',previous=15,proposed=20))
        self.assertEqual([r['guard']['code'] for r in rows[1:]],['capacity_mapping','grade_missing','grade_missing'])
        for old,new,code in [('3~6학년 이상 권장','3~5학년 이상 권장','grade_range'),
                             ('예약이 취소될 수 있습니다.','예약이 반드시 취소됩니다.','cancellation'),
                             ('어린이 보호자 동반 필수','어린이 보호자 동반 권장','obligation')]:
            row=result_row('contentKo',old,new,old,operation='replace',kind='style',comparison='wording')
            result,=self.run_packet(dict(fixes=[row],content={'contentKo':old},source=old))
            self.assertEqual(result['guard']['code'],code)
            self.assertFalse(result['after'])

    def test_placement_needs_role_and_verbatim_proof(self):
        for heading,line in [('장소 안내','집결 장소: 시민회관 북문'),('신청 방법','공식 홈페이지에서 예약해 주세요.')]:
            old='- **참가 조건:** '+line
            base=result_row('contentKo',old,'',line,operation='move_from',comparison='summary_change')
            anchor='**'+line+'**'
            target=dict(base,before=anchor,operation='move_target')
            # Add a second issue key that only identifies the source.
            p=dict(source=line,content={'contentKo':'[대상]\n누구나\n'+old+'\n['+heading+']\n'+anchor+'\n기타 안내'},
                   fixes=[dict(base,issueKey='duplicate'),target,base])
            result,=self.run_packet(p)
            self.assertEqual((result['kind'],result['operation']),('style','relocate'))
            self.assertIn(line,result['after'])
            self.assertNotIn(old,result['after'])
            p['content']['contentKo']=p['content']['contentKo'].replace(heading,'참가 자격')
            self.assertTrue(all(not r['after'] for r in self.run_packet(p)))

    def test_explicit_delete(self):
        line='- **문의:** 안내 데스크'
        row=result_row('contentKo',line,'','',kind='style',comparison='wording',operation='delete_duplicate')
        for suffix,expected in [('\n- 문의: 안내 데스크','delete_duplicate'),('','manual'),('\n[다른 장소]\n- 문의: 안내 데스크','manual')]:
            self.assertEqual(self.run_packet(dict(content={'contentKo':line+suffix},fixes=[row],source='안내'))[0]['operation'],expected)


def worker_fixture(sql,case=None):
    def rpc(name,args):
        assert name in {'assistance_quality_take','assistance_finish','assistance_quality_failed','assistance_read','assistance_quality_prepare',
                        'quality_batch_prepare','quality_batch_claim','quality_batch_step','quality_batch_take','quality_batch_status'}
        return sql('select public.'+name+'('+','.join(key+'=> $'+str(n) for n,key in enumerate(args,1))+')',list(args.values()))

    packet=safety_packet(case) if case else group_packet()
    unique='신청기간: 2026-10-01 ~ 2026-10-12'
    packet['content']['contentKo']+='\n'+unique
    packet['content']['contentJa']+='\n申請期間: 2026-10-01 ～ 2026-10-12'
    packet['source']+='\n'+unique
    bad_delete=dict(result_row('contentKo',unique,'',unique,key='delete_period',comparison='summary_change',
                               operation='replace'),reason='시스템이 보충하는 중복 행이므로 삭제합니다.')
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
        assert data['lineRefs']['contentKo']['@L1']==packet['content']['contentKo'].splitlines()[0][:32]
        assert data['fullContext']==packet['content'] and data['archivedEditorialRules']==policy
        models.append(stage)
        return {'rows':[*packet['fixes'],bad_delete]}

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
    if case:
        entry=next(r for r in sql('select public.quality_batch_catalog()',[]) if r['id']==candidate)
        assert entry['fact']==(case not in ('capacity','exhibit','limits','museum')) and models==['candidate_quality'],result
        if case in ('booking','blocked'):
            ko,ja=result
            assert ko['after']==ko['before'].replace('개인별로 ','')
            if case=='blocked':
                assert not ja['after'] and ja['guard']['focus']=='個人ごとに' and ja['guard']['code']=='priority'
            else:
                assert ja['after']==ja['before'].replace('個人ごとに','')
        else:
            assert [r.get('operation') for r in result]=={'workshop':['relocate']*3+['insert_after','relocate','insert_after','replace'],'museum':['replace']*2,'limits':[],'split':['relocate']*3+['insert_after','relocate','insert_after']+['relocate']*2,'craft':['relocate']*3+['insert_after','relocate','insert_after']+['relocate']*2,'exhibit':['replace']*2,'empty':['manual']*4,'move':['relocate']*2,'capacity':['replace']*2,'scope':['relocate']*3+['insert_after','relocate','insert_after']+['relocate']*2}[case],result
        assert sql('select candidate from public.fixture where id=$1',[candidate])==detail
        if case=='limits':
            assert result==[] and not any(entry[k] for k in ('style','manual','fact'))
        if case in ('workshop','museum'):
            assert entry['style']==(case=='museum') and not entry['manual']
            assert all(r['after'] and not r.get('guard') for r in result)
        if case=='split':
            assert len({r['issueKey'] for r in result})==4
            assert all('이용자명으로' in r['quote'] and r['kind']=='style' for r in result[-2:])
        if case=='empty':
            assert all(r['guard']['code']=='empty' for r in result)
        return dict(source=packet['source'],content=packet['content'],result=result,fact=entry['fact'])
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
    def all_rows():
        index={r['id']:r for r in sql('select public.quality_batch_catalog()',[])}
        return [index[item] for item in ids]

    def queue(selected):
        request=str(uuid4())
        assert rpc('quality_batch_prepare',dict(p_run=request,p_items=selected))
        return request

    def check(item):
        return rpc('assistance_read',dict(p_kind='quality',p_id=item,p_version=version))

    # A completed set followed by eight confirmed failures and an unresolved attempt.
    for i,item in enumerate(ids[11:],11):
        sql("update machimoa_review.review_assistance set result=null,quality_failure=case when $2 then 'unanchored_quality_review' end, quality_retry_used=false where item=$1",[item,i<19])
    def eligible_count():
        run_id=queue(all_rows())
        states=rpc('quality_batch_status',dict(p_run=run_id))
        return sum(step['state']=='waiting' for step in states)
    assert eligible_count()==11
    assert sql('apply-partial-quality-migration',[])
    assert eligible_count()==19
    assert len(models)==21
    original=all_rows()
    available=[r for r in original if r['retryAllowed']]
    assert len(available)==19 and original[-1]['quality']=='unknown'
    failed=[r for r in available if r['quality']=='incomplete']
    assert len(failed)==8
    untouched=[check(item) for item in ids[:11]]
    korean,japanese=packet['fixes']
    valid=[korean]+[result_row(field,packet['content'][field],text,'',kind='style',comparison='wording',
                                operation='replace',key=field) for field,text in
                    [('titleKo','단체 해설 안내'),('titleJa','団体向けの解説'),('summaryKo','해설 참여 안내'),('summaryJa','解説のご案内')]]
    invalid=dict(japanese,quote='가짜 원문 인용')
    replies=iter([valid+[invalid],[invalid],[],[],[],[],[],[]])
    def mixed(stage,data):
        empty(stage,data)
        return {'rows':next(replies)}
    provider.review_advice.side_effect=mixed
    before=len(models)
    batch=queue(failed)
    assert worker.quality_batch(batch)['counts']['completed']==8
    assert len(models)-before==8 and [check(item) for item in ids[:11]]==untouched
    partial=check(ids[11])['result']
    assert [r['kind'] for r in partial]==['fact','evidence']+['style']*4
    assert sum(bool(r['after']) for r in partial)==5 and '가짜 원문 인용' not in str(partial)
    only_evidence=check(ids[12])['result']
    assert len(only_evidence)==1 and only_evidence[0]['kind']=='evidence'
    assert all_rows()[12]['manual'] and not all_rows()[12]['fact'] and check(ids[13])['result']==[]
    assert not check(ids[-1])['retryAllowed']
    for item in ids[11:19]:
        sql("update machimoa_review.review_assistance set result=null,quality_failure='invalid_review',quality_retry_used=true where item=$1",[item])
    # Explicit retries can follow a second confirmed failure. No replay or implicit retry.
    again=all_rows()
    assert sum(bool(r['retryAllowed']) for r in again)==19
    provider.review_advice.side_effect=empty
    before=len(models)
    batch=queue(again[2:19])
    assert worker.quality_batch(batch)['counts']['completed']==17
    assert len(models)-before==17 and [check(item) for item in ids[:2]]==untouched[:2]
    assert worker.quality_batch(batch)['code']=='queue_snapshot_changed'
    assert len(models)-before==17
    batch=queue([again[-1],again[2],again[0]])
    sql('update public.fixture set candidate=$1 where id=$2',[{**detail,'id':ids[0],'version':'e'*64},ids[0]])
    assert worker.quality_batch(batch)['counts']['state_skipped']==3
    assert len(models)-before==17
    for pos,exception,expected in [(3,TimeoutError(),'quality_response_unknown'),(5,None,'quality_provider_stop')]:
        from ingest.ai_errors import AiJobError
        provider.review_advice.side_effect=exception or AiJobError('ai_http_429')
        before_calls=provider.review_advice.call_count
        response=worker.quality_batch(queue(all_rows()[pos:pos+2]))
        assert response['code']==expected and response['counts']['unprocessed']==1,response
        assert provider.review_advice.call_count==before_calls+1 and check(ids[pos])['result']==[]
    assert not check(ids[3])['retryAllowed']
    assert len(models)==46
    # Lost receipt: keep the last success readable, block replay even on another tab.
    uncertain=prepare(successful)
    assert rpc('assistance_quality_take',dict(p_run=uncertain))['recheck']
    assert read()['pending'] and read()['result']==result and not read()['retryAllowed']
    assert not rpc('assistance_quality_prepare',dict(p_id=candidate,p_version=version,p_run=str(uuid4()),p_previous=uncertain))
    sql('update public.fixture set candidate=$1 where id=$2',[{**detail,'version':'d'*64},candidate])
    assert not rpc('assistance_finish',dict(p_kind='quality',p_id=candidate,p_version=version,p_run=uncertain,p_result=[]))
    assert read()['result']==result and len(models)==46
    return dict(source=packet['source'],content=packet['content'],result=result,prior=retained['result'],partial=partial,onlyEvidence=only_evidence)


if __name__=='__main__' and '--sql-fixture' in sys.argv:
    def query(statement,args):
        print(json.dumps({'query':statement,'args':args}),flush=True)
        reply=json.loads(input())
        if 'error' in reply:
            raise RuntimeError(reply['error'])
        return reply.get('value')
    receipt=worker_fixture(query)
    receipt['safety']={case:worker_fixture(query,case) for case in ('empty','move','capacity','scope','craft','exhibit','split','limits','workshop','museum','booking','blocked')}
    print(json.dumps({'receipt':receipt}),flush=True)
