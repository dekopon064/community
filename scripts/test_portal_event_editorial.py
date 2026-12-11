"""Synthetic archived festival shapes. No network, live jobs or stored drafts."""
import json
import sys
import unittest
from unittest.mock import Mock, patch

from ingest.reclassification_ai import merge_visitor_information
from ingest.review_assistance import quality_rows, complete_quality
from ingest.program_ai import ProgramAIAdapter
from test_reclassification_ai import context, ID, REV
from test_editorial_alignment import result_row

CONTACT = '문의: 02-0000-0000'
GUIDE = '구체적인 관람 방법은 공식 행사 안내에서 확인해 주세요.'
BASIC = '[한 줄 요약]\n광화문을 빛과 영상으로 물들이는 겨울 미디어아트 축제입니다.'
MAIN = '빛과 영상으로 시간의 흐름을 표현합니다.'
EXAMPLES = [
    ('광화문','광화문광장 북측','무료','누구나','18:00~23:00',
     '전체 행사 운영 시간: 18:00~23:00',MAIN,GUIDE),
    ('삼청각','삼청각 일화당 공연장','무료','누구나','17:00~18:35',
     '행사는 17:00~18:35에 진행하며, 16:00부터 입장할 수 있습니다.',
     '미성년자는 보호자 또는 성인 인솔자와 함께 참여해 주세요.',
     '[온라인 신청](https://synthetic.invalid/form) 선착순 200명, 12월 22일 마감'),
    ('한강','한강 수상과 여의도·반포·뚝섬·망원한강공원 일대','무료','누구나','프로그램별 상이',
     '운영 시간은 프로그램마다 다릅니다.','요트 체험은 별도 유료입니다.',
     '구체적인 참여 방법은 공식 안내에서 확인해 주세요.'),
    ('마포','마포아트센터 아트홀맥·플레이맥','프로그램별 상이','8세 이상','','| 날짜 | 시작 | 공연 |\n|---|---|---|\n| 12.23. | 11:00 | 음악회 |',
     '피아노 공연을 관람합니다.','공연별 예매 방법은 공식 안내에서 확인해 주세요.\n할인 중복 적용 및 관람 당일 취소·환불 불가'),
    ('스케이트','서울광장','이용료 1,000원 (스케이트화·안전장비 대여 포함)','누구나','10:00~21:30 (금,토 ~24:30)',
     '- 일~목요일: 10:00~21:30 (8회차)\n- 금·토요일: 10:00~24:30 (10회차)\n- 성탄전야·송년제야: 10:00~01:00',
     '스케이트는 1회 1시간, 스케이트화·헬멧 대여 포함, 20인 이상 단체 30% 할인입니다.',
     '구체적인 이용 신청 방법은 공식 안내에서 확인해 주세요.'),
]


def packet(index=0):
    name, venue, fee, audience, overall, hours, info, method = EXAMPLES[index]
    c = context('event','seoul_culture_portal')
    c['facts'].update(scope='unknown', evidence='', delivery='offline', eventStart='2026-12-11', eventEnd='2027-01-10')
    c['filters']['schedule']['value']['occurrences']=[dict(start=dict(value='2026-12-11',precision='day'),end=dict(value='2027-01-10',precision='day'))]
    c['nativeConfirmedFacts']['programFacts']={}
    fields=dict(venue=venue,fee=fee,audience=audience)
    c.update(title='[합성] '+name,portalSchedule=dict(overall=overall,sessions=''),
             editorialEvidence=dict(officialFields=[dict(field=k,value=v,origin='structured') for k,v in fields.items()]),
             failurePolicy=dict(policy='no_retry',attempt='b'*64))
    c['body']='\n'.join([*fields.values(),hours,info,CONTACT,method.split('\n')[-1] if index in (1,3) else ''])
    draft=(BASIC if not index else '[한 줄 요약]\n'+name+' 행사입니다.')+'\n\n[일정 안내]\n'+hours+'\n\n[주요 내용]\n'+info+'\n\n[신청 방법]\n'+method+'\\\n'+CONTACT
    return c,draft


