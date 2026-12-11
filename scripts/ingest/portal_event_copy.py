"""Public copy policy for Culture Portal events. Never modify the claim or filters."""
import re

from ingest.body_sections import KO_SECTION_HEADERS, JA_SECTION_HEADERS
from ingest.translation_validation import _schedule_clauses, _weekday_mask, _WEEKLY_DAYS

EVENT_RULES = (
    ' 서울문화포털 행사에서는 일반 오프라인 행, 단순 누구나·전체 대상, 신청 근거 없는 공식 안내 확인 문구는 생략해도 된다. '
    '이 생략을 사실 누락으로 지적하거나 복원하지 않는다. 무료·누구나·예약 불필요는 서로 다른 사실이다. '
    '관람 장소·행사 기본요금과 개별 요금, 연령·동반·마감·예약·취소 제한, 온라인과 현장의 다른 조건은 구분해 보존한다. '
    '문의처는 신청 경로가 아니다. 실제 절차가 없는 경우 문의만 주요 내용에 두고 신청 방법 구역은 생략한다.'
)
DRAFT_RULES = (
    ' 일반 현장 진행 방식과 포괄적인 대상 행은 쓰지 않는다. 전체 시간은 시스템이 보충하므로 반복하지 않는다. '
    '세부 운영 시간, 입장 시각, 휴무와 예외는 남긴다. 신청·예매·접수·취소 등 구체적인 안내가 있을 때만 신청 방법을 쓴다.'
)


def is_event(context):
    return context.get('source') == 'seoul_culture_portal' and context['facts'].get('category') == 'event'


_GENERIC = re.compile(r'누구나|전체|제한\s*없음')
_OPEN = re.compile(
    r'(?:(?:참가|참여|관람|이용)?\s*대상\s*[:：]\s*)?(?:누구나|전체|제한\s*없음)'
    r'|누구나\s*(?:관람|참여|참가|이용)(?:할 수 있습니다| 가능합니다| 가능)\.?'
    r'|(?:対象(?:者)?[:：]\s*)?(?:どなたでも|全員|制限なし)'
    r'|どなたでも(?:ご覧いただけます|ご?(?:参加|観覧|利用)(?:いただけます|できます|可能です))。?')
_OFFLINE = re.compile(r'(?:진행\s*방식|실시\s*방식)\s*[:：]\s*오프라인|(?:実施|開催)(?:方式|形式)\s*[:：]\s*(?:現地開催|対面|オフライン)')
_POINTER = re.compile(
    r'(?:(?:구체적인|자세한|상세한|공연별|프로그램별)\s*)?(?:(?:이용\s*)?(?:관람|참여|신청|예매|예약|이용)\s*방법|내용|사항)[은는을를]\s*'
    r'공식\s*(?:행사\s*)?(?:안내|홈페이지|사이트)에서\s*확인해\s*주세요[.!]?'
    r'|(?:具体的な|詳しい|公演ごとの)?(?:観覧|参加|利用|利用申込|チケット予約|予約|申込)方法[はを]、?'
    r'公式(?:イベント)?(?:案内|サイト)(?:で|を)ご確認ください。?')
_CONTACT = re.compile(r'(?:문의(?:처|전화)?|お問い合わせ|問合せ)\s*[:：]\s*\S.*')
_REQUIREMENT = re.compile(r'(?:사전\s*)?(?:신청|접수|예매|예약)(?:이|은|을)?\s*(?:해야|필수|의무|필요합니다)|(?:사전|온라인)\s*(?:신청|예약|예매)\s*(?:해\s*주세요|바랍니다)')
_WALKIN = re.compile(r'(?:신청|예매|예약)\s*(?:없[이음]|불필요|필요\s*없)|(?:予約|申込)[はが]?(?:不要|なし|なくても)')
_RESTRICTION = re.compile(r'참여 제한|관람 불가|참여 불가|이용 불가|만 가능|대상자만|参加不可|入場不可|のみ|\d+\s*(?:세(?!기)|歳|학년|年生)|(?:성인|회원|시민|거주자|成人|会員|市民)만|限定|(?:입장|행사|관람|이용)\s*전용|동반|同伴|居住|거주|미성년|未成年|국적|이상만|이하만')


