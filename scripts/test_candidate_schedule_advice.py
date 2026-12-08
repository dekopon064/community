"""Schedule corrections against the private, versioned candidate used by the admin fixture."""
import json
import sys
import unittest

from ingest.candidate_schedule_advice import combine_findings
from ingest.review_assistance import translation_findings

SOURCE = '스케이트장 운영: 10:00~21:30 (금,토 ~24:30)'
TARGET = 'スケートリンク営業：10:00～21:30（金・土は24:45まで）'


def inspect(content, source):
    return translation_findings(content, {'body': source})


def inspect_pair(korean=SOURCE, japanese=TARGET, source=SOURCE):
    content = dict(titleKo='안내', titleJa='案内', contentKo='[주요 내용]\n- '+korean, contentJa='[主な内容]\n- '+japanese)
    return inspect(content, source)


class AdviceTests(unittest.TestCase):
    def test_one_patch(self):
        rows = inspect_pair()
        patches = [row['patch'] for row in rows if 'patch' in row]
        self.assertEqual(len(patches), 1)
        p = patches[0]
        self.assertEqual((p['quote'],p['before'],p['after']), (SOURCE,TARGET,TARGET.replace('45','30')))
        self.assertEqual(p['reason'], '금·토 종료 시각이 15분 다릅니다.')
        repeat = dict(field='contentJa',before='24:45',after='24:30')
        self.assertEqual(combine_findings(rows,[repeat]), rows)

    def test_uncertain_owner(self):
        rows = inspect_pair(japanese=TARGET.replace('スケートリンク','プール'))
        self.assertTrue(any(r.get('anchor',{}).get('line')==2 and r['detail']['reason']=='ambiguous' for r in rows))
        self.assertFalse(any('patch' in r for r in rows))
        self.assertTrue(any(r.get('quote') == SOURCE for r in rows))
        conflict = dict(field='contentJa',before=TARGET.replace('スケートリンク','プール'),after='プール営業：24:30まで')
        self.assertEqual(combine_findings(rows,[conflict],{'contentJa':'[主な内容]\n- '+conflict['before']}), rows)

    def test_missing_or_conflicting_source(self):
        for source in ('', SOURCE+'\n스케이트장 운영: 금 ~24:55', SOURCE+' 연락처 010-1234-5678'):
            with self.subTest(source=source):
                self.assertFalse(any('patch' in r for r in inspect_pair(source=source)))

    def test_table_column(self):
        ko='| 항목 | 시간 |\n| --- | --- |\n| 안내 | '+SOURCE+' |'
        ja='| 項目 | 時間 |\n| --- | --- |\n| 案内 | '+TARGET+' |'
        rows=inspect({'titleKo':'안내','titleJa':'案内','contentKo':ko,'contentJa':ja},SOURCE)
        patches=[r for r in rows if r.get('patch')]
        self.assertEqual([r['anchor'] for r in patches],[{'line':3,'column':2}])

    def test_another_venue_in_source(self):
        rows = inspect_pair(source=SOURCE+'\n수영장 운영: 10:00~21:30 (금,토 ~24:45)')
        self.assertEqual([r['patch']['quote'] for r in rows if 'patch' in r], [SOURCE])

    def test_repeated_sentence(self):
        rows=inspect_pair(japanese=TARGET+'\n- '+TARGET)
        self.assertFalse(any('patch' in r for r in rows))


if __name__=='__main__':
    if '--findings' in sys.argv:
        data=json.load(sys.stdin)
        print(json.dumps(inspect(data['content'],data['source']),ensure_ascii=True))
    else:
        unittest.main()