def findings(c, ko, rows, ja=''):
    m=Mock()
    m.return_value.review_advice.return_value={'rows':rows}
    return quality_rows(m,c['body'],dict(sourceName=c['source'],classification=c['facts'],sourceEvidence=c['editorialEvidence']),
                        dict(contentKo=ko,contentJa=ja),{})


def audience_row():
    return dict(result_row('contentKo','[주요 내용]','누구나 관람할 수 있습니다.','누구나',key='audience'),
                section='주요 내용',reason='공식 관람 대상은 누구나이지만 본문에 대상이 명시되지 않았습니다.')


def snapshot():
    result=[]
    for i, (name,venue,fee,*_) in enumerate(EXAMPLES):
        c, draft=packet(i)
        body=merge_visitor_information(draft,c)
        result.append(dict(name=name,body=body,venue=venue in body,fee=fee in body,
                           findings=len(findings(c,body,[audience_row()])) if i in (0,2,4) else None))
    return result



def translate(body):
    # Deterministic fake translator echoes what the worker actually sent, including clutter.
    for ko, ja in [
        ('[한 줄 요약]','[要約]'), ('[주요 내용]','[主な内容]'), ('[대상]','[対象]'),
        ('[일정 안내]','[日程案内]'), ('[신청 방법]','[申請方法]'),
        (BASIC.split('\n')[1],'光化門を光と映像で彩る冬のメディアアートフェスティバルです。'),
        (MAIN,'光と映像で時間の流れを表現します。'), ('참여 대상: 누구나','対象：どなたでも'),
        ('전체 행사 운영 시간: ','イベント全体の運営時間：'), ('전체 행사 시간: ','イベント全体の時間：'),
        ('개최 기간:', '開催期間：'), ('진행 방식:', '実施方式：'),('오프라인','現地開催'),
        ('관람 장소:', '開催場所：'),('광화문광장 북측','光化門広場の北側'),
        ('이용 요금:', '利用料金：'),('행사 기본요금:', '基本料金：'),('무료','無料'),
        (GUIDE,'具体的な観覧方法は、公式イベント案内でご確認ください。'),('문의:','お問い合わせ：')]:
        body=body.replace(ko,ja)
    return body.replace('~','～')


def generated(*, contact_only=False):
    from types import SimpleNamespace
    from ingest.ai_chatgpt_plan import ChatGPTPlanAdapter
    from ingest.pc_worker_existing import ExistingWorkers
    from test_pc_worker_all import Queue, item
    c,draft=packet()
    if contact_only:
        draft=draft.split('[신청 방법]')[0].rstrip()+'\n\n'+CONTACT
    row=item(92,c['source'],classificationVersion=1)
    queue=Queue([row])
    c.update(jobId=row['jobId'],sourceItemId=row['sourceItemId'])
    calls=[]
    saved=[]

    class Fake(ChatGPTPlanAdapter):
        def __init__(self):
            self._blocked=False
            self._session=SimpleNamespace(model='synthetic-pro')
            self._reset_job()

        def close(self):
            pass

        def _create(self, stage, user, instructions):
            calls.append((stage,user,instructions))
            if stage=='summary':
                return dict(content_ko=draft, facts=dict.fromkeys(('audience','geo_age_income','amount_period_deadline','how_to_apply'),''))
            if stage=='translation':
                ko=user.split('content_ko:\n')[1]
                return dict(title_ja='光化門',content_ja=translate(ko)+'\n- 実施方式：対面\n[申請方法]\n詳しい参加方法は公式案内でご確認ください。')
            assert stage=='candidate_quality'
            return dict(rows=[audience_row()])

    def invoke(name,args):
        if name=='admin_review_ai_queue':
            return queue.rpc(name,args)
        if name=='claim_queued_classification_no_retry':
            c['workerId']=args['p_worker_id']
            return c
        assert name=='finish_reclassified_content_ai', name
        saved.append(args['p_output'])
        return dict(outcome='inserted',candidateId=ID)

    worker=ExistingWorkers('fixture',ai_context=lambda:(ProgramAIAdapter(invoke),Fake(),lambda:None))
    result=worker(dict(source='all',kind='ai',limit=1))
    assert result['counts']['completed']==1, (result,[r[0] for r in calls])
    assert len(saved)==1 and [r[0] for r in calls]==['summary','translation']
    content={k:v for k,v in saved[0].items() if k!='aiModel'}
    assert calls[1][1].split('content_ko:\n')[1]==content['contentKo']
    db=Mock()
    db.invoke.return_value=True
    assert complete_quality(db,Fake,ID,ID,dict(version=REV,recheck=True),c,content,{},check_translation=True) is None
    assert db.invoke.call_args.args[0]=='assistance_finish'
    assert [r[0] for r in calls]==['summary','translation','candidate_quality']
    return content, calls, db.invoke.call_args.args[1]['p_result']