def general_audience(value):
    return bool(_GENERIC.fullmatch(value))


def _plain(line):
    return re.sub(r'^[-*+] +', '', line.strip()).removesuffix('\\').strip().replace('**', '')


def fee_present(existing, value, line):
    # A programme-dependent schedule or free equipment does not state admission.
    from ingest.myseoul_content import _public_fact_row
    labels = {'관람료', '이용료', '요금', '입장료', '행사 기본요금', '이용 요금', '기본요금'}
    generated = _public_fact_row(line)
    if not generated or generated[0] not in labels:
        return None
    return any(row and row[0] in labels and row[1] == value
               for row in map(_public_fact_row, existing.splitlines()))


def _covered_week(lines, overall):
    """Require a single uninterrupted, full week with identical day-specific endpoints."""
    parts = _schedule_clauses(overall)
    if not parts or 0 not in parts or len(parts) < 2:
        return False
    by_day = {}
    for line in lines:
        if not line.strip():
            continue
        match = re.fullmatch(rf'({_WEEKLY_DAYS})\s*[:：]\s*(\d{{1,2}}:\d\d\s*[~～]\s*\d{{1,2}}:\d\d)(?:\s*\(\d+회차\))?', line)
        if not match:
            return False
        mask = _weekday_mask(match[1])
        span = _schedule_clauses(match[2])
        if not span or not mask or mask & sum(by_day):
            return False
        by_day[mask] = span[0][0][2:]
        if sum(by_day) == 127:
            break
    if sum(by_day) != 127:
        return False
    for bit in (1 << i for i in range(7)):
        actual = next(span for days, span in by_day.items() if days & bit)
        expected = next((v for days, v in parts.items() if days & bit), parts[0])[0][2:]
        if actual[1:] != expected[1:] or (expected[0] is not None and expected[0] != actual[0]):
            return False
    return True


def covers_overall(schedule, overall):
    # Only standalone top-level descriptions of the whole event can replace its row.
    lines = [_plain(line) for line in schedule if line.strip()]
    if not lines or not overall or next(line for line in schedule if line.strip())[:1].isspace():
        return False
    head = lines[0]
    if overall == '프로그램별 상이':
        return bool(re.fullmatch(r'(?:전체 행사 )?운영 시간(?:은|:)\s*프로그램(?:마다 다릅니다\.?|별(?:로 다릅니다\.?| 상이))',head))
    if re.fullmatch(r'\d{1,2}:\d\d\s*[~～]\s*\d{1,2}:\d\d', overall):
        span = re.escape(overall.replace(' ','').replace('～','~'))
        text = head.replace(' ','').replace('～','~')
        return bool(re.fullmatch(rf'(?:(?:전체)?행사(?:운영)?시간|운영시간)[:：]{span}'
                                 rf'|(?:전체)?행사(?:는|가){span}에(?:진행|열)(?:됩니다\.?|립니다\.?|하며,.*|되며,.*)',text))
    return _covered_week(lines, overall)


