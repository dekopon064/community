"""Synthetic source/translation pairs and the portal failure receipt sent to the admin."""
import json
import sys
import unittest
from unittest.mock import Mock

from ingest.ai_errors import ValidationError
from ingest.ai_chatgpt_plan import ChatGPTPlanAdapter
from ingest.ai_failure_policy import terminate_no_retry
from ingest.program_failure_diagnostic import program_failure_detail
from ingest.region_ja_glossary import validate_japanese_output
from ingest.translation_validation import validate_translation_fidelity
from test_common_schedule import compare
from uuid import UUID

SKATE = '기본 10:00~21:30 (금,토 ~24:30)'
REVERSED = '金・土曜日は10時～翌日0時30分 / 通常10時～21時30分'
SUFFIX = '10時～翌日0時30分（金・土） / 通常10時～21時30分'
DANCE_LINE = '時間は10:00。ステージの案内は사전예약입니다。'


def save_receipt(verify):
    """Real error serialization and fenced failure RPC with an in-memory store."""
    claim = dict(jobId=str(UUID(int=1)), revision='a'*64, claimedAt='2026-01-01T00:00:00Z',
                 leaseUntil='2026-01-01T00:10:00Z', workerId=str(UUID(int=2)))
    claim['failurePolicy'] = {'policy':'no_retry', 'attempt':'f'*64}
    store = {}
    def rpc(name, args):
        assert name == 'fail_portal_ai_no_retry'
        store[args['p_job_id']] = json.loads(json.dumps(args['p_failure_detail']))
        return 'failed'
    try:
        verify()
    except ValidationError as error:
        terminate_no_retry(Mock(invoke=rpc), claim, error, failure_rpc='fail_portal_ai_no_retry',
                           failure_detail=program_failure_detail('translation', error))
        return store[claim['jobId']]
    raise AssertionError('invalid translation accepted')


def worker_receipt(ko, ja):
    # Exercise the PC Pro adapter's normal payload and translation validation.
    adapter = Mock(_summary_ready=True, _translation_attempted=False)
    adapter._create.return_value = {'title_ja': '日程', 'content_ja': ja}
    receipt = save_receipt(lambda: ChatGPTPlanAdapter.translate_ja(adapter, '일정', ko))
    adapter._create.assert_called_once()
    return receipt


def language_receipt(line):
    return worker_receipt('안내', '紹介\n'*36+line)


def receipts():
    language = language_receipt(DANCE_LINE.replace('입니다', 'です'))
    hidden = language_receipt(DANCE_LINE.replace('입니다', 'です')+' contact@example.invalid')
    legacy = dict(language, location={'field':'content_ja','line':37}, jaExcerpt='10:00')
    legacy.pop('languageContext', None)
    missing = save_receipt(lambda: compare([SKATE], [REVERSED.split(' / ')[0]]))
    named = save_receipt(lambda: compare(['공연 A: '+SKATE], ['公演 A：'+SUFFIX.split(' / ')[0]]))
    def edited(original, replacement):
        return save_receipt(lambda: compare([SKATE], [SUFFIX.replace(original, replacement)]))
    left = '기본 10:00~21:30 (금,토 ~24:30)'
    right = '10時～翌日0時30分 /（金・土）通常10時～21時30分'
    ambiguous = worker_receipt('- 하나\n- 둘\n- 셋\n- '+left, '- 一\n- 二\n- 三\n- '+right)
    addition = worker_receipt('- 운영 시간: 10:00~21:30 (금,토 ~24:30)',
                              '- 営業時間：通常10時～21時30分 / 金・土は10時～翌日0時30分')
    return dict(added_opening=addition, ambiguous=ambiguous, outside=language_receipt('案内は기린です'),
                main=worker_receipt('공연', '[主な内容]\n案内は부채춤です。'),
                menu=worker_receipt('[신청 방법]\n검색어 ‘예약 확인’을 입력하세요.',
                                    '[申請方法]\n検索語「다른 항목」を入力してください。'),
                old_dance={'stage':'translation','code':'ai_schema_error','rule':'translation_language',
                           'reason':'untranslated_hangul','location':{'field':'content_ja','line':37,'column':14},
                           'excerptOmission':'outside_vocabulary'},
                old_skate={**ambiguous, 'actual':ambiguous['expected'],
                           'koCandidateQuotes':[': 10:00~21:30','금,토 ~24:30'],
                           'jaCandidateQuotes':['10時～21時30分','翌日0時30分']},
                legacy_column={k:v for k,v in hidden.items() if k not in ('excerptOmission','languageContext')},
                language=language, hidden=hidden, legacy=legacy, missing=missing, named=named,
                missing_friday=edited('金・', ''), minute=edited('30分（金', '45分（金'),
                rollover=edited('翌日', ''))