class PortalEventTests(unittest.TestCase):
    def setUp(self):
        guard=patch('socket.socket.connect',side_effect=AssertionError('network forbidden'))
        guard.start()
        self.addCleanup(guard.stop)

    def test_five_archived_shapes(self):
        for i,record in enumerate(snapshot()):
            c,draft=packet(i)
            body=record['body']
            self.assertTrue(record['fee'] and record['venue'])
            self.assertNotIn('오프라인', body)
            self.assertNotIn('누구나', body)
            self.assertNotIn('확인해 주세요',body)
            self.assertEqual(body.count(CONTACT),1)
            self.assertEqual('[신청 방법]' in body,i in (1,3))
            self.assertEqual(body,merge_visitor_information(body,c))
            self.assertEqual(c['facts']['delivery'],'offline')
            self.assertNotIn('전체 행사 시간:',body)
            self.assertIn(EXAMPLES[i][5],body)
            self.assertIn(EXAMPLES[i][6],body)
            if i in (1,3):
                self.assertIn(EXAMPLES[i][7].splitlines()[-1],body)
            if i==3:
                self.assertIn('8세 이상',body)
            if i in (0,2,4):
                self.assertEqual(record['findings'],0)

    def test_worker_input_and_manual_only(self):
        content,calls,rows=generated()
        from ingest.ai_claude import SEOUL_SCHEDULE_DISPLAY_RULES
        for i in (0,2):
            self.assertIn('무료·누구나·예약 불필요',calls[i][2])
            self.assertNotIn(SEOUL_SCHEDULE_DISPLAY_RULES,calls[i][2])
        self.assertNotIn('시스템이 보충하므로 반복',calls[2][2])
        self.assertIn('contact-only',calls[1][2])
        self.assertNotIn('신청 방법',calls[1][1])
        self.assertNotRegex(content['contentJa'],r'申請方法|実施方式|現地開催|どなたでも')
        self.assertIn('光化門広場の北側',content['contentJa'])
        self.assertIn('無料',content['contentJa'])
        self.assertEqual(content['contentJa'].count('18:00'),1)
        self.assertIn('お問い合わせ',content['contentJa'])
        self.assertEqual(rows,[])

    def test_worker_accepts_no_application_section_in_source_draft(self):
        content,_,rows=generated(contact_only=True)
        self.assertNotIn('[신청 방법]',content['contentKo'])
        self.assertNotIn('[申請方法]',content['contentJa'])
        self.assertEqual(rows,[])

    def test_channels_and_booking_scopes(self):
        c,draft=packet()
        for mode,word in [('online','온라인'),('hybrid','온·오프라인 병행')]:
            c['facts']['delivery']=mode
            text='온라인 중계는 별도 예약, 야외 관람은 예약 없이 가능'
            body=merge_visitor_information(draft.replace(GUIDE,text),c)
            self.assertIn(word,body)
            self.assertIn(text,body)
            self.assertIn('[신청 방법]',body)
            if mode=='online':
                self.assertNotIn('광화문광장 북측',body)
        c['facts']['delivery']='offline'
        for text in ('일반 관람은 자유, 가족 공예 체험만 사전 예약 필수','공식 홈페이지에서 날짜를 선택한 뒤 예매해 주세요.',
                     '사전 접수와 현장 접수 병행','예약 없이 현장 관람 가능','청소년은 보호자 동반 필수',
                     '뮤지컬 문의: 02-333-4444\n연극 문의: 02-333-4444','방문 신청: https://synthetic.invalid/apply'):
            self.assertIn(text,merge_visitor_information(draft.replace(GUIDE,text),c))

    def test_other_schedules_preserve_nonidentical_roles(self):
        c,draft=packet()
        old=EXAMPLES[0][5]
        for role in ('공연 A','B홀 운영 시간','입장 시간','예약 마감','12월 20일 연장 운영','| 공연 |'):
            body=merge_visitor_information(draft.replace(old,role+': 18:00~23:00'),c)
            self.assertEqual(body.count('18:00~23:00'),2,body)
        c['portalSchedule']['overall']='09:15~20:30 (화,목 ~23:45)'
        new='- 금~월요일: 09:15~20:30\n- 수요일: 09:15~20:30\n- 화·목요일: 09:15~23:45'
        c['editorialEvidence']['officialFields'][0]['value']='서쪽 수변마당'
        c['editorialEvidence']['officialFields'][1]['value']='1인 3,500원'
        for v in (new,new.replace('23:45','23:40'),new.replace('화·목','목'),new.replace('수요일','체험 수요일')):
            body=merge_visitor_information(draft.replace(old,v),c)
            self.assertEqual('전체 행사 시간:' in body,v!=new,body)
            self.assertIn(v,body)
            self.assertIn('서쪽 수변마당',body)
            self.assertIn('3,500원',body)

    def test_wrong_suggestions(self):
        c,d=packet()
        ko=merge_visitor_information(d,c)
        for text in ('성인만 관람 가능','관람 연령: 18세 이상'):
            self.assertTrue(findings(c,ko+'\n'+text,[audience_row()]))
        c['body']+='\n사전 예약 필수\n공예 체험 별도 무료'
        for before in ('예약 없이 관람 가능합니다.',MAIN):
            issue=result_row('contentKo',before,'사전 예약 필수','사전 예약 필수',kind='style',comparison='wording',operation='replace')
            self.assertEqual(findings(c,ko.replace(MAIN,before),[issue])[0]['kind'],'fact')
        for text in ('예약 없이 입장 가능합니다.', '사전 예약이 필요합니다.'):
            issue=result_row('contentKo',MAIN,text,'무료')
            self.assertEqual(findings(c,ko,[issue]),[])
        c['body']+='\n공예 체험 8,000원'
        for quote,after in [('무료','전체 프로그램 무료'),('공예 체험 별도 무료','모든 프로그램 무료'),
                            ('공예 체험 8,000원','모든 행사 참가비 8,000원')]:
            issue=result_row('contentKo',MAIN,after,quote)
            self.assertFalse(any(r['after'] for r in findings(c,ko,[issue])))
        for important in ('보호자 동반 필수','어린이 체험은 9세 이상','도자기반만 예약 필수','선착순 17명'):
            c['body']+='\n'+important
            issue=result_row('contentKo',MAIN,important,important)
            self.assertEqual(findings(c,ko,[issue])[0]['kind'],'fact')
        before='미성년자는 보호자 동반 필수'
        issue=result_row('contentKo',before,'장소: 광화문광장 북측','광화문광장 북측',operation='replace')
        self.assertFalse(findings(c,ko+'\n'+before,[issue])[0]['after'])

    def test_price_and_schedule_are_separate_facts(self):
        c,draft=packet()
        for text,count in [('- 관람료: 무료',1),('- 장비 대여료: 무료',2)]:
            body=merge_visitor_information(draft.replace(MAIN,MAIN+'\n'+text),c)
            self.assertEqual(body.count('무료'),count,body)
        c['portalSchedule']['overall']='프로그램별 상이'
        c['editorialEvidence']['officialFields'][1]['value']='프로그램별 상이'
        body=merge_visitor_information(draft.replace(EXAMPLES[0][5],'운영 시간은 프로그램마다 다릅니다.'),c)
        self.assertIn('이용 요금:** 프로그램별 상이',body)
        self.assertIn('운영 시간은 프로그램마다 다릅니다.',body)
        self.assertEqual(body,merge_visitor_information(body,c))

    def test_heading_change_is_not_an_excuse_to_move_clocks(self):
        from ingest.review_assistance import translation_findings
        c,draft=packet()
        ko=merge_visitor_information(draft,c)
        content=dict(titleKo='전시',titleJa='展示',contentKo=ko,contentJa=translate(ko))
        self.assertEqual(translation_findings(content,c),[])
        for token,new,reason in [('23:00','23:15','mismatch'),('イベント全体の運営時間','西館の営業時間','ambiguous')]:
            rows=translation_findings(dict(content,contentJa=translate(ko).replace(token,new)),c)
            self.assertEqual(rows[0]['detail']['reason'],reason)

    def test_contact_and_generic_fields(self):
        c,draft=packet()
        body=merge_visitor_information(draft.replace(MAIN,MAIN+'\n'+CONTACT).replace(GUIDE,'자세한 내용은 공식 홈페이지에서 확인해 주세요.'),c)
        self.assertEqual(body.count(CONTACT),1)
        self.assertNotIn('[신청 방법]',body)
        c['editorialEvidence']['officialFields'][2]['value']='누구나, 단 어린이는 보호자 동반 필수'
        body=merge_visitor_information(draft.replace(MAIN,MAIN+'\n- **진행 방식:** 오프라인'),c)
        self.assertNotIn('오프라인',body)
        self.assertIn('어린이는 보호자 동반 필수',body)
        self.assertIn('관람 장소',body)
        self.assertIn('무료',body)

