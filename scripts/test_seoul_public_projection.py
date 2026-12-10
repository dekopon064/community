"""Frozen Seoul generation claims, fake RPC and translation. No external I/O."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

import test_program_ai as booking
from types import SimpleNamespace
from ingest.pc_worker_existing import ExistingWorkers
from ingest.program_ai import ProgramAIAdapter
from test_pc_worker_all import item, Queue
from test_reclassification_ai import context as classified_context
from ingest.connectors.seoul_reservation import parse_seoul_date
from ingest.seoul_evidence import activity_locations
from test_seoul_content import fake_japanese

VENUE = '잠실한강공원 사각사각플레이스'
PHOTO = '사진 촬영을 원하지 않는 경우 사전에 말씀해 주시면 제외해드립니다.'
PAY = '신청 당일 체험비를 입금해주세요.'
MATERIAL = '체험판에 부착한 자개 외에 잔여 재료 반출은 불가합니다.'
GUARDIAN = '어린이는 보호자 동반 필수'
START, END = 'SVCOPNBGNDT', 'SVCOPNENDDT'


def generation(description, date='2099-12-19', *, extra_facts=None, raw_ko='', venue=VENUE,
               preserve_dates=False, start=None, end=None, classified=False):
    c = booking.context()
    f = c['facts']
    f.update(description=description, activity_evidence=[], conditions=[], residence_evidence=[],
             target_raw='성인, 어린이', fee_amounts=[], fee_kind='free')
    f['periods'].update({START:parse_seoul_date(start or date+' 00:00:00'),
                         END:parse_seoul_date(end or date+' 00:00:00'),
                         'RCPTENDDT':parse_seoul_date('2099-12-10 00:00:00')})
    f.update(extra_facts or {})
    c['observedFacts'] = deepcopy(f)
    c['editorialEvidence'] = {'officialFields':[dict(field='venue', origin='structured', value=venue)] if venue else []}
    c['reservationSourcePeriods'] = {} if preserve_dates else {k:deepcopy(f['periods'][k]) for k in (START, END)}
    booking.bind_program_filters(c)
    c['failurePolicy'] = {'policy':'no_retry','attempt':'a'*64}
    if classified:
        native = c['facts']
        classified_claim = classified_context('program', 'seoul_reservation')
        classified_claim['facts'].update(delivery='offline', deadlineOn='2099-12-10')
        classified_claim.update(filters=c['filterContext']['data'],body=description,
                                editorialEvidence=c['editorialEvidence'],failurePolicy=c['failurePolicy'],
                                reservationSourcePeriods=c['reservationSourcePeriods'])
        classified_claim['nativeConfirmedFacts']['programFacts'] = native
        c = classified_claim
    row = item(82, **({'classificationVersion':c['classificationVersion']} if classified else {}))
    c.update(jobId=row['jobId'],sourceItemId=row['sourceItemId'],revision=row['revision'])
    queue = Queue([row])
    calls, packets = [], []
    def rpc(name, args):
        calls.append(name)
        if name == 'admin_review_ai_queue':
            return queue.rpc(name,args)
        if name in ('claim_seoul_program_ai_no_retry','claim_queued_classification_no_retry'):
            claim = deepcopy(c)
            claim['workerId'] = args['p_worker_id']
            if classified:
                return claim
            claim['filterContext']['workerId'] = claim['workerId']
            return [claim]
        if name in ('finish_seoul_program_ai','finish_reclassified_content_ai'):
            packets.append(args['p_output'])
            return {'outcome':'inserted','candidateId':booking.ID}
        raise AssertionError(name)
    summary = '[한 줄 요약]\n현장에서 진행하는 체험입니다.\n[주요 내용]\n' + (raw_ko or '안내된 활동을 체험합니다.')
    def summarize(packet, *_args, **kwargs):
        calls.append('summary')
        packets.append(json.loads(packet))
        return summary,'success','fixture'
    def translate(_title, body):
        calls.append('translate')
        packets.append(body)
        place_ja = '蚕室漢江公園サガクサガクプレイス' if venue == VENUE else '合成会場'
        ja = body.replace('제외해드립니다.', '除外します。').replace('장소:', '会場:')
        return '体験', fake_japanese(ja.replace(venue or VENUE, place_ja)), 'success','fixture'
    original = deepcopy(c)
    with patch('socket.socket.connect',side_effect=AssertionError('external connection')):
        model = SimpleNamespace(summarize_program_ko=summarize, translate_ja=translate)
        worker = ExistingWorkers('fixture', ai_context=lambda:(ProgramAIAdapter(rpc),model,lambda:None))
        result = worker(dict(source='all', kind='ai', limit=1))
    assert original == c
    assert result['counts'].get('completed') == 1, (result, calls)
    claim_call = 'claim_queued_classification_no_retry' if classified else 'claim_seoul_program_ai_no_retry'
    save_call = 'finish_reclassified_content_ai' if classified else 'finish_seoul_program_ai'
    assert [v for v in calls if v != 'admin_review_ai_queue'] == [claim_call,'summary','translate',save_call]
    packet, translated, saved = packets
    assert translated == saved['contentKo']
    return saved, packet


class PublicProjectionTests(unittest.TestCase):
    def test_forest_and_new_date(self):
        for day, slot in [('2099-12-19','17:30~18:30'),('2099-08-21','14:10~16:20')]:
            details = f'개최일: {day}\n1회차: {slot} 야외 체험'
            saved, packet = generation(details, day, raw_ko='운영 회차는 '+slot+'입니다.')
            self.assertNotIn('periods', packet['operatorSupplementedFields'])
            self.assertNotIn(day+' 00:00', saved['contentKo'])
            self.assertNotIn(day+' 00:00', saved['contentJa'])
            self.assertIn(slot, saved['contentKo'])
            self.assertIn('2099-12-10 00:00', saved['contentKo'])
            self.assertEqual(packet['currentFacts']['periods'][END]['precision'],'day')

    def test_conflicting_year_is_not_rewritten(self):
        details = '운영기간: 2099.12.31\n별도 공지에는 98년 12월 31일로 기재되어 있습니다.\n1회차: 10:00\n2회차: 14:00'
        saved, packet = generation(details,'2099-12-31',raw_ko='안내된 시각은 10:00, 14:00입니다.')
        self.assertNotIn('2099-12-31 00:00',saved['contentKo'])
        self.assertIn('98년',packet['currentFacts']['description'])
        details = '운영일시: 98년 12월 31일(목) 10:00, 14:00\\n현장에서 가족 단위로 참여합니다.'
        saved, packet = generation(details,'2099-12-31',raw_ko='안내된 시각은 10:00, 14:00입니다.')
        self.assertNotIn('2099-12-31 00:00',saved['contentKo'])
        self.assertEqual(packet['currentFacts']['description'],details)
        for time in ('10:00','14:00'):
            self.assertIn(time,saved['contentKo'])

    def test_reclassified_private_candidate_uses_same_projection(self):
        desc = f'개최일: 2099-12-19\n장소: 안내 🚩\n체험장소: {VENUE}\n1회차: 17:30~18:30'
        saved, packet = generation(desc,extra_facts={'activity_evidence':['안내 🚩']},classified=True)
        self.assertIn(VENUE,saved['contentKo'])
        self.assertNotIn('2099-12-19 00:00',saved['contentKo'])
        self.assertNotIn('안내 🚩',saved['contentKo'])
        self.assertEqual(packet['nativeConfirmedFacts']['programFacts']['periods'][END]['value'],'2099-12-19')

    def test_real_and_reviewed_midnight(self):
        for text, keep in [('개최일: 2099-12-19\n운영 시간: 00:00 시작',False),
                           ('개최일: 2099-12-19\n야간 운영 시간은 자정까지입니다.',False),
                           ('개최일: 2099-12-19\n운영 종료는 밤 12시입니다.',False),
                           ('개최일: 2099-12-19\n확정한 야간 운영 안내입니다.',True),
                           ('공식 자료에 운영 기간의 시각을 판단할 다른 근거가 없습니다.',False)]:
            with self.subTest(text=text):
                saved,_ = generation(text,preserve_dates=keep)
                self.assertIn('2099-12-19 00:00',saved['contentKo'])
        saved,_=generation('운영 시간: 23:15~다음 날 00:25. 공식 야간 프로그램입니다.',
                           start='2099-12-19 23:15:00',end='2099-12-20 00:25:00')
        self.assertIn('2099-12-19 23:15 ~ 2099-12-20 00:25',saved['contentKo'])

    def test_venue_heading_extraction_and_legacy_claim(self):
        for heading,place in [('안내 🚩',VENUE),('세부 안내 📍','새솔공원 공예실')]:
            desc = f'장소: {heading}\n체험장소: {place}\n현장에서 직접 작품을 완성합니다.'
            self.assertEqual(activity_locations(desc),(place,))
            saved,_=generation(desc,extra_facts={'activity_evidence':[heading]},venue=place)
            self.assertIn(place,saved['contentKo'])
            self.assertNotIn(heading,saved['contentKo'])
            self.assertIn('蚕室漢江公園サガクサガクプレイス' if place == VENUE else '合成会場',saved['contentJa'])
            following = desc.replace('체험장소: ', '')
            self.assertEqual(activity_locations(following), (place,))
            saved,_ = generation(following,extra_facts={'activity_evidence':[heading]},venue=place)
            self.assertIn(place,saved['contentKo'])

    def test_conditions_have_one_complete_destination(self):
        desc = '\n'.join([PHOTO, PAY, MATERIAL, GUARDIAN])
        saved,_=generation(desc,extra_facts={'conditions':['제외해드립니다.',PAY,MATERIAL,GUARDIAN]},
                           raw_ko=PHOTO+'\n'+MATERIAL+'\n[신청 방법]\n'+PAY)
        ko=saved['contentKo']
        self.assertEqual(ko.count(PHOTO),1)
        self.assertEqual(ko.count(PAY),1)
        self.assertEqual(ko.count(MATERIAL),1)
        self.assertIn(GUARDIAN,ko.split('[대상]')[1].split('[일정 안내]')[0])
        self.assertNotIn('참가 조건:** 제외',ko)
        self.assertNotIn('参加条件:** 除外',saved['contentJa'])
        self.assertIn(PAY,ko.split('[신청 방법]')[1])
        self.assertIn(MATERIAL,ko.split('[주요 내용]')[1])

    def test_reviewed_venue_and_only_end_padded(self):
        saved,_ = generation('개최일: 2099-12-19\n운영 회차는 17:30~18:30입니다.',
                             start='2099-12-19',extra_facts={'activity_evidence':['새솔문화원 작업실']})
        self.assertIn('새솔문화원 작업실', saved['contentKo'])
        self.assertNotIn(VENUE,saved['contentKo'])
        self.assertNotIn('2099-12-19 00:00',saved['contentKo'])

    def test_complete_photo_guidance_already_in_summary(self):
        notice = '촬영을 원하지 않으면 미리 말씀해 주세요.'
        saved,_ = generation(PHOTO+'\n'+GUARDIAN, extra_facts={'conditions':['제외해드립니다.', GUARDIAN]},
                             raw_ko='수업 중 사진을 촬영합니다.\n'+notice)
        self.assertIn(notice, saved['contentKo'])
        self.assertNotIn(PHOTO, saved['contentKo'])
        self.assertIn(GUARDIAN, saved['contentKo'])
        # A condition that changes the scope cannot cover the whole source rule.
        limited = '어린이만 촬영을 원하지 않으면 미리 말씀해 주세요.'
        saved,_ = generation(PHOTO+'\n'+GUARDIAN, extra_facts={'conditions':['제외해드립니다.', GUARDIAN]},
                             raw_ko=limited)
        self.assertIn(PHOTO, saved['contentKo'])

    def test_distinct_meeting_and_no_contact_as_venue(self):
        desc=f'행사장소: {VENUE}\n집결 장소: 북문 매표소\n현장에서 체험을 진행합니다.'
        saved,_=generation(desc,extra_facts={'activity_evidence':[VENUE]},raw_ko='현장에서 진행하는 가족 체험입니다.')
        self.assertIn(VENUE,saved['contentKo'])
        self.assertIn('집결 장소: 북문 매표소',saved['contentKo'])
        saved,_=generation('문의처 주소: 한빛로 25\n온라인으로 진행하는 설명회입니다.',
                           extra_facts={'activity_evidence':[]},venue=None)
        self.assertNotIn('한빛로 25',saved['contentKo'])
        self.assertEqual(activity_locations('장소: 안내 🚩\\n문의처: 한빛문화센터'), ())
        saved,_=generation('문의처 주소: 한빛로 25\\n별도 행사장 안내는 없습니다.',venue='한빛로 25')
        self.assertNotIn('한빛로 25',saved['contentKo'])
