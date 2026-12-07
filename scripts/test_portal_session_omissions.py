"""Local regression for a disputed clock shared by other, confirmed performances."""
import unittest

from ingest.reclassification_ai import omit_generated_session_times, festival_translation_clocks, festival_schedule_for_generation


class SessionClockTests(unittest.TestCase):
    def setUp(self):
        self.notice = [dict(subject='2026-12-08 춤.씬', endpoint='시작 시각',
                            evidence=[dict(time='17:00'), dict(time='19:00')])]

    def test_known_end_and_unrelated_opening(self):
        text = '개막공연 19:00 이후 춤.씬 17:00~20:00'
        schedule = '2026-12-07 잇는 춤 개막공연 19:00'
        self.assertEqual(omit_generated_session_times(text, self.notice, schedule),
                         '개막공연 19:00 이후 춤.씬 종료 20:00')

    def test_other_date_and_korean_clock(self):
        text = '12.7. 춤.씬 19:00\n12.8. 춤.씬 오후 5시에 공연'
        self.assertEqual(omit_generated_session_times(text, self.notice), '12.7. 춤.씬 19:00\n12.8. 춤.씬 공연')

    def test_comma_and_soft_wrapped_clock_stay_with_performance(self):
        for separator in (', ', '\n', ',\n'):
            text='춤.씬'+separator+'17:00에 공연합니다.\n개막공연 19:00'
            result=omit_generated_session_times(text,self.notice,'2026-12-07 개막공연 19:00')
            self.assertNotIn('17:00',result)
            self.assertIn('개막공연 19:00',result)

    def test_translation_cannot_move_a_time_to_next_performance(self):
        ko='개막공연은 19:00에 열립니다. 춤.씬도 열립니다.\n개막공연 19:00'
        ja='開幕公演が開催されます。ダンスシーンは19:00に始まります。\n開幕公演 19時'
        result=festival_translation_clocks(ko,ja,self.notice)
        self.assertNotIn('ダンスシーンは19:00',result)
        self.assertIn('開幕公演 19時',result)

    def test_known_start_when_end_conflicts(self):
        notices = [dict(self.notice[0], endpoint='종료 시각')]
        self.assertEqual(omit_generated_session_times('춤.씬 16:00~17:00', notices), '춤.씬 16:00 시작')

    def test_translated_name_in_same_sentence_as_opening(self):
        ko='[주요 내용]\n개막공연은 19:00에 열리고 춤.씬도 열립니다.\n[일정 안내]\n- 활동별 일정: 2026-12-07 개막공연 19:00\n- 2026-12-08 춤.씬'
        schedule='[日程案内]\n- 個別の回: 2026-12-07 開幕公演 19:00\n- 2026-12-08 ダンスシーン'
        bad='[主な内容]\n開幕公演があり、ダンスシーンは19時に開催されます。\n'+schedule
        good='[主な内容]\n開幕公演は19時に始まり、ダンスシーンもあります。\n'+schedule
        self.assertNotIn('ダンスシーンは19時',festival_translation_clocks(ko,bad,self.notice))
        self.assertEqual(festival_translation_clocks(ko,good,self.notice),good)
        spaced=good.replace('- 2026-12-08','\n- 2026-12-08')
        self.assertEqual(festival_translation_clocks(ko,spaced,self.notice),spaced)

    def test_translated_name_and_shared_clock(self):
        ko = '개막공연 19:00\n춤.씬 종료 20:00'
        ja = '開幕公演 19時\nダンスシーン 19時〜20時'
        self.assertEqual(festival_translation_clocks(ko, ja, self.notice), '開幕公演 19時\nダンスシーン 終了 20時')

    def test_protected_schedule_does_not_reinsert_time_from_a_named_basic_row(self):
        notice=dict(self.notice[0],evidence=[dict(source='기본 정보',time='17:00'),dict(source='포스터 대체문구 1',time='19:00')])
        source=dict(overall='11:00~20:30, 춤.씬 17:00',sessions='')
        rendered=festival_schedule_for_generation(dict(portalSchedule=source,portalSessionNotices=[notice]))
        self.assertEqual(rendered['overall'],'11:00~20:30, 춤.씬')
        self.assertTrue(source['overall'].endswith('17:00'))