def clean_sections(body, context, *, japanese=False):
    """Only strip complete boilerplate lines. Tables, steps and linked instructions are opaque."""
    headers = JA_SECTION_HEADERS if japanese else KO_SECTION_HEADERS
    _, audience, schedule, main, apply = headers
    groups = {}
    section = None
    for line in body.splitlines():
        if line.strip() in headers:
            section = line.strip()
            if section in groups:
                return body
            groups[section] = []
        elif section is not None:
            groups[section].append(line)
        elif line.strip():
            return body
    if main not in groups or '~~~' in body or '```' in body:
        return body
    offline = context['facts']['delivery'] == 'offline'
    official = (context.get('editorialEvidence') or {}).get('officialFields', [])
    general = any(f.get('field') in ('audience', 'target') and f.get('origin') in ('header', 'structured')
                  and general_audience(f['value'].strip())
                  for f in official if isinstance(f, dict) and isinstance(f.get('value'), str))
    confirmed = set((context.get('portalReviewedFacts') or {}).values())
    for key in (main, audience, apply):
        if key not in groups:
            continue
        lines = groups[key]
        keep = []
        for index, line in enumerate(lines):
            plain = _plain(line)
            nested = index+1 < len(lines) and re.match(r'\s+\S', lines[index+1])
            if not nested and not line[:1].isspace() and '|' not in line and plain not in confirmed:
                if offline and _OFFLINE.fullmatch(plain):
                    continue
                if general and _OPEN.fullmatch(plain):
                    continue
                if (key == apply and _POINTER.fullmatch(plain)
                        and not (re.search(r'예약|예매|予約|チケット', plain)
                                 and re.search(r'예매|예약', context.get('body', '')))):
                    continue
            keep.append(line)
        groups[key] = keep

    # Move a contact-only section as a unit. Do not detach a number from
    # surrounding booking steps or coalesce different program contacts.
    contacts = [line for line in groups.get(apply, []) if line.strip()]
    if contacts and all(_CONTACT.fullmatch(_plain(line)) for line in contacts):
        seen = {_plain(line) for line in groups[main]}
        groups[apply] = []
        for line in contacts:
            if _plain(line) not in seen:
                while groups[main] and not groups[main][-1].strip():
                    groups[main].pop()
                groups[main].append(line if re.match(r'[-+*] ', line) else '- ' + line)
                seen.add(_plain(line))
    if not japanese and schedule in groups:
        overall = context['portalSchedule']['overall']
        canonical = '- 전체 행사 시간: ' + overall
        others = [line for line in groups[schedule] if line != canonical]
        if canonical in groups[schedule] and covers_overall(others, overall):
            groups[schedule] = others
    if not any(s.strip() for s in groups[main]):
        return body
    blocks = []
    for key, lines in groups.items():
        text = '\n'.join(lines).strip('\n').rstrip()
        if text:
            blocks.append(key + '\n' + re.sub(r'\n{3,}', '\n\n', text).removesuffix('\\'))
    return '\n\n'.join(blocks)


def review_decision(row, facts, content, quote):
    """Assess the saved claim independently from the proposed edit."""
    if facts.get('sourceName') != 'seoul_culture_portal' or facts.get('classification',{}).get('category') != 'event':
        return ''
    before, after = row['before'], row['after']
    addition = after.removeprefix(before).strip() if before else after
    if row.get('comparison') == 'summary_omission' and row.get('operation') in ('insert_after','manual','replace'):
        fields = (facts.get('sourceEvidence') or {}).get('officialFields', [])
        general = any(f.get('field') in ('audience', 'target') and f.get('origin') in ('header', 'structured')
                      and f.get('value') == quote
                      for f in fields if isinstance(f, dict))
        if general and _GENERIC.fullmatch(quote) and not any(_RESTRICTION.search(v) for v in content.values()):
            if _OPEN.fullmatch(_plain(addition)) or (not after and re.search(r'대상|누구나|자격', row['reason'])):
                return 'omit'
        if quote in ('오프라인','offline') and _OFFLINE.fullmatch(_plain(addition)) and facts['classification'].get('delivery') == 'offline':
            return 'omit'
        if _POINTER.fullmatch(_plain(addition)) and _POINTER.fullmatch(_plain(quote)):
            return 'omit'
    if _REQUIREMENT.search(quote) and _WALKIN.search(before):
        return 'booking'
    if (row['kind']=='style' and _REQUIREMENT.fullmatch(quote.rstrip('.'))
            and quote.rstrip('.') not in content.get('contentKo','') and not re.search(r'예약|접수|신청|예매',content.get('contentKo',''))):
        return 'booking'
    # A valid quote about price or target audience cannot establish admission rules.
    universal = r'전체|모든|全て|すべて'
    new_access = any(rule.search(addition) and not rule.search(quote) and not rule.search(before)
                     for rule in (_WALKIN, _REQUIREMENT))
    if new_access:
        if (row.get('operation') == 'insert_after' and
                (general_audience(quote) or quote in ('무료', '유료')) and
                not re.search(r'예약|접수|신청|예매|予約|申込', before) and
                not re.search(r'요금|관람료|무료|料金|無料|\d', addition)):
            return 'omit'
        return 'unsafe'
    if (re.search(universal, addition) and re.search(r'무료|無料|\d[\d,]*\s*(?:원|ウォン)', addition)
            and not re.search(universal, quote)):
        return 'unsafe'
    return ''
