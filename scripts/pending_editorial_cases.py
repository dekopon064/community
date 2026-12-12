"""Pending editorial requirements. Exit nonzero until the behavior is corrected."""
import unittest

from test_portal_event_editorial import MAIN, audience_row, findings, merge_visitor_information, packet


class PendingEditorialCases(unittest.TestCase):
    def test_weekend_only_is_not_a_visitor_restriction(self):
        c, draft = packet()
        body = merge_visitor_information(draft, c)
        self.assertFalse(findings(c, body, [audience_row()], '週末のみ点灯します。'))

    def test_students_only_conflict_needs_review(self):
        c, draft = packet()
        body = merge_visitor_information(draft, c)
        conflicting = body.replace(MAIN, MAIN + ' 학생만 관람할 수 있습니다.')
        self.assertNotEqual(body, conflicting)
        self.assertTrue(findings(c, conflicting, [audience_row()]),
                        'General access conflicts with a student-only restriction')

    def check_intro(self, intro):
        c, draft = packet()
        draft = draft.replace('[일정 안내]\n', '[일정 안내]\n' + intro + '\n')
        body = merge_visitor_information(draft, c)
        self.assertIn(intro, body)
        self.assertEqual(body.count('18:00~23:00'), 1)

    def test_closed_day(self):
        self.check_intro('휴무일: 월요일')

    def test_admission(self):
        self.check_intro('입장 가능 시간: 17:45')

    def test_pre_show(self):
        self.check_intro('- 사전 공연: 17:30~18:00')


if __name__ == '__main__':
    unittest.main()
