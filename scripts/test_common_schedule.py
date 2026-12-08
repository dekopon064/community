"""Offline checks through the shared translation validator used by the PC worker."""
import unittest
from ingest.ai_errors import ValidationError
from ingest.program_failure_diagnostic import program_failure_detail
from ingest.translation_validation import validate_translation_fidelity


def table(*cells):
    return '| 일정 | A |\n|---|---|\n' + '\n'.join('| ' + cell + ' | A |' for cell in cells)


def compare(ko, ja):
    validate_translation_fidelity('일정', table(*ko), '日程', table(*ja).replace('일정', '日程'))


class CommonSchedule(unittest.TestCase):
    def test_regression_dates(self):
        for month, day in ((9, 10), (12, 7), (3, 14), (2, 29)):
            with self.subTest(month=month, day=day):
                compare([f'{month}.{day}.'], [f'{month}月{day}日'])

    def test_real_date_changes(self):
        for ko, ja in [
            (['3.14.'], ['3月15日']), (['3.14.', '3.15.'], ['3月15日', '3月14日']),
            (['3.14.'], ['公演']), (['公演'], ['3月14日']), (['2.30.'], ['2月30日']),
            (['3.14.'], ['2028年3月14日']), (['3.14.(수)'], ['3月14日（木）']),
            (['버전 3.14.'], ['3月14日']), (['버전 3.14.'], ['バージョン3.15.'])
        ]:
            with self.subTest(ko=ko, ja=ja), self.assertRaises(ValidationError):
                compare(ko, ja)
        compare(['버전 3.14.'], ['バージョン3.14.'])
        for ja in ('3月14日', '3.15.'):
            with self.assertRaises(ValidationError):
                validate_translation_fidelity('코드', table('3.14.').replace('일정','버전'),
                                              'コード', table(ja).replace('일정','バージョン'))

    def test_weekly_intervals(self):
        for ko, ja in [
            ('금·토: 10:00~다음 날 00:30', '金・土: 10時～翌日0時30分'),
            ('수·목 18:15~다음 날 01:05', '18時15分～翌日1時5分（水・木）'),
            ('일요일 22:05~24:45', '日曜日22時5分～翌日0時45分'),
            ('토·금 10:00~00:30', '金・土10時～翌日0時30分'),
        ]:
            with self.subTest(ko=ko):
                compare([ko], [ja])

    def test_weekly_edits(self):
        ko = '수·목 18:15~다음 날 01:05'
        for ja in ('火・木18時15分～翌日1時5分', '水・木18時16分～翌日1時5分',
                   '水・木18時15分～翌日1時6分', '18時15分～翌日1時5分',
                   '水・木18時15分～翌日1時65分'):
            with self.subTest(ja=ja), self.assertRaises(ValidationError):
                compare([ko], [ja])
        with self.assertRaises(ValidationError):
            compare(['목 01:00~다음 날 02:00'], ['木1時～2時'])
        with self.assertRaises(ValidationError):
            compare(['수 18:15~01:05 / 목 19:20~00:45'],
                    ['水19時20分～翌日0時45分 / 木18時15分～翌日1時5分'])

    def test_generated_weekday_pairs_and_rollovers(self):
        for n, day in enumerate('월화수목금토일'):
            other = (n+2) % 7
            days = '月火水木金土日'
            for minute in (3, 17, 54):
                ko = f"{day}·{'월화수목금토일'[other]}: 21:12~다음 날 01:{minute:02d}"
                ja = f'21時12分～翌日1時{minute}分（{days[other]}・{days[n]}）'
                with self.subTest(ko=ko):
                    compare([ko], [ja])
                    for changed in (ja.replace(days[n], days[(n+1)%7]), ja.replace(f'{minute}分', '59分')):
                        with self.assertRaises(ValidationError):
                            compare([ko], [changed])

    def test_labelled_sentence_and_single_date_order(self):
        compare(['금요일 18:15'], ['金曜日18時15分'])
        with self.assertRaises(ValidationError):
            compare(['금요일 18:15'], ['木曜日18時15分'])
        compare(['3.14. 18:15 개장'], ['18時15分 開場（3月14日）'])
        with self.assertRaises(ValidationError):
            validate_translation_fidelity('공연', '공연일: 3.14.', '公演', '公演日: 3月15日')
        for date, ja in [('2028.2.29.', '2028年2月29日'), ('2026.12.31.', '2026年12月31日')]:
            compare([date], [ja])

    def test_sensitive_line_does_not_send_a_partial_quote(self):
        with self.assertRaises(ValidationError) as caught:
            compare(['수·목 18:15~01:05 token=secret'], ['水・木18時15分～翌日1時6分'])
        detail = program_failure_detail('translation', caught.exception)
        self.assertNotIn('koExcerpt', detail)
        self.assertIn('jaExcerpt', detail)

    def test_operator_diagnostic(self):
        for ko, ja in [('3.14.', '3月15日'), ('수·목 18:15~01:05', '水・木18時15分～翌日1時6分')]:
            with self.subTest(ko=ko), self.assertRaises(ValidationError) as caught:
                compare([ko], [ja])
            d = program_failure_detail('translation', caught.exception)
            self.assertEqual((d['location']['row'], d['location']['column']), (1, 1))
            for key in ('koExcerpt', 'jaExcerpt', 'expected', 'actual'):
                self.assertTrue(d.get(key), (key, d))
            self.assertNotEqual(d['expected'], d['actual'])

def sample_diagnostic():
    try:
        compare(['수·목 18:15~다음 날 01:05'], ['水・木18時15分～翌日1時6分'])
    except ValidationError as failure:
        return program_failure_detail('translation', failure)
    raise AssertionError('the edited closing time was accepted')


if __name__ == '__main__':
    import json
    import sys
    if sys.argv[1:] == ['--ui-diagnostic']:
        print(json.dumps(sample_diagnostic()))
    else:
        unittest.main()