class ScopedSchedules(unittest.TestCase):
    def test_generic_hours_heading_with_base_and_exception(self):
        ko = '운영 시간: 10:00~21:30 (금,토 ~24:30)'
        ja = '営業時間：通常10時～21時30分 / 金・土は翌日0時30分まで'
        for variant in (ja, ja.replace('通常',''), '営業時間：金・土は翌日0時30分まで / 通常10時～21時30分'):
            with self.subTest(ja=variant):
                validate_translation_fidelity('일정','- '+ko,'日程','- '+variant)
                compare([ko], [variant])
        for original, replacement, reason in [('金・','','missing'), ('0時30分','0時45分','mismatch'),
                                               ('翌日','','mismatch'), ('通常10時～21時30分 / ','','missing')]:
            with self.subTest(edit=original):
                detail=worker_receipt('- '+ko,'- '+ja.replace(original,replacement))
                self.assertEqual((detail['rule'],detail['reason']),('dated_schedule_clock',reason))
                if reason == 'missing':
                    self.assertIsNone(detail['actual'])
                else:
                    self.assertIsNone(detail['expected'][2])
                    self.assertNotEqual(detail['expected'][3:], detail['actual'][3:])
        compare(['이용 시간: 08:15~19:15 (수,일 ~24:45)'],
                ['利用時間：水・日は翌日0時45分まで / 通常8時15分～19時15分'])
        other=worker_receipt('- '+ko,'- '+ja.replace('営業時間','公演時間'))
        self.assertEqual(other['reason'],'ambiguous')
        self.assertTrue(other['koCandidateQuotes'] and other['jaCandidateQuotes'])

    def test_exception_opening_claims_and_prompt(self):
        for ko_days, ja_days in [('금,토','金・土'),('화·목','火・木')]:
            ko = f'운영 시간: 09:15~21:30 ({ko_days} ~24:45)'
            full = ko.replace('~24:45','09:15~24:45')
            base = '通常9時15分～21時30分'
            closing = ja_days+'は翌日0時45分まで'
            explicit = closing.replace('翌日','9時15分～翌日')
            for source, exception in [(ko,closing), (full,explicit)]:
                target = '営業時間：'+exception+' / '+base
                compare([source], [target])
                adapter = Mock(_summary_ready=True, _translation_attempted=False)
                adapter._create.return_value = {'title_ja':'日程','content_ja':'- '+target}
                ChatGPTPlanAdapter.translate_ja(adapter, '일정', '- '+source)
                adapter._create.assert_called_once()
                instruction = adapter._create.call_args.args[2]
                self.assertIn('translate only that closing time', instruction)
                self.assertIn('never copy the base opening time into the exception', instruction)
            for exception in (explicit, explicit.replace('9時15分','8時')):
                detail = worker_receipt('- '+ko, '- 営業時間：'+base+' / '+exception)
                self.assertEqual((detail['rule'],detail['reason']), ('dated_schedule_clock','added'))
                self.assertIsNone(detail['expected'][2])
                self.assertEqual(detail['actual'][2], [9,15] if exception==explicit else [8,0])
                self.assertEqual(detail['expected'][3:], detail['actual'][3:])
            detail = save_receipt(lambda: compare([full], ['営業時間：'+closing+' / '+base]))
            self.assertEqual(detail['reason'],'mismatch')

    def test_owned_operating_headings_at_worker(self):
        ko_hours = '10:00~21:30 (금,토 ~24:30)'
        ja_hours = '10:00～21:30（金・土は24:30まで）'
        for ko_name, ja_name in [('스케이트장 운영', 'スケートリンク営業'),
                                 ('공연 A 운영 시간', '公演 Aの営業時間'),
                                 ('중부시장 운영', '中部市場営業時間'),
                                 ('도서관 이용 시간', '図書館の利用時間')]:
            with self.subTest(heading=ko_name):
                ko = '- 하나\n- 둘\n- 셋\n- ' + ko_name + ': ' + ko_hours
                ja = '- 一\n- 二\n- 三\n- ' + ja_name + '：' + ja_hours
                adapter = Mock(_summary_ready=True, _translation_attempted=False)
                adapter._create.return_value = {'title_ja': '日程', 'content_ja': ja}
                ChatGPTPlanAdapter.translate_ja(adapter, '일정', ko)
                adapter._create.assert_called_once()

        ko = '- 스케이트장 운영: ' + ko_hours
        ja = '- スケートリンク営業：' + ja_hours
        for target, reason in [(ja.replace('24:30', '24:45'), 'mismatch'),
                               (ja.replace('21:30', '21:45'), 'mismatch'),
                               (ja.replace('金・土', '金'), 'missing'),
                               (ja.replace('は24:30', 'は10:00～24:30'), 'added'),
                               (ja.replace('スケートリンク', '公演 A'), 'ambiguous'),
                               (ja.replace('営業', '教室受付'), 'ambiguous')]:
            with self.subTest(target=target):
                self.assertEqual(worker_receipt(ko, target)['reason'], reason)

    def test_owned_schedules_do_not_move(self):
        for ko, ja in [
            ('- 공연 A 운영: 09:00~12:00\n- 공연 B 운영: 15:00~18:00',
             '- 公演 A営業：15:00～18:00\n- 公演 B営業：09:00～12:00'),
            ('- 홀 A 운영: 09:00~12:00', '- ホール B営業：09:00～12:00'),
            ('| 스케이트장 운영 | 수영장 운영 |\n|---|---|\n| 09:00~12:00 | 15:00~18:00 |',
             '| プール営業 | スケートリンク営業 |\n|---|---|\n| 09:00～12:00 | 15:00～18:00 |'),
            ('- 서쪽 스케이트장 운영: 09:00~12:00', '- 東スケートリンク営業：09:00～12:00'),
            ('| 장소 | 시간 |\n|---|---|\n| 중부시장 운영 | 09:00~12:00 |',
             '| 会場 | 時間 |\n|---|---|\n| 鐘路3街駅営業 | 09:00～12:00 |'),
            ('- 공연 A 운영\n  - 기본 10:00~21:30\n  - 금,토 ~24:30',
             '- 公演 B営業\n  - 通常10:00～21:30\n  - 金・土は24:30まで'),
        ]:
            with self.subTest(ko=ko):
                self.assertEqual(worker_receipt(ko, ja)['rule'], 'dated_schedule_clock')

    def test_language_context(self):
        source='[신청 방법]\n검색어 ‘예약 확인’을 입력하세요.'
        menu='検索語「예약 확인」を入力してください。'
        validate_japanese_output('案内','[申請方法]\n'+menu,source)
        for body, reason in [('[主な内容]\n'+menu,'main'), ('[申込方法]\n'+menu.replace('예약','공연'),'application_unmatched_literal'),
                             ('[申請方法]\n'+menu+'案内は공연です。','application'),
                             ('[要約]\n案内は공연です','summary'), ('[期間・状況]\n案内は공연です','schedule'),
                             ('[対象]\n案内は공연です','audience'), ('[主な内容]\n[임의]','unknown'),
                             ('[主な内容]\n[X]\n案内は공연です','unknown')]:
            with self.subTest(body=body):
                detail=worker_receipt(source,body)
                self.assertEqual(detail['languageContext'],reason)
                if reason=='application':
                    self.assertEqual(detail['location']['column'],body.splitlines()[1].index('공연')+1)
        protected=worker_receipt(source,'[主な内容]\n案内は공연です contact@example.invalid')
        self.assertEqual((protected['languageContext'],protected['excerptOmission']),('main','protected_line'))
        self.assertNotIn('jaExcerpt',protected)

    def test_skate_order(self):
        compare([SKATE], ['金・土曜日は翌日0時30分まで / 通常10時～21時30分'])
        compare([SKATE], ['通常10時～21時30分 / 金・土は翌日0時30分まで'])

    def test_postfix_order_and_closing_only(self):
        for source, exception, base in (
                (SKATE, '翌日0時30分まで（金・土）', '通常10時～21時30分'),
                ('수·일 ~24:15 / 기본 07:45~19:20', '翌日0時15分まで (水曜日と日曜日)', '通常7時45分～19時20分')):
            for ja in (exception+' / '+base, base+' / '+exception):
                with self.subTest(ja=ja):
                    compare([source], [ja])
        invented = save_receipt(lambda: compare([SKATE], [SUFFIX.replace('10時～翌日','8時～翌日')]))
        self.assertIsNone(invented['expected'][2])
        self.assertEqual(invented['actual'][2], [8,0])

    def test_postfix_receipts(self):
        records = receipts()
        for name, days, start, end, actual in (
                ('missing_friday', 16, None, [0,30], None),
                ('named', 0, [10,0], [21,30], None),
                ('minute', 48, None, [0,30], ['time',48,[10,0],[0,45],1]),
                ('rollover', 48, None, [0,30], ['time',48,[10,0],[0,30],0])):
            with self.subTest(name=name):
                row = records[name]
                self.assertEqual(row['expected'], ['time', days, start, end, int(bool(days))])
                self.assertEqual(row['actual'], actual)
                self.assertEqual(row['reason'], 'missing' if actual is None else 'mismatch')
                self.assertTrue(row['koExcerpt'])
                self.assertEqual('jaExcerpt' in row, actual is not None)

    def test_postfix_ownership(self):
        for ja in ('10時～翌日0時30分 /（金・土）通常10時～21時30分',
                   '金・土は10時～翌日0時30分（木） / 通常10時～21時30分'):
            with self.subTest(ja=ja):
                receipt = save_receipt(lambda: compare([SKATE], [ja]))
                self.assertEqual(receipt['reason'], 'ambiguous')
        swapped = '10時～翌日0時30分 / 10時～21時30分（金・土）'
        self.assertEqual(save_receipt(lambda: compare([SKATE],[swapped]))['actual'][1], 0)
        # A calendar weekday stays with its date.
        compare(['3.14.(토) 기본 10:00~21:30'], ['3月14日（土） 通常10時～21時30分'])
        moved = save_receipt(lambda: compare(['3.14.(토) 기본 10:00~21:30'],
                                              ['3月14日 通常10時～21時30分（土）']))
        self.assertEqual(moved['reason'], 'ambiguous')
        for left, right in [('공연 A','公演 B'), ('장소 A','会場 B')]:
            cross = save_receipt(lambda: compare([left+': '+SKATE], [right+'：'+SUFFIX]))
            self.assertEqual((cross['scopeLabel'],cross['reason']), (left,'ambiguous'))
        cells = '| A | B |\n|---|---|\n'
        with self.assertRaises(ValidationError):
            validate_translation_fidelity('일정',cells+'| '+SKATE+' | 09:15~18:45 |',
                                           '日程',cells+'| 09:15~18:45 | '+SUFFIX+' |')
        validate_translation_fidelity('일정','운영 시간\n- 기본 10:00~21:30\n- 금,토 ~24:30',
                                       '日程','営業時間\n- 翌日0時30分まで（金・土）\n- 通常10時～21時30分')

    def test_missing_scope(self):
        detail = receipts()['missing']
        self.assertEqual(detail['reason'],'missing')
        self.assertEqual(detail['expected'],['time',0,[10,0],[21,30],0])
        self.assertIsNone(detail['actual'])
        self.assertNotIn('jaExcerpt',detail)
        missing = save_receipt(lambda: compare([SKATE],[REVERSED.replace('金・','')]))
        self.assertEqual(missing['expected'][1],16)
        self.assertIsNone(missing['actual'])

    def test_different_weekdays_and_minutes(self):
        for day, target_day in [('월·목','月・木'),('수·토','水・土'),('화·일','火・日')]:
            source=f'기본 09:15~20:20 / {day} ~24:45'
            target=f'{target_day}は翌日0時45分まで / 通常9時15分～20時20分'
            compare([source],[target])
            for bad in (target.replace(target_day,target_day[-1]), target.replace('45分','46分'),
                        target.replace('翌日',''), target.replace('45分','65分')):
                with self.subTest(bad=bad), self.assertRaises(ValidationError):
                    compare([source],[bad])

    def test_reordering_in_list_and_between_lists(self):
        ko='운영 시간\n- 기본 10:00~21:30\n- 금,토 ~24:30'
        ja='営業時間\n- 金・土曜日は翌日0時30分まで\n- 通常10時～21時30分'
        validate_translation_fidelity('공연',ko,'公演',ja)
        without_base = save_receipt(lambda: validate_translation_fidelity('공연',ko,'公演',ja.split('\n- 通常')[0]))
        self.assertEqual(without_base['expected'][1],0)
        self.assertIsNone(without_base['actual'])
        with self.assertRaises(ValidationError):
            validate_translation_fidelity('공연',ko+'\n공연 시간\n- 09:20~19:30',
                                           '公演',ja.replace('21時30分','19時30分')+'\n公演時間\n- 09:20~21:30')

    def test_nested_activity_stays_with_its_children(self):
        ko = '- 공연 A\n  - 기본 10:00~21:30\n  - 금,토 ~24:30'
        ja = '- 公演 A\n  - 金・土曜日は翌日0時30分まで\n  - 通常10時～21時30分'
        validate_translation_fidelity('일정', ko, '日程', ja)
        with self.assertRaises(ValidationError):
            validate_translation_fidelity('일정', ko, '日程', ja.replace('公演 A','公演 B'))

    def test_named_activity_and_excerpt_scope(self):
        full = SKATE.replace('~24:30','10:00~24:30')
        compare(['공연 A: '+full],['公演 A：'+REVERSED])
        missing = save_receipt(lambda: compare(['공연 A: '+SKATE],['公演 A：'+REVERSED.split(' / ')[0]]))
        self.assertEqual(missing['scopeLabel'], '공연 A')
        crossed=save_receipt(lambda: compare(['공연 A: '+SKATE], ['公演 B：'+REVERSED]))
        self.assertEqual(crossed['reason'],'ambiguous')
        compare(['운영 시간: '+full], ['営業時間：'+REVERSED.replace('金・土曜日','金曜日と土曜日')])

    def test_other_cells_and_activities(self):
        cell=lambda a,b: '| A | B |\n|---|---|\n| '+a+' | '+b+' |'
        with self.assertRaises(ValidationError):
            validate_translation_fidelity('공연',cell(SKATE,'09:15~19:00'),'公演',cell('09:15~19:00',REVERSED))
        with self.assertRaises(ValidationError):
            compare(['공연 A 10:00~12:00 / 공연 B 15:00~17:00'],
                    ['公演 A 15時～17時 / 公演 B 10時～12時'])

    def test_unstructured_venues_and_table_row_identity(self):
        a = '동쪽 공연 10:00~12:00, 서쪽 공연 15:00~17:00'
        b = '東の公演15時～17時、西の公演10時～12時'
        receipt=save_receipt(lambda: validate_translation_fidelity('일정',a,'日程',b))
        self.assertEqual(receipt['reason'],'ambiguous')
        table = '| A | B |\n|---|---|\n| 공연 A | '+SKATE+' |'
        other = '| A | B |\n|---|---|\n| 公演 B | '+REVERSED+' |'
        receipt=save_receipt(lambda: validate_translation_fidelity('일정',table,'日程',other))
        self.assertEqual((receipt['reason'],receipt['scopeLabel']),('ambiguous','공연 A'))

    def test_ambiguous_scope(self):
        detail=save_receipt(lambda:compare(['장소 A 10:00~21:30 / 장소 B 12:00~15:00'],
                                           ['会場 A 金・土10時～翌日0時30分 / 会場 B 12時～15時']))
        self.assertEqual(detail['reason'],'ambiguous')
        self.assertEqual([v[3] for v in detail['expected']], [[21,30],[15,0]])
        self.assertEqual([v[1] for v in detail['actual']], [48,None])
        self.assertEqual(detail['koCandidateQuotes'], ['10:00~21:30','12:00~15:00'])

    def test_bounded_candidates_in_ambiguous_text(self):
        from ingest.translation_validation import _schedule_candidates
        self.assertEqual(_schedule_candidates('연락처: 010-1234-5678 / 10:00~20:00'), ([], []))
        readings, quotes = _schedule_candidates('전시 매일 10:00~20:00')
        self.assertIsNone(readings[0][1])
        self.assertEqual(quotes, ['10:00~20:00'])

    def test_operation_evidence_at_worker_entry(self):
        d = receipts()['ambiguous']
        self.assertEqual(d['location'], {'item':4,'field':'body','period_role':'operation'})
        self.assertEqual(d['expected'], [['time',0,[10,0],[21,30],0], ['time',48,None,[0,30],1]])
        self.assertEqual(d['actual'], [['time',None,[10,0],[0,30],1], ['time',0,[10,0],[21,30],0]])
        self.assertEqual(d['jaCandidateQuotes'][0], '10時～翌日0時30分')

    def test_omission_and_masked_position(self):
        self.assertEqual(receipts()['outside']['excerptOmission'], 'outside_vocabulary')
        self.assertEqual(receipts()['hidden']['excerptOmission'], 'protected_line')
        line = '検索語「예약 확인」を入力してください。案内は공연です。'
        d = worker_receipt('검색어 ‘예약 확인’을 입력하세요.', '紹介\n'+line)
        self.assertEqual(d['location'], {'field':'content_ja','line':2,'column':line.index('공연')+1})
        self.assertIn('공연', d['jaExcerpt'])
        self.assertNotIn('예약', d['jaExcerpt'])

    def test_dance_location(self):
        detail=receipts()['language']
        self.assertEqual(detail['location'],{'field':'content_ja','line':37,'column':DANCE_LINE.index('사전예약')+1})
        self.assertIn('案内は사전예약です',detail['jaExcerpt'])
        self.assertNotIn('10:00',detail['jaExcerpt'])
        self.assertNotIn('koExcerpt',detail)
        self.assertNotIn('jaExcerpt',receipts()['hidden'])
        for token in [' 010-1234-5678',' bearer abc',' 이름 홍길동',' メール：非公開',' sk-exampletestkey',' 010.1234.5678']:
            self.assertNotIn('jaExcerpt',language_receipt('時間は공연です'+token))
        self.assertNotIn('jaExcerpt', language_receipt('氏名は김예시です'))

    def test_navigation_exemption(self):
        validate_japanese_output('案内','検索語「예약 확인」を入力してください。','검색어 ‘예약 확인’을 입력하세요.')
        with self.assertRaises(ValidationError):
            validate_japanese_output('案内','本文には「예약 확인」があります。','검색어 ‘예약 확인’을 입력하세요.')


if __name__=='__main__':
    if sys.argv[1:]==['--receipts']:
        print(json.dumps(receipts()))
    else:
        unittest.main()