if __name__=='__main__':
    if '--snapshot' in sys.argv:
        print(json.dumps(snapshot(),ensure_ascii=False,indent=2))
    elif '--fixture' in sys.argv:
        content,_,_=generated()
        print(json.dumps(dict(syntheticOnly=True,output=content,source=packet()[0]['body'],calls=2),ensure_ascii=False))
    elif '--preview' in sys.argv:
        content,_,result=generated()
        old="[한 줄 요약]\n광화문을 빛과 영상으로 물들이는 겨울 미디어아트 축제입니다.\n\n[대상]\n참여 대상: 누구나\n\n[일정 안내]\n전체 행사 운영 시간: 18:00~23:00\n\n- 전체 행사 시간: 18:00~23:00\n- **개최 기간:** 2026-12-11 ~ 2027-01-10\n\n[주요 내용]\n빛과 영상으로 시간의 흐름을 표현합니다.\n\n- **진행 방식:** 오프라인\n관람 장소: 광화문광장 북측\n이용 요금: 무료\n\n[신청 방법]\n구체적인 관람 방법은 공식 행사 안내에서 확인해 주세요.\\\n문의: 02-0000-0000"
        previous=dict(content,contentKo=old,contentJa=translate(old))
        incomplete=dict(content)
        rows=[]
        for field,token,anchor,place,section in [
                ('contentKo','광화문광장 북측',MAIN,'- **관람 장소:** 광화문광장 북측','주요 내용'),
                ('contentJa','光化門広場の北側',translate(MAIN),'- **開催場所：** 光化門広場の北側','主な内容')]:
            incomplete[field]='\n'.join(line for line in content[field].splitlines() if token not in line)
            rows.append(dict(result_row(field,anchor,place,'광화문광장 북측',key='venue'),
                             section=section,reason='관람 장소가 빠졌습니다.'))
        fixes=findings(packet()[0],incomplete['contentKo'],rows,incomplete['contentJa'])
        assert len(fixes)==2 and all(r['after'] for r in fixes), fixes
        if '--price' in sys.argv:
            incomplete=dict(content)
            rows=[]
            for field,anchor,price,section in [
                    ('contentKo',MAIN,'- **행사 기본요금:** 무료','주요 내용'),
                    ('contentJa',translate(MAIN),'- **基本料金：** 無料','主な内容')]:
                assert price in content[field]
                incomplete[field]=content[field].replace(price+'\n','')
                rows.append(dict(result_row(field,anchor,price,'무료',key='fee'),
                                 section=section,reason='행사 요금이 빠졌습니다.'))
            fixes=findings(packet()[0],incomplete['contentKo'],rows,incomplete['contentJa'])
            assert len(fixes)==2 and all(r['after'] for r in fixes), fixes
        print(json.dumps(dict(content=content,result=result,source=packet()[0]['body'],before=previous,
                              incomplete=incomplete,fixes=fixes),ensure_ascii=False))
    else:
        unittest.main()
