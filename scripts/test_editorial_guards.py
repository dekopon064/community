"""Local adversarial responses and synthetic worker fixtures only."""
from unittest import TestCase
from unittest.mock import Mock
import test_program_ai as booking
from test_editorial_alignment import result_row, context
from ingest.review_assistance import quality_rows, translation_findings
from ingest.reclassification_ai import merge_visitor_information
from ingest.myseoul_content import participation_constraints
from ingest.seoul_fact_roles import public_roles


def advise(body, rows, source):
    model = Mock()
    model.review_advice.return_value = {'rows': rows}
    return quality_rows(lambda: model, source, {}, {'contentKo': body}, {})


def findings(ko, ja):
    return translation_findings(dict(titleKo='안내', titleJa='案内', contentKo=ko, contentJa=ja), {})


class EditorialGuards(TestCase):
    def test_seven_bodies_eleven_false_deletions(self):
        for day in range(1, 8):
            period = f'- **신청기간:** 2027-01-0{day} ~ 2027-01-10\n- **진행기간:** 2027-02-01 ~ 2027-02-20'
            rows = [period] + ([f'- **정원:** 회당 {day+12}명'] if day <= 4 else [])
            body = '[일정 안내]\n' + '\n[신청 방법]\n'.join(rows) + '\n- 예약 인원: 1회 5명'
            advice = [dict(result_row('contentKo', row, '', row, comparison='summary_change',
                                  operation='replace'), reason='시스템이 별도 표시하므로 중복 삭제') for row in rows]
            with self.subTest(day=day):
                self.assertEqual(advise(body, advice, body), [])

    def test_distinct_capacity_and_duplicate(self):
        line = '정원: 회당 15명'
        row = dict(result_row('contentKo',line,'',line),reason='중복입니다.')
        self.assertEqual(advise(line+'\n예약 인원: 1회 15명',[row],line),[])
        result = advise(line+'\n'+line,[row],line)
        self.assertEqual([(r['kind'], r['after']) for r in result],[('style','')])

    def test_unsafe_rewrite(self):
        for old,new in [('어린이 보호자 동반 필수','어린이 보호자 동반 필수 아님'),
                        ('회당 15명, 1회 5명 예약','정원 15명'),
                        ('신청 링크: https://example.org/form','홈페이지: https://example.org/form'),
                        ('1시간 이용, 장비 대여 포함','이용료 1,000원')]:
            row = result_row('contentKo',old,new,old,operation='replace',comparison='wording',kind='style')
            self.assertEqual(advise(old,[row],old)[0]['after'],'')

    def test_worker_reservation_venue(self):
        for place in ('석촌호수 아뜰리에','잠실한강공원 사각사각플레이스','새봄센터 2층'):
            c = booking.context()
            for f in (c['facts'],c['observedFacts']):
                f.update(activity_evidence=[],description='성인 공예의 체험 안내입니다. 신청자 전원이 직접 작품을 만듭니다.')
            booking.bind_program_filters(c)
            c['editorialEvidence']={'officialFields':[dict(origin='structured',field='venue',value=place)]}
            _,translate,_ = booking.providers(c)
            spy = Mock(side_effect=translate)
            result,events,inputs = booking.ProgramAITests().run_job(c, translate=spy)
            self.assertEqual(result.completed,1)
            self.assertEqual([n for n,_ in events],['claim_seoul_program_ai','finish_seoul_program_ai'])
            self.assertEqual(len(inputs),1)
            self.assertIn(place,str(inputs[0]))
            saved = events[-1][1]['p_output']['contentKo']
            self.assertEqual(spy.call_args.args[1],saved)
            self.assertEqual(saved.count(place),1)
            self.assertIn('오프라인', saved)

    def test_no_venue_assumption(self):
        from ingest.editorial_evidence import supplement_reservation_venue
        c=booking.context()
        place='한빛회관 서관'
        c['editorialEvidence']={'officialFields':[dict(origin='structured',field='venue',value=place)]}
        for mode,desc,activity in [('offline','코스별 장소가 다릅니다.',[]),('online','비대면',[]),
               ('offline','대면 교육',['다른 시설']),('offline','집결 장소: 공원 입구',[])]:
            c['facts'].update(delivery_mode=mode,description=desc,activity_evidence=activity)
            self.assertEqual(supplement_reservation_venue('안내',c),'안내')
        c['title']=place+' 안내'
        c['facts'].update(description='행사 안내')
        self.assertEqual(supplement_reservation_venue('공연',c),'공연')

    def test_archived_generation_instructions(self):
        from ingest.ai_claude import SEOUL_SCHEDULE_DISPLAY_RULES, MYSEOUL_FEE_RULES
        from ingest.ai_chatgpt_plan import ChatGPTPlanAdapter
        from test_ingest_ai_chatgpt_plan import streamed, verified_session
        from test_ingest_ai_openai import response
        from ingest.chatgpt_plan_protocol import PROGRAM_PLAN_MODEL
        for rule in (SEOUL_SCHEDULE_DISPLAY_RULES,MYSEOUL_FEE_RULES):
            client=streamed([response('{"rows":[]}')],model=PROGRAM_PLAN_MODEL)
            model=ChatGPTPlanAdapter(session=verified_session(PROGRAM_PLAN_MODEL),client=client)
            self.addCleanup(model.close)
            quality_rows(lambda:model,'원문',{},dict(contentKo='후보'),{},editorial_rules='기존 기준\n'+rule)
            instructions=client.calls[0]['instructions']
            self.assertIn('기존 기준',instructions)
            self.assertNotIn(rule.strip(),instructions)
            self.assertIn('완성본',instructions)
            self.assertIn('전시물 조작법',instructions)
            self.assertIn('교통 경로',instructions)

    def test_decisions_and_uncertainty(self):
        from ingest.reclassification_ai import classification_input, protected_sections
        import json
        c=context('event','seoul_culture_portal')
        c.update(portalReviewedFacts={'portal_information_conflict:hours_ab':'경관조성 매일 17:00~23:00'},
                 portalSchedule={'overall':'','sessions':''})
        self.assertIn('23:00',str(json.loads(classification_input(c))['confirmedFestivalFacts']))
        self.assertIn('23:00',str(protected_sections(c)))
        old='연말 행사 안내'
        conflict=result_row('contentKo',old,'2027년으로 변경','2026년',kind='evidence',comparison='source_check',operation='manual')
        row,=advise(old,[conflict],'2026년 / 2027년')
        self.assertEqual((row['kind'],row['after']),('evidence',''))

    def test_booking_context(self):
        f = booking.context()['facts']
        photo = '사진 촬영을 원하지 않는 경우 사전에 말씀해 주시면'
        f.update(description=photo+'\n제외해드립니다.',conditions=[
            '신청 당일 체험비를 입금해주세요.','제외해드립니다.','잔여 재료의 개인 소장 및 외부 반출은 불가합니다.'])
        roles = public_roles(f)
        self.assertIn(photo,str(roles['activity']))
        self.assertIn('잔여 재료',str(roles['activity']))
        self.assertIn('입금',str(roles['booking']))
        f['description']=photo+' 제외해드립니다.'
        self.assertIn(photo,str(public_roles(f)['activity']))
        f['description']='다른 공지입니다.'
        self.assertNotIn('제외해드립니다',str(public_roles(f)))

    def test_myseoul_age_and_deadline(self):
        age='5세 이상 관람가(2021년생 포함 이전 출생자)'
        self.assertEqual(participation_constraints(dict(conditions=['✅신청기간 : 11월 30일 ~ 선착순 마감'],description='- '+age)),[age])

    def test_culture_conditions(self):
        for fee,age,venue in [('1회 1시간 1,000원, 스케이트화·헬멧 대여 포함, 20인 이상 단체 할인','누구나','야외 광장'),
                              ('공연별 요금 상이','8세 이상','제1관 / 제2관'),
                              ('기본요금 무료, 프로그램별 요금 별도','가족','동측 공원 / 서측 공원'),
                              ('관람료 무료, 예매보증금 1만원 환불','12세 이상','공연장')]:
            c=context('event','seoul_culture_portal')
            c['nativeConfirmedFacts']['programFacts']={}
            c['facts']['delivery']='offline'
            c.update(portalSchedule={'overall':'11:00~20:30','sessions':''},editorialEvidence={'officialFields':[
                dict(origin='structured',field=k,value=v) for k,v in [('fee',fee),('venue',venue),('audience',age)]]})
            body=merge_visitor_information('[한 줄 요약]\n관람 안내\n[주요 내용]\n공연',c)
            for value in (fee,age,venue):
                self.assertEqual(body.count(value),0 if value == '누구나' else 1)

    def test_equivalent(self):
        for ko,ja in [('월요일은 휴관하며, 시설 관람시간은 화~일요일 09:00~18:00, 입장마감은 17:30입니다.',
                       '月曜日は休館で、施設の観覧時間は火～日曜日の9時～18時、最終入場は17時30分です。'),
                      ('16세기 조선시대','16世紀の朝鮮時代'),('16세 이상','16歳以上'),('1회 1시간','1回1時間'),
                      ('회당 15명','各回15名'),('1만원','10,000ウォン'),('09:00','9時'),('17:30','17時30分'),
                      ('화~일요일 09:00~18:00','火～日曜日の9時～18時'),('목~토요일 08:00~15:00','木～土曜日の8時～15時')]:
            with self.subTest(ko=ko):
                self.assertFalse(findings(ko,ja))

    def test_changed(self):
        for ko,ja in [('16세 이상','18歳以上'),('회당 15명','合計15名'),('1만원','1,000ウォン'),
                      ('10:00~21:30','10:00～20:30'),('화~일요일 09:00~18:00','水～日曜日の9時～18時'),
                      ('금·토 ~24:30','土は24:30まで'),('수·목 ~24:45','水・木は24:30まで')]:
            with self.subTest(ko=ko):
                self.assertTrue(findings(ko,ja))

    def test_overall_and_exception(self):
        ko='- 전체 행사 시간: 10:00~21:30 (금,토 ~24:30)\n- 운영 시간: 10:00~21:30 (금,토 ~24:30)'
        ja='- イベント全体の開催時間：10:00～21:30（金・土は24:30まで）\n- 営業時間：10:00～21:30（金・土は%sまで）'
        for time in ('翌日00:30','24:30'):
            self.assertFalse(findings(ko,ja%time))
        self.assertEqual(len(findings(ko,ja%'24:45')),1)

    def test_navigation(self):
        ko='[신청 방법]\n프로그램 3일 전까지 ‘마이페이지’에서 예약을 취소해 주세요.'
        ja='[申請方法]\nプログラムの3日前までに「마이페이지」（マイページ）で予約をキャンセルしてください。'
        self.assertFalse(findings(ko,ja))
        for bad in [ja.replace('마이페이지','예약관리'),ja.replace('申請方法','主な内容'),ja+' 잘못된 안내',ja.replace('で予約をキャンセルしてください','です')]:
            self.assertTrue(findings(ko,bad))
