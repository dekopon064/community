"""Small explicit translation checks, not a Japanese semantic interpreter.

Only the supplied Korean text is authoritative. Never repair provider output,
fetch evidence or infer unstated values. Contextual wording remains a review task.
"""
from __future__ import annotations

from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from itertools import zip_longest
import re
import unicodedata

from ingest.schedule_excerpt import add_schedule_excerpts, protected_schedule_context, valid_excerpt
from ingest.ai_errors import ValidationError, validation_location
from ingest.body_sections import normalize_schedule_heading
from ingest.body_markdown import read_body, inline_text, comparison_text, strong_spans, is_weekday_matrix, link_targets

_HEADERS = {
    "한 줄 요약": "要約", "대상": "対象", "일정 안내": "日程案内",
    "주요 내용": "主な内容", "신청 방법": "申請方法",
}
_NUMBER = r"\d[\d,]*(?:\.\d+)?"
_QUANTITY_UNITS = {False: r"명|인(?!당|분|가구|치|승)|세(?!기)|회|가족", True: r"名|人(?!分)|歳|回|家族"}
_URL = re.compile(r"https?://[^\s<>\"'）)\]。、「」]+")
# Only explicit labeled entries are checked by role. Synonymous Japanese labels
# are accepted; unlabeled prose is not interpreted as a new eligibility policy.
_PERIOD_ROLES = (
    (r"신청\s*기간", r"(?:申請|申込|申し込み|応募|募集|受付)(?:受付)?期間"),
    (r"진행\s*기간|개최\s*기간|운영\s*기간", r"(?:実施|開催|運営|実施・開催)期間"),
    (r"집결\s*(?:안내|시간)", r"集合(?:案内|時間|時刻)?"),
    (r"신청\s*마감", r"(?:申請|申込|申し込み|応募|受付)(?:締切(?:日)?|期限)|締切(?:日)?"),
)
_FEE_ROLES = (
    (r"수강료", r"受講料|授業料"), (r"입장료", r"入場料"),
    (r"재료비", r"材料費"), (r"기타\s*비용", r"その他(?:の)?(?:費用|料金)|追加料金"),
)


def _normal(text: str) -> str:
    return unicodedata.normalize("NFKC", text)


def _amounts(text: str, *, japanese: bool) -> Counter:
    pattern = rf"({_NUMBER})\s*(?:(만|천)\s*)?원" if not japanese else rf"({_NUMBER})\s*ウォン"
    values = Counter()
    for match in re.finditer(pattern, text):
        # Decimal arithmetic retains fractional 만/천 values exactly.
        amount = Decimal(match[1].replace(",", ""))
        if not japanese:
            amount *= {None: 1, "만": 10000, "천": 1000}[match[2]]
        values[amount] += 1
    return values


_PER_SESSION = {
    False: re.compile(r'(?<![\d제])(?:(?P<count>\d+)\s*)?회(?:차)?\s*(?:당|마다)|'
                      r'(?:매|각)\s*회(?:차)?(?![가-힣])|(?<![\d제총])1회(?=\s*\d+(?:\.\d+)?\s*(?:시간|분))'),
    # "1回180分間" is an explicit per-session duration, not a total count.
    # Require a denominator plus a duration unit; exclude 全/計/第 prefixes.
    True: re.compile(r'(?<![\d全計第一二三四五六七八九十百千万])(?:(?P<count>\d+|一)\s*)?回\s*(?:につき|当たり|あたり|ごと(?:に)?|'
                     r'(?(count)(?=\d+(?:\.\d+)?\s*(?:時間|分間))|(?!)))|'
                     r'(?:毎|各)\s*回'),
}
_PER_PERSON = {
    False: re.compile(r'(?P<count>\d+)\s*인\s*당'),
    True: re.compile(r'(?P<count>\d+|一)\s*(?:人|名)\s*(?:当たり|あたり|につき)'),
}


def _per_person(text: str, *, japanese: bool) -> Counter:
    return Counter(1 if m['count'] == '一' else int(m['count'])
                   for m in _PER_PERSON[japanese].finditer(text))


def _session_markers(text: str, *, japanese: bool):
    for match in _PER_SESSION[japanese].finditer(text):
        # Total/ordinal prefixes may be separated by whitespace in source text.
        if not japanese and match[0]=='1회' and re.search(r'(?:총|제)\s*$', text[:match.start()]):
            continue
        if japanese and re.search(r'(?:全|計|第)\s*$', text[:match.start()]):
            continue
        yield match


def _per_session(text: str, *, japanese: bool) -> Counter:
    # An implicit single-session denominator is not a total/session ordinal.
    # Explicit other denominators remain data: 2회당 must match 2回当たり.
    return Counter(1 if m['count'] in (None, '一') else int(m['count'])
                   for m in _session_markers(text, japanese=japanese))


def _without_per_session(text: str, *, japanese: bool) -> str:
    # Comparison text only. Never alter stored facts or provider output.
    for match in reversed(list(_session_markers(text, japanese=japanese))):
        text = text[:match.start()] + ' ' + text[match.end():]
    return text


def _quantities(text: str, *, japanese: bool) -> Counter:
    if japanese:
        # Comparison only: retain the exclusive bound and do not match its negation.
        text = re.sub(r'(\d[\d,]*\s*(?:名|人))\s*に満たない(?!わけ|ことはない)', r'\1未満', text)
    text = _without_per_session(text, japanese=japanese)
    text = _PER_PERSON[japanese].sub(' ', text)
    units = _QUANTITY_UNITS[japanese]
    unit_names = {"名": "people", "人": "people", "명": "people", "인": "people", "家族": "families", "가족": "families",
                  "歳": "age", "세": "age", "回": "count", "회": "count"}
    comparisons = {None: None, "이상": "minimum", "以上": "minimum",
                   "이하": "maximum", "以下": "maximum", "미만": "under", "未満": "under",
                   "초과": "over", "超": "over", "내외": "approximately", "정도": "approximately",
                   "程度": "approximately", "前後": "approximately", "ほど": "approximately"}
    suffix = r"以上|以下|未満|程度|前後|ほど|超" if japanese else r"이상|이하|미만|초과|내외|정도"
    quantities = Counter()
    spans = []
    # A shared unit in an inclusive range is not an omitted first endpoint.
    for match in re.finditer(rf"(\d[\d,]*)\s*({units})?\s*[~～〜-]\s*(\d[\d,]*)\s*({units})", text):
        if match[2] is not None and unit_names[match[2]] != unit_names[match[4]]:
            continue
        quantities[(int(match[1].replace(',', '')), unit_names[match[4]], 'minimum')] += 1
        quantities[(int(match[3].replace(',', '')), unit_names[match[4]], 'maximum')] += 1
        spans.append(match.span())
    for match in re.finditer(rf"(\d[\d,]*)\s*({units})\s*({suffix})?", text):
        if not any(start <= match.start() < end for start, end in spans):
            qualifier = comparisons[match[3]]
            if qualifier is None and re.search(r'(?:약|約)\s*$', text[:match.start()]):
                qualifier = 'approximately'
            quantities[(int(match[1].replace(',', '')), unit_names[match[2]], qualifier)] += 1
    return quantities


def _per_session_allocations(text: str, *, japanese: bool) -> Counter:
    """Bind adjacent explicit quantities to their denominator, not distant digits.

    Limited to quantity runs next to a marker (including 20名・9家族). Other
    prose is left to the existing unit/condition checks and human review.
    """
    units = _QUANTITY_UNITS[japanese]
    suffix = r'以上|以下|未満|超' if japanese else r'이상|이하|미만|초과'
    atom = rf'\d[\d,]*\s*(?:{units})(?:\s*(?:{suffix}))?'
    run = rf'{atom}(?:[·・,、\s-]*{atom})*'
    label = r'(?:の\s*)?(?:(?:定員|参加人数)\s*[:：]?\s*)?' if japanese else r'(?:(?:정원|참가인원)\s*[:：]?\s*)?'
    result = Counter()
    for marker in _session_markers(text, japanese=japanese):
        denominator = 1 if marker['count'] in (None, '一') else int(marker['count'])
        after = re.match(rf'\s*[:：]?\s*{label}(?P<quantities>{run})', text[marker.end():])
        before = re.search(rf'(?P<quantities>{run})\s*[（(]?\s*$', text[:marker.start()]) if not after else None
        adjacent = after or before
        if adjacent:
            for quantity, count in _quantities(adjacent['quantities'], japanese=japanese).items():
                result[(denominator, *quantity)] += count
    return result


def _first_come(text: str, *, japanese: bool) -> Counter:
    pattern = (r"先着(?:順)?[で、\s]*(\d[\d,]*)\s*(?:名|人)|"
               r"(\d[\d,]*)\s*(?:名|人)[（(、\s]*先着(?:順)?") if japanese else r"선착순\s*(\d[\d,]*)\s*(?:명|인(?!당|분))"
    return Counter(int(next(v for v in match.groups() if v).replace(",", ""))
                   for match in re.finditer(pattern, text))


def _durations(text: str) -> Counter:
    # Duration, not a clock (3시간 / 3時間), with equivalent hour/minute units.
    result = Counter()
    for match in re.finditer(r'(\d+(?:\.\d+)?)\s*(?:시간|時間)(?:\s*(\d+)\s*(?:분|分))?|'
                             r'(\d+)\s*(?:분간|分間)', text):
        minutes = Decimal(match[1]) * 60 + Decimal(match[2] or 0) if match[1] else Decimal(match[3])
        result[minutes] += 1
    return result


def _entry(text: str, labels: str) -> str | None:
    # Preserve a complete labeled line/clause, not a number found elsewhere.
    text = comparison_text(text)
    match = re.search(rf"(?:^|[\n;；]|(?:비용|費用|料金)\s*[:：])\s*(?:{labels})\s*[:：は]\s*([^\n;；]+)", text)
    return match[1] if match else None


def _local_schedule_text(text: str) -> str:
    """Compare clocks in KST; an explicit ISO offset is not another clock.

    Convert complete zoned timestamps, not loose date/time prose. Other loose
    zone annotations are rejected rather than silently interpreted as KST.
    This changes comparison text only, never stored facts or provider output.
    """
    def local(match):
        try:
            value = datetime.fromisoformat(match[0].replace('Z', '+00:00'))
        except ValueError:
            raise ValidationError('timestamp', 'invalid') from None
        return value.astimezone(timezone(timedelta(hours=9))).replace(tzinfo=None).isoformat()
    text = re.sub(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})', local, text)
    def annotation(match):
        offset = next(v for v in match.groups() if v is not None)
        if offset.replace(':','') != '+0900':
            raise ValidationError('timezone', 'unsupported_offset')
        return ''
    # +09:00, (UTC+09:00), or an offset attached to a localized clock.
    return re.sub(r'\((?:UTC|GMT)?([+-]\d{2}:?\d{2})\)|'
                  r'(?:UTC|GMT)([+-]\d{2}:?\d{2})|'
                  r'(\+\d{2}:?\d{2})(?!\d)', annotation, text)


def midnight_closing(prefix: str) -> bool:
    line = prefix.rsplit('\n', 1)[-1]
    return bool(re.search(r'(?:레이저|시설|센터|レーザー|施設|センター)\s*(?:の|의)?\s*(?:운영|이용|개관|運営|稼働|点灯|開館)\s*(?:시간|시間|時間)', line)
                and re.search(r'(?:[01]?\d|2[0-3])(?::[0-5]\d|\s*[시時](?:\s*[0-5]?\d\s*[분分])?)\s*[~～〜–—-]\s*$', line))


_DAYS = "월화수목금토일"
_JA_DAYS = "月火水木金土日"
_DAY_WORD = r"(?:[월화수목금토일](?:요일)?|[月火水木金土日](?:曜日|曜)?)"
_DAY_LIST = _DAY_WORD + r"(?:\s*[,·・、]\s*" + _DAY_WORD + r")*"


# A weekday qualifies one clock interval. Keep start, end and rollover together:
# moving the weekday label around this interval cannot move it to another row.
_CLOCK_FORM = r"(?:\d{1,2}:\d{2}(?!:\d|\d)|\d{1,2}[시時](?!간|間)(?: *\d{1,2}[분分])?)"
_INTERVAL = (rf"(?P<opening>{_CLOCK_FORM}) *[~〜～–—-] *"
             rf"(?P<tomorrow>다음 *날|익일|翌日)? *(?P<closing>{_CLOCK_FORM})")
_DAY_SPAN = rf"{_DAY_WORD}\s*[~〜～–—-]\s*{_DAY_WORD}"
_WEEKLY_DAYS = rf"(?:{_DAY_SPAN}|{_DAY_LIST})"
_WEEKLY_RANGE = re.compile(
    rf"(?:(?:(?<!\w)|(?<=毎週)|(?<=は)|(?<=の)|(?=[月火水木金土日]曜))(?P<prefix>{_WEEKLY_DAYS})"
    r" *(?:에는|은|は|の)? *[:：]? *)?"
    r"(?<!\d)(?<!\d:)" + _INTERVAL +
    rf"(?(prefix)| *[（(] *(?P<suffix>{_WEEKLY_DAYS}) *[)）])")


_PLAIN_RANGE = re.compile(r"(?<![\d:])" + _INTERVAL)


# A cell or list item is one scope only when it contains nothing except the
# operating schedule. Unrecognised activity names and conditions are boundaries.
_BASE = r"(?:기본(?:\s*(?:운영\s*)?시간)?|운영\s*시간|通常(?:時|の?(?:営業|運営)?時間)?|基本(?:営業時間)?|営業時間)"
_SEPARATOR = re.compile(r"[\s(),、（）/;；。]+")
_CLAUSE_DAYS = rf"{_DAY_WORD}(?:\s*(?:[,·・、]|및|과|와|と|および)\s*{_DAY_WORD})*"
_PAREN_DAYS = rf"[（(][ \t]*(?P<suffix>{_CLAUSE_DAYS})[ \t]*[)）]"
_DETACHED_DAYS = re.compile(rf"(?:^|[/;；])[ \t]*{_PAREN_DAYS}")
_CLAUSE = re.compile(
    rf"(?:(?P<days>{_CLAUSE_DAYS})|(?P<base>{_BASE}))?"
    rf"\s*(?:에는|은|는|は)?\s*[:：]?\s*"
    rf"(?:(?P<opening>{_CLOCK_FORM})\s*)?(?P<dash>[~〜～–—-]|から|부터)?\s*"
    rf"(?P<tomorrow>다음\s*날|익일|翌日)?\s*(?P<closing>{_CLOCK_FORM})(?P<until>까지|まで)?"
    rf"(?:[ \t]*(?P<qualifier>{_PAREN_DAYS}))?"
)


def _clock_pair(value):
    if not value:
        return None
    hour, *minute = map(int, re.findall(r'\d+', value))
    return hour, minute[0] if minute else 0


def _weekday_mask(days):
    mask = 0
    if re.fullmatch(_DAY_SPAN, days):
        start, end = [(_DAYS if v[0] in _DAYS else _JA_DAYS).index(v[0]) for v in re.findall(_DAY_WORD, days)]
        return sum(1 << ((start+i) % 7) for i in range((end-start) % 7 + 1))
    for day in re.findall(_DAY_WORD, days):
        alphabet = _DAYS if day[0] in _DAYS else _JA_DAYS
        mask |= 1 << alphabet.index(day[0])
    return mask


def _schedule_clauses(text):
    parts = {}
    cursor = 0
    while cursor < len(text):
        sep = _SEPARATOR.match(text, cursor)
        if sep:
            cursor = sep.end()
            continue
        match = _CLAUSE.match(text, cursor)
        if not match or (match['opening'] and not match['dash']):
            return None
        # A trailing weekday list qualifies this closing clock only. In the
        # official "(금,토 ~24:30)" form the parentheses contain another clock,
        # so the entire exception remains a separate clause.
        if match['suffix'] and (match['base'] or match['days'] and
                                _weekday_mask(match['days']) != _weekday_mask(match['suffix'])):
            return None
        days = match['days'] or match['suffix']
        if not match['opening'] and not (days and (match['dash'] or match['until'])):
            return None
        mask = _weekday_mask(days or '')
        if mask in parts or any(mask & existing for existing in parts):
            return None
        start, end = _clock_pair(match['opening']), _clock_pair(match['closing'])
        explicit_next = bool(match['tomorrow']) or end[0] == 24
        if end[0] == 24:
            end = (0, end[1])
        rollover = int(explicit_next or bool(start and end < start))
        quote = match[0].strip()
        if days and not valid_excerpt(quote):
            # Some weekday separators are outside the safe excerpt vocabulary.
            # The reading has the full day mask; quote the intact clock instead.
            first = next(match.start(key) for key in ('opening', 'tomorrow', 'closing') if match[key])
            quote = text[first:match.end('closing')]
        parts[mask] = (('time', mask, start, end, rollover), quote, explicit_next)
        cursor = match.end()
    return parts


# Scope labels are short, structural labels. Do not persist arbitrary titles.
_SCOPE_TYPES = {'공연':'공연','公演':'공연','전시':'전시','展示':'전시','장소':'장소','会場':'장소',
                '프로그램':'프로그램','プログラム':'프로그램','홀':'홀','ホール':'홀','관':'관','館':'관'}
_SCOPE_WORD = '|'.join(_SCOPE_TYPES)
_SCOPE_ID = r'[A-Z0-9]{1,3}'


def _scope_label(text):
    text = text.strip()
    prefix = re.fullmatch(rf'({_SCOPE_WORD})(?:\s*({_SCOPE_ID}))?', text)
    if prefix:
        return ' '.join(filter(None, (_SCOPE_TYPES[prefix[1]], prefix[2])))
    suffix = re.fullmatch(rf'({_SCOPE_ID})\s*({_SCOPE_WORD})', text)
    if suffix:
        return f'{_SCOPE_TYPES[suffix[2]]} {suffix[1]}'
    return None


_OPERATING_HEADINGS = (r'운영\s*시간|이용\s*시간', r'営業時間|利用時間|運営時間')


def _split_schedule(text):
    plain = _schedule_clauses(text)
    if plain is not None:
        return None, plain
    heading = re.match(r'^([^:：|\n]{1,48})\s*[:：]\s*(.+)$', text.strip())
    if heading and (clauses := _schedule_clauses(heading[2])):
        name = heading[1].strip()
        # An operating-hours label may also be consumed directly by the base clause.
        if any(re.fullmatch(pattern, name) for pattern in _OPERATING_HEADINGS):
            return None, clauses
        return name, clauses
    return None, None


# A schedule qualifier describes the clock, not its owner. Strip only the
# trailing qualifier; direction, activity, room and other modifiers stay.
_OPERATING_SUFFIX_KO = re.compile(r'\s+(?:운영|영업|이용)(?:\s*시간)?$')
_OPERATING_SUFFIX_JA = re.compile(r'(?:の)?(?:営業|運営|利用)(?:時間)?$')
_FACILITY_NAMES = {'스케이트장': 'スケートリンク', '수영장': 'プール', '도서관': '図書館'}


def _has_schedule_owner(name):
    if not name:
        return False
    if _scope_label(name) or name in _FACILITY_NAMES or name in _FACILITY_NAMES.values():
        return True
    suffix = _OPERATING_SUFFIX_KO.search(name) or _OPERATING_SUFFIX_JA.search(name)
    return suffix is not None and suffix.start() > 0


def _named_pair(left, right):
    if left is None or right is None:
        return left == right
    if _same_schedule_heading(left, right):
        return True
    left = _OPERATING_SUFFIX_KO.sub('', left).strip()
    right = _OPERATING_SUFFIX_JA.sub('', right).strip()
    if not left or not right:
        return False
    if _FACILITY_NAMES.get(left) == right:
        return True
    label = _scope_label(left)
    if label:
        return label == _scope_label(right)
    from ingest.place_ja_glossary import place_entries
    return (left == right or any(left == entry['ko'] and right in entry['accepted_ja']
                                 for entry in place_entries()))


def _check_schedule_axis(source, target, cells):
    """Verify a row or column owner only if its cells actually contain hours."""
    source, target = inline_text(source), inline_text(target)
    if not (_has_schedule_owner(source) or _has_schedule_owner(target)):
        return
    if not _named_pair(source, target) and any(_schedule_clauses(inline_text(cell)) for cell in cells):
        error = _ambiguous_schedule(source, target)
        if scope := _scope_label(source):
            error.diagnostic['scopeLabel'] = scope
        raise error


def _schedule_candidates(text):
    """Describe this fragment for review only. Never use candidates to pass a translation."""
    if protected_schedule_context(text):
        return [], []
    _, parts = _split_schedule(text)
    readings = []
    quotes = []
    for match in _CLAUSE.finditer(text):
        opening, dash = match['opening'], match['dash']
        if (opening and not dash) or (not opening and not (dash or match['until'])):
            continue
        days = match['days'] or match['suffix'] or ''
        _, mask, start, end, rollover = _interval_value(match, days)
        embedded_day = (match['days'] and match.start('days') > 0
                        and text[match.start('days') - 1].isalnum() and parts is None)
        if embedded_day or (not days and not match['base'] and parts is None):
            mask = None  # No established base or weekday for this activity.
        if match['suffix'] and (match['base'] or match['days'] and
                                _weekday_mask(match['days']) != _weekday_mask(match['suffix'])):
            mask = None
        readings.append(('time', mask, start, end, rollover))
        quote = match[0].strip()
        if not valid_excerpt(quote):
            first = next(match.start(key) for key in ('opening', 'tomorrow', 'closing') if match[key])
            quote = text[first:match.end('closing')]
        if embedded_day:
            quote = text[match.end('days'):match.end()].strip()
        quotes.append(quote if valid_excerpt(quote) else None)
        if len(readings) == 6:
            break
    return readings, quotes


def _ambiguous_schedule(ko, ja):
    left, ko_quotes = _schedule_candidates(ko)
    right, ja_quotes = _schedule_candidates(ja)
    error = ValidationError('dated_schedule_clock', 'ambiguous', location={'period_role': 'operation'},
                            expected=left, actual=right)
    error.schedule_pair = (ko, ja)  # Anchor the private review to this compared fragment.
    for key, quotes in (('koCandidateQuotes', ko_quotes), ('jaCandidateQuotes', ja_quotes)):
        if quotes:
            error.diagnostic[key] = quotes
    if not (left or right):
        add_schedule_excerpts(error, ko, ja)
    return error


def _compare_operating_schedule(ko, ja, *, standalone=False):
    """Consume only a proven pair of complete operating schedules."""
    left_name, left = _split_schedule(ko)
    right_name, right = _split_schedule(ja)
    if left is None or right is None:
        for text, parsed, counterpart in ((ja, right, left), (ko, left, right)):
            if parsed is None and counterpart and (_DETACHED_DAYS.search(text) or any(
                    m['suffix'] and (m['base'] or m['days']) for m in _CLAUSE.finditer(text))):
                raise _ambiguous_schedule(ko, ja)
        return False
    single = standalone and left_name is right_name is None and left.keys() == right.keys() == {0}
    if not single and not (_has_schedule_owner(left_name) or _has_schedule_owner(right_name)) and not any(len(side) > 1 or any(v[0][2] is None for v in side.values())
                                                  for side in (left, right)):
        return False
    label = _scope_label(left_name or '')
    if not _named_pair(left_name, right_name):
        error = _ambiguous_schedule(ko, ja)
        if label:
            error.diagnostic['scopeLabel'] = label
        raise error
    # Split a group only when its weekday labels differ across languages.
    # Comparing each affected day keeps a missing Saturday distinct from a
    # newly added Friday; textual order plays no part in the match.
    if left.keys() != right.keys():
        def individual_days(parts):
            result = {}
            for days, (value, quote, explicit_next) in parts.items():
                for mask in ([0] if not days else [1 << n for n in range(7) if days & (1 << n)]):
                    result[mask] = (('time', mask, *value[2:]), quote, explicit_next)
            return result
        left, right = individual_days(left), individual_days(right)
    for mask in sorted(left.keys() | right.keys()):
        a, b = left.get(mask), right.get(mask)
        expected, actual = a and a[0], b and b[0]
        reason = 'missing' if not b else 'added' if not a else 'mismatch'
        if a and b:
            opening = expected[2]
            actual_open = actual[2]
            clocks = [pair for value in (expected, actual) for pair in value[2:4] if pair]
            invalid = any(hour >= 24 or minute >= 60 for hour, minute in clocks)
            same_close = expected[3:] == actual[3:] and (not a[2] or b[2])
            if invalid:
                reason = 'out_of_range'
            elif same_close and opening == actual_open:
                continue
            elif same_close and mask and opening is None and actual_open is not None:
                reason = 'added'
            else:
                reason = 'mismatch'
            if a[2] and not b[2]:
                actual = (*actual[:4], 0)
        error = ValidationError('dated_schedule_clock', reason, location={'period_role':'operation'},
                                expected=expected, actual=actual)
        if label:
            error.diagnostic['scopeLabel'] = label
        add_schedule_excerpts(error, a[1] if a else '', b[1] if b else '', contexts=(ko, ja))
        error.schedule_pair = (ko, ja)  # Anchor the private review to this compared fragment.
        raise error
    return True



_SCOPE_HEADINGS = (
    (r'일정 안내', r'日程案内'),
    (r'전체\s*행사\s*(?:운영\s*)?시간', r'イベント全体の(?:開催|運営|営業)?時間'),
    _OPERATING_HEADINGS,
    (r'공연\s*시간', r'公演時間'),
    (r'전시\s*시간', r'展示時間'),
)
_BULLET = re.compile(r'^(\s*[-*+] +)(.+)$')


def _same_schedule_heading(ko, ja):
    def strip(value):
        return value.strip(' #*[]:：\t')
    return any(re.fullmatch(k, strip(ko)) and re.fullmatch(j, strip(ja))
               for k, j in _SCOPE_HEADINGS)


def _scoped_bullet_view(korean, japanese):
    # A single recognised parent and schedule-only sibling bullets establish
    # ownership. Never draw a matching clock from another heading or table.
    left, right = korean.split('\n'), japanese.split('\n')
    def siblings(lines, start):
        result = []
        marker = None
        for line in lines[start:]:
            item = _BULLET.fullmatch(line)
            if not item or (marker and marker != item[1]) or not _schedule_clauses(item[2]):
                break
            marker = item[1]
            result.append(item[2])
        return marker, result

    for index, (source, target) in enumerate(zip(left, right)):
        parent = _BULLET.fullmatch(source)
        other_parent = _BULLET.fullmatch(target)
        if bool(parent) != bool(other_parent) or (parent and parent[1] != other_parent[1]):
            continue
        source_heading = parent[2] if parent else source
        target_heading = other_parent[2] if other_parent else target
        generic = _same_schedule_heading(source_heading, target_heading)
        if not (generic or _has_schedule_owner(source_heading) or _has_schedule_owner(target_heading)):
            continue
        marker, src = siblings(left, index+1)
        other_marker, dst = siblings(right, index+1)
        if parent and (not marker or len(marker) <= len(parent[1])):
            continue
        if not generic and src and dst and not _named_pair(source_heading, target_heading):
            with validation_location(field='body', line=index+1):
                raise _ambiguous_schedule(' / '.join(src), ' / '.join(dst))
        if marker != other_marker or max(len(src), len(dst)) < 2:
            continue
        with validation_location(field='body', line=index+2):
            if (_compare_operating_schedule(' / '.join(src), ' / '.join(dst))
                    and len(src) == len(dst)):
                right[index+1:index+1+len(src)] = left[index+1:index+1+len(src)]
    return '\n'.join(right)


def _schedule_inventory_view(korean, japanese):
    # Markdown structure/cells have their own checks. Normalize only paired
    # schedule fragments, so a later inventory check cannot re-pair their clocks.
    left, right = korean.split('\n'), japanese.split('\n')
    source_lines = [line for line in left if line.strip()]
    target_indices = [index for index, line in enumerate(right) if line.strip()]
    if len(source_lines) != len(target_indices):
        return japanese
    for source, index in zip(source_lines, target_indices):
        target = right[index]
        src, dst = source.split('|'), target.split('|')
        if len(src) != len(dst):
            continue
        for col, (a, b) in enumerate(zip(src, dst)):
            bullet = re.match(r'^\s*[-*+] ', a)
            if bullet and b.startswith(bullet[0]):
                a, b = a[bullet.end():], b[bullet.end():]
            with validation_location(line=index+1):
                if _compare_operating_schedule(a, b, standalone=not bullet and len(src)==1):
                    dst[col] = src[col]
                elif len(src)==1:
                    # Unstructured prose has no list/cell check. A changed
                    # sequence of multiple intervals cannot prove a pairing.
                    source_ranges = [_interval_value(m, '') for m in _PLAIN_RANGE.finditer(a)]
                    target_ranges = [_interval_value(m, '') for m in _PLAIN_RANGE.finditer(b)]
                    if max(len(source_ranges), len(target_ranges)) > 1 and source_ranges != target_ranges:
                        raise _ambiguous_schedule(a, b)
        right[index] = '|'.join(dst)
    return '\n'.join(right)


def _interval_value(match, days):
    start = _clock_pair(match['opening'])
    end = _clock_pair(match['closing'])
    mask = _weekday_mask(days)
    rollover = int(bool(match['tomorrow']) or end[0] == 24 or (start is not None and end < start))
    # Keep invalid readings too, so the diagnostic can identify the bad side.
    if end[0] == 24 and end[1] < 60:
        end = (0, end[1])
    return ('time', mask, start, end, rollover)


def _weekly_intervals(text):
    return [(match.start(), match.end(), _interval_value(match, match['prefix'] or match['suffix']))
            for match in _WEEKLY_RANGE.finditer(text)]


def _interval_clocks(text, spans):
    parts = []
    last = 0
    for start, end, (_, _, opening, closing, _) in spans:
        parts.extend((text[last:start], '%02d:%02d~%02d:%02d' % (*opening, *closing)))
        last = end
    return ''.join(parts) + text[last:]


def _check_weekly_intervals(ko, ja):
    left, right = _weekly_intervals(ko), _weekly_intervals(ja)
    for a, b in zip_longest(left, right):
        expected, actual = a and a[2], b and b[2]
        if expected == actual and all(h < 24 and m < 60 for h, m in expected[2:4]):
            continue
        # An unpaired exception has no established counterpart in a base range.
        def reading(text, span):
            if span:
                return span[2], text[span[0]:span[1]]
            return None, ''
        expected, source = reading(ko, a)
        actual, target = reading(ja, b)
        if a and b and a[2][1] != b[2][1]:
            actual, target = None, ''
        invalid = any(h >= 24 or m >= 60 for v in (expected, actual) if v for h, m in v[2:4])
        reason = 'out_of_range' if invalid else 'mismatch' if a and b and a[2][1]==b[2][1] else 'ambiguous'
        error = ValidationError('dated_schedule_clock', reason, expected=expected, actual=actual)
        add_schedule_excerpts(error, source, target, contexts=(ko, ja))
        raise error
    return _interval_clocks(ko, left), _interval_clocks(ja, right)


def _late_clocks(text):
    """Compare closing times on their calendar weekday, retaining the rollover."""
    # Restrict short weekday characters to a schedule label. In particular 日
    # after a digit is part of a date, not a Sunday label.
    pattern = re.compile(r"(?:(?<!\w)|(?<=毎週)|(?=[月火水木金土日]曜))(?P<days>" + _DAY_LIST +
                         r") *(?:에는|은|は|の)? *[:：]? *[~〜～–—-]? *"
                         r"(?P<next>다음 *날|익일|翌日?)? *(?P<mer>오전|오후|午前|午後)? *"
                         r"(?P<h>\d{1,2})(?::(?P<m>\d{2})(?!:\d|\d)|"
                         r" *[시時](?!간|間)(?: *(?P<word_min>\d{1,2}) *[분分])?)")
    def replace(m):
        days = {(_DAYS if d[0] in _DAYS else _JA_DAYS).index(d[0])
                for d in re.findall(_DAY_WORD, m['days'])}
        hour, minute = int(m['h']), int(m['m'] or m['word_min'] or 0)
        if hour > 24 or minute > 59 or m['mer'] and (hour > 12 or hour == 0 and m['mer'] in ('오후','午後')):
            raise ValidationError('clock', 'out_of_range', actual=('time', hour, minute))
        if m['mer']:
            hour = hour % 12 + (12 if m['mer'] in ('오후','午後') else 0)
        rollover = hour == 24 or bool(m['next'])
        calendar_days = sorted((day + int(rollover)) % 7 for day in days)
        return ' '.join(f'⟦{day}⟧{hour%24:02}:{minute:02}' for day in calendar_days)
    return pattern.sub(replace, text)


def _dates_and_times(text: str, *, known_years: frozenset = frozenset(), facility_range: bool = False, include_weekday: bool = False, printed_days=None, bare_dates: bool = True) -> list[tuple]:
    text = _local_schedule_text(text)
    text = _late_clocks(_interval_clocks(text, _weekly_intervals(text)))
    # A shared clock unit applies to both endpoints (14~16시), never a duration.
    text = re.sub(r'(?<![\d.:/])(?P<mer>오전|오후|午前|午後)?\s*(?P<a>\d{1,2})\s*(?P<sep>[~～〜–—-])\s*(?P<b>\d{1,2})\s*(?P<unit>[시時])(?!간|間)',
                  lambda m: f'{m["mer"] or ""}{m["a"]}{m["unit"]}{m["sep"]}{m["mer"] or ""}{m["b"]}{m["unit"]}', text)
    text = re.sub(r'([月火水木金土日])曜(?:日)?', lambda m: _DAYS[_JA_DAYS.index(m[1])], text)
    text = text.translate(str.maketrans({"年": "년", "月": "월", "日": "일", "時": "시", "分": "분"}))
    # English weekday suffixes qualify a month/day, never a year.
    weekdays = ('MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN')
    def english_weekday(m):
        if not m['year'] and len(known_years) != 1:
            raise ValidationError('date_year', 'ambiguous')
        return (m['year'] or '') + m['day'] + '(' + _DAYS[weekdays.index(m['weekday'].upper())] + ')'
    text = re.sub(r'(?<![\w./-])(?P<year>\d{4}\.\s*)?(?P<day>\d{1,2}\.\s*\d{1,2})\.\s*'
                  r'(?P<weekday>MON|TUE|WED|THU|FRI|SAT|SUN)\b', english_weekday, text, flags=re.I)
    # A terminated month.day. in a date position is distinct from a version,
    # decimal, or identifier. Require a cell boundary, date label or range.
    def dotted(match):
        before, after = text[:match.start()].rstrip(), text[match.end():].lstrip()
        if before and not re.search(r'(?:일정|일시|날짜|공연일|개최일|日程|日時|開催日)\s*[:：]?$|[~〜～–]$', before):
            return match[0]
        if after and not re.match(r'[~〜～–(（]|\d{1,2}(?:[:시]|월)', after):
            return match[0]
        return f"{match[1]}월 {match[2]}일"
    if bare_dates:
        text = re.sub(r'(?<![\w./-])(\d{1,2})\. *(\d{1,2})\.(?![\d./])', dotted, text)
    pattern = (r"(?P<iso>\d{4}-\d{2}-\d{2})|"
               r"(?<![\w./-])(?P<dot_year>\d{4})\s*[./]\s*(?P<dot_month>\d{1,2})\s*[./]\s*"
               r"(?P<dot_day>\d{1,2})(?![\d]|\.\d)|"
               r"(?<![\w./-])(?P<short_year>['’]\d{2})\s*\.\s*(?P<short_month>\d{1,2})\s*\.\s*(?P<short_day>\d{1,2})(?!\d|\.\d)|"
               r"(?<![\w.-])(?P<brief_month>\d{1,2})\s*\.\s*(?P<brief_day>\d{1,2})\.?(?=\s*[（(]\s*[월화수목금토일月火水木金土日])|"
               r"(?<=[(（])(?P<paren_month>\d{1,2})\.(?P<paren_day>\d{1,2})\.(?=[)）])|"
               r"(?:(?P<year>\d{4})\s*년\s*)?(?P<month>\d{1,2})\s*월\s*(?P<day>\d{1,2})\s*일|"
               r"(?:⟦(?P<end_day>[0-6])⟧)?(?P<colon_hour>\d{1,2}):(?P<colon_minute>\d{2})(?::(?P<colon_second>\d{2}))?|"
               r"(?P<meridiem>오전|오후|午前|午後)?\s*(?P<hour>\d{1,2})\s*시(?!간|間)(?:\s*(?P<minute>\d{1,2})\s*분)?(?:\s*(?P<second>\d{1,2})\s*[초秒])?")
    values = []
    year = next(iter(known_years)) if len(known_years) == 1 else None
    for match in re.finditer(pattern, text):
        if match["iso"]:
            year, month, day = (int(x) for x in match["iso"].split("-"))
            values.append(("date", year, month, day))
        elif match['dot_year']:
            # Version labels are opaque numeric identifiers, not calendars.
            if re.search(r'(?:버전|version|ver\.?|v)\s*[:：]?\s*$', text[:match.start()], re.I):
                continue
            year, month, day = (int(match[k]) for k in ('dot_year', 'dot_month', 'dot_day'))
            values.append(('date', year, month, day))
        elif match['short_year']:
            candidates = {y for y in known_years if y % 100 == int(match['short_year'][1:])}
            if len(candidates) != 1:
                raise ValidationError('date_year', 'ambiguous')
            year = next(iter(candidates))
            values.append(('date', year, int(match['short_month']), int(match['short_day'])))
        elif match['paren_month']:
            values.append(('date', year, int(match['paren_month']), int(match['paren_day'])))
        elif match['brief_month']:
            values.append(('date', year, int(match['brief_month']), int(match['brief_day'])))
        elif match["month"]:
            if match["year"]:
                year = int(match["year"])
            values.append(("date", year, int(match["month"]), int(match["day"])))
        else:
            hour = int(match["colon_hour"] or match["hour"])
            minute = int(match["colon_minute"] or match["minute"] or 0)
            second = int(match['colon_second'] or match['second'] or 0)
            if match["meridiem"]:
                hour = hour % 12 + (12 if match["meridiem"] in {"오후", "午後"} else 0)
            midnight = (hour, minute, second) == (24, 0, 0) and not match['meridiem'] and (
                midnight_closing(text[:match.start()]) or facility_range and bool(values) and values[-1][0] == 'time')
            if (hour > 23 and not midnight) or minute > 59 or second > 59:
                raise ValidationError('clock', 'out_of_range', actual=(hour, minute, second))
            if match['end_day'] is not None:
                values.append(('time', hour, minute, second, int(match['end_day'])))
            else:
                values.append(("time", hour, minute, second) if second else ("time", hour, minute))
        if values and values[-1][0] == 'date':
            _, date_year, month, day = values[-1]
            try:
                # Validate month/day without inventing an omitted year.
                value = datetime(date_year or 2000, month, day)
            except ValueError:
                raise ValidationError('calendar_date', 'out_of_range', actual=values[-1]) from None
            weekday = re.match(r'\.?\s*[（(]\s*([월화수목금토일月火水木金土日])(?:요일|曜日)?\s*[）)]', text[match.end():])
            if weekday and printed_days is not None:
                day_index = (_DAYS if weekday[1] in _DAYS else _JA_DAYS).index(weekday[1])
                printed_days.append((*values[-1], day_index + 1))
            if include_weekday and weekday and date_year is None:
                alphabet = _DAYS if weekday[1] in _DAYS else _JA_DAYS
                values[-1] += (alphabet.index(weekday[1]) + 1,)
            if weekday and date_year is not None:
                alphabet = '월화수목금토일' if weekday[1] in '월화수목금토일' else '月火水木金土日'
                if alphabet.index(weekday[1]) != value.weekday():
                    raise ValidationError('calendar_weekday', 'mismatch', expected=value.isoweekday(), actual=alphabet.index(weekday[1])+1)
    return values


def _counter_mismatch(rule: str, expected: Counter, actual: Counter) -> ValidationError:
    missing, added = expected - actual, actual - expected
    reason = 'mismatch' if missing and added else 'missing' if missing else 'added'
    keys = dict.fromkeys((*missing, *added))
    return ValidationError(rule, reason,
                          expected=[(key, expected[key]) for key in keys if expected[key]],
                          actual=[(key, actual[key]) for key in keys if actual[key]])


def _require_present(rule: str, required: Counter, actual: Counter) -> None:
    if required - actual:
        raise _counter_mismatch(rule, required, actual)


def _date_year_context(text: str) -> frozenset:
    # Only explicit full calendar years in the authoritative body. No current
    # year/century guessing, URL digits, versions or translated-year authority.
    text = _URL.sub(' ', _normal(comparison_text(text)))
    pattern = r'(?<![\w./-])(\d{4})(?:-\d{2}-\d{2}|\s*년\s*\d{1,2}\s*월|\s*\.\s*\d{1,2}\s*\.\s*\d{1,2})(?!\d|\.\d)'
    return frozenset(int(m[1]) for m in re.finditer(pattern, text)
                     if not re.search(r'(?:버전|version|ver\.?|v)\s*[:：]?\s*$', text[:m.start()], re.I))


@contextmanager
def _advisory(report, **location):
    try:
        with validation_location(**location):
            yield
    except ValidationError as error:
        if report is None:
            raise
        report(error)


def _validate_links(korean: str, japanese: str) -> None:
    required = Counter(link_targets(korean, _URL))
    if required and required - Counter(link_targets(japanese, _URL)):
        raise ValidationError('official_link', 'missing')


def _validate_field(korean: str, japanese: str, *, known_years: frozenset = frozenset(), report=None, field=None) -> None:
    korean, japanese = comparison_text(korean), comparison_text(japanese)
    ko, ja = _normal(korean), _normal(japanese)
    # Paragraphs and list cells use the same day-boundary protection. Only
    # compare scoped closing clocks; ordinary schedules keep their own rules.
    def weekday_clocks(value):
        try:
            marked = _late_clocks(value)
        except ValidationError as error:
            return error.diagnostic['actual'], True
        clocks = [('time', int(h), int(m), 0, int(d)) for d, h, m in
                  re.findall(r'⟦([0-6])⟧(\d{2}):([0-5]\d)', marked)]
        return clocks, False
    with _advisory(report, field=field):
        ko_clocks, ja_clocks = _check_weekly_intervals(korean, japanese)
        source_clocks, source_invalid = weekday_clocks(ko_clocks)
        target_clocks, target_invalid = weekday_clocks(ja_clocks)
        if source_invalid or target_invalid or source_clocks != target_clocks:
            reason = 'out_of_range' if source_invalid or target_invalid else 'mismatch'
            error = ValidationError('dated_schedule_clock', reason, expected=source_clocks, actual=target_clocks)
            add_schedule_excerpts(error, korean, japanese)
            raise error
    with _advisory(report, field=field):
        _require_present('fee_amount', _amounts(ko, japanese=False), _amounts(ja, japanese=True))
    with _advisory(report, field=field):
        _require_present('per_session', _per_session(ko, japanese=False), _per_session(ja, japanese=True))
    with _advisory(report, field=field):
        _require_present('per_person', _per_person(ko, japanese=False), _per_person(ja, japanese=True))
    with _advisory(report, field=field):
        _require_present('quantity', _quantities(ko, japanese=False), _quantities(ja, japanese=True))
    with _advisory(report, field=field):
        _require_present('first_come_quantity', _first_come(ko, japanese=False), _first_come(ja, japanese=True))
    with _advisory(report, field=field):
        _require_present('duration_minutes', _durations(ko), _durations(ja))
    if field in {'body', 'title'}:
        for source_line, target_line in zip(korean.splitlines(), japanese.splitlines()):
            source = re.fullmatch(r'\s*(?:공연일|행사일|개최일|일시)\s*[:：]\s*(.+)', source_line)
            target = re.fullmatch(r'\s*(?:公演日|開催日|日時)\s*[:：]\s*(.+)', target_line)
            if source and target:
                with _advisory(report, field=field):
                    _validate_cell(source[1], target[1], known_years=known_years)
    for role, (ko_label, ja_label) in zip(('application', 'operation', 'meeting', 'deadline'), _PERIOD_ROLES):
        source = _entry(ko, ko_label)
        if source is not None and (expected := _dates_and_times(source, known_years=known_years)):
            target = _entry(ja, ja_label)
            actual = _dates_and_times(target, known_years=known_years) if target is not None else []
            with _advisory(report, field=field):
                if actual != expected and not _same_single_schedule(expected, actual, source, target or ""):
                    error = ValidationError('period_date_time', 'missing' if not actual else 'mismatch',
                                          location={'period_role': role}, expected=expected, actual=actual)
                    add_schedule_excerpts(error, source, target or '')
                    raise error
    for ko_label, ja_label in _FEE_ROLES:
        source = _entry(ko, ko_label)
        if source is not None:
            amounts = _amounts(source, japanese=False)
            free = bool(re.search(r"무료|무상", source))
            if amounts or free:
                target = _entry(ja, ja_label)
                if target is None or _amounts(target, japanese=True) != amounts or (
                    free and not re.search(r"無料|無償", target)
                ) or (
                    any(amount > 0 for amount in amounts) and not free and re.search(r"無料|無償", target)
                ):
                    with _advisory(report, field=field):
                        raise ValidationError('fee_role', 'missing_or_mismatched', expected=list(amounts), actual=list(_amounts(target or '', japanese=True)))


def _cell_ordinal(text: str) -> tuple[int | None, str]:
    # A leading session label, separate from a total count such as '총 3회'.
    patterns = (r'^(?:제|第)?(\d+)\s*(?:회차|차|次)(?![A-Za-z가-힣])',
                r'^(?:제|第)(\d+)\s*(?:회|回)',
                r'^(\d+)\s*(?:회|回)(?=\s*[:：]|\s*$)',
                r'^(\d+)(?:st|nd|rd|th)\b', r'^(\d+)-р\s*ээлж\b')
    for pattern in patterns:
        match = re.match(pattern, text)
        if match:
            return int(match[1]), text[match.end():]
    match = re.match(r'^第([一二三四五六七八九十])场', text)
    if match:
        return '一二三四五六七八九十'.index(match[1]) + 1, text[match.end():]
    return None, text


def _explicit_source_cell(text: str) -> str:
    """Comparison only: explicit multilingual dates/units in reviewed records.

    No date lookup, omitted-year/calendar expansion or stored-text rewriting.
    Unknown expressions remain subject to the existing strict comparisons.
    """
    urls = list(_URL.finditer(text))
    if urls:
        # Query/path bytes may resemble a date or unit; they are opaque data.
        parts, start = [], 0
        for url in urls:
            parts.extend((_explicit_source_cell(text[start:url.start()]), url[0]))
            start = url.end()
        parts.append(_explicit_source_cell(text[start:]))
        return ''.join(parts)
    months = {name: number for number, name in enumerate((
        'January','February','March','April','May','June','July','August',
        'September','October','November','December'), 1)}
    def english_date(match):
        year, month, day = int(match[3]), months[match[1]], int(match[2])
        try:
            datetime(year, month, day)
        except ValueError:
            raise ValidationError('calendar_date', 'out_of_range', actual=('date',year,month,day)) from None
        return f'{year}년 {month}월 {day}일'
    text = re.sub(r'\b('+'|'.join(months)+r')\s+(\d{1,2}),\s*(\d{4})\b', english_date, text)
    def mongolian_date(match):
        year, month, day = map(int, match.groups())
        try:
            datetime(year, month, day)
        except ValueError:
            raise ValidationError('calendar_date', 'out_of_range', actual=('date',year,month,day)) from None
        return f'{year}년 {month}월 {day}일'
    text = re.sub(r'\b(\d{4})\s+оны\s+(\d{1,2})-р\s+сарын\s+(\d{1,2})\b', mongolian_date, text)
    def english_clock_range(match):
        values = []
        for hour, minute in ((match[1],match[2]), (match[3],match[4])):
            hour, minute = int(hour), int(minute)
            if not 1 <= hour <= 12 or not 0 <= minute <= 59:
                raise ValidationError('clock', 'out_of_range', actual=(hour,minute))
            hour = hour % 12 + (12 if match[5] == 'PM' else 0)
            values.append(f'{hour}시{minute:02}분')
        return '~'.join(values)
    text = re.sub(r'(?<!\d)(\d{1,2}):(\d{2})\s*[~～〜–—-]\s*'
                  r'(\d{1,2}):(\d{2})\s*(AM|PM)\b', english_clock_range, text)
    return re.sub(r'(\d[\d,]*)\s*(?:people\b|хүн\b|人)', r'\1명', text)


def _single_schedule_role(text, day, *, operating_range=False):
    """Accept just a dated, single-role statement; leave other prose to strict checks."""
    date = r'(?:\d{4}\s*[년年]\s*)?\d{1,2}\s*[월月]\s*\d{1,2}\s*[일日]|\(\d{1,2}\.\d{1,2}\.?\)|\d{4}-\d{2}-\d{2}|(?<![\w.])\d{1,2}\.\s*\d{1,2}\.(?![\d.])'
    clock = _CLOCK_FORM
    rest = re.sub(date, ' ', text)
    if operating_range:
        interval = clock + r'\s*[~～〜–—-]\s*(?P<tomorrow>다음\s*날|익일|翌日)?\s*' + clock
        match = re.search(interval, rest)
        if not match:
            return None
        next_day = bool(match['tomorrow'])
        rest = rest[:match.start()] + ' ' + rest[match.end():]
    else:
        rest = re.sub(clock, ' ', rest)
    # A holiday name can qualify the printed date, provided the two agree.
    fixed_dates = {(12,24): r'성탄전야|クリスマス(?:・)?イブ',
                   (12,25): r'성탄절|크리스마스|クリスマス',
                   (12,31): r'송년제야|大晦日', (1,1): r'신정|元日'}
    if alias := fixed_dates.get(day[-2:]):
        rest = re.sub(alias, ' ', rest)
    rest = re.sub(r'[\s:：,、.。()（）]|에는|은|는|에|には|は|に', '', rest)
    roles = {'개장':'open','開場':'open','개장합니다':'open','開場します':'open',
             '개막':'opening','開幕':'opening','시작':'start','開始':'start',
             '폐장':'close','閉場':'close','종료':'end','終了':'end'}
    if operating_range:
        if rest in {'운영시간', '영업시간', '営業時間', '運営時間', '運用時間'}:
            return ('operating_range', next_day)
        return None
    return roles.get(rest)


def _same_single_schedule(expected, actual, ko, ja):
    # Move only the date around an intact clock or ordered operating range.
    dates = [value for value in expected if value[0] == 'date']
    clocks = [value for value in expected if value[0] == 'time']
    if len(dates) != 1 or len(clocks) not in (1, 2):
        return False
    orders = (dates + clocks, clocks + dates)
    if expected not in orders or actual not in orders or expected == actual:
        return False
    is_range = len(clocks) == 2
    role = _single_schedule_role(ko, dates[0], operating_range=is_range)
    return role is not None and role == _single_schedule_role(ja, dates[0], operating_range=is_range)


def _validate_cell(korean: str, japanese: str, *, known_years: frozenset = frozenset(), bare_dates: bool = True) -> None:
    try:
        if _compare_operating_schedule(korean, japanese):
            return
        _compare_cell(korean, japanese, known_years=known_years, bare_dates=bare_dates)
    except ValidationError as error:
        if (error.diagnostic['rule'] == 'dated_schedule_clock' and error.diagnostic['reason'] == 'ambiguous'
                and error.diagnostic.get('location', {}).get('period_role') != 'operation'):
            raise _ambiguous_schedule(korean, japanese) from error
        if (error.diagnostic.get('location', {}).get('period_role') != 'operation'
                and error.diagnostic.get('rule') != 'dated_schedule_clock'):
            add_schedule_excerpts(error, inline_text(korean), inline_text(japanese))
        raise


def _compare_cell(korean: str, japanese: str, *, known_years: frozenset, bare_dates: bool) -> None:
    _validate_links(korean, japanese)
    raw_ko, raw_ja = inline_text(korean), inline_text(japanese)
    # Check opaque URLs before NFKC/source notation normalization.
    known_years = known_years or _date_year_context(raw_ko)
    _validate_field(raw_ko, raw_ja, known_years=known_years)
    ko, ja = _normal(raw_ko), _normal(raw_ja)
    source_id, source_text = _cell_ordinal(ko)
    target_id, target_text = _cell_ordinal(ja)
    if source_id != target_id:
        raise ValidationError('session_number', 'mismatch', expected=source_id, actual=target_id)
    ko, ja = _explicit_source_cell(source_text), target_text
    _validate_field(ko, ja, known_years=known_years)
    # Within one cell/item a date or time cannot be recovered from another row.
    def read_side(text):
        printed_days = []
        try:
            return _dates_and_times(_normal(text), known_years=known_years, include_weekday=True, printed_days=printed_days, bare_dates=bare_dates), None, printed_days
        except ValidationError as error:
            return [], error, printed_days

    expected, source_error, ko_days = read_side(ko)
    actual, target_error, ja_days = read_side(ja)
    if error := source_error or target_error:
        rule = error.diagnostic['rule']
        def reading(values, failure, printed_days):
            if rule == 'calendar_weekday' and printed_days:
                return printed_days[-1] if failure or len(printed_days) == 1 else None
            if failure:
                value = failure.diagnostic.get('actual')
                if rule == 'clock' and isinstance(value, list) and value[0] != 'time':
                    return ['time', *value]
                return value
            kind = 'time' if rule == 'clock' else 'date'
            found = [value for value in values if value[0] == kind]
            return found[0] if len(found) == 1 else found or None
        raise ValidationError(rule, error.diagnostic['reason'], expected=reading(expected, source_error, ko_days),
                              actual=reading(actual, target_error, ja_days)) from None
    if expected != actual and not _same_single_schedule(expected, actual, ko, ja):
        mismatch = next((i for i, pair in enumerate(zip(expected, actual)) if pair[0] != pair[1]),
                        min(len(expected), len(actual)))
        expected_value = expected[mismatch] if mismatch < len(expected) else None
        actual_value = actual[mismatch] if mismatch < len(actual) else None
        reason = 'added' if expected_value is None else 'missing' if actual_value is None else 'mismatch'
        error = ValidationError('cell_date_time', reason, expected=expected_value, actual=actual_value)
        for key, cell, value in (('koDate', raw_ko, expected_value), ('jaDate', raw_ja, actual_value)):
            if value and value[0] == 'date':
                for token in re.findall(r'(?<!\d)\d{4}\s*(?:[./-]|[년年])\s*\d{1,2}\s*(?:[./-]|[월月])\s*\d{1,2}(?:[일日])?(?!\d)', cell):
                    if len(token)<=32 and _dates_and_times(token)==[value]:
                        error.diagnostic[key]=token
                        break
        for key, cell in (('koLabel', raw_ko), ('jaLabel', raw_ja)):
            # Carry only public schedule labels, never arbitrary response text.
            label = re.search(r'공연|프로그램|일시|장소|일정|전시|개막|폐막|公演|プログラム|日時|会場|日程|展示|開幕|閉幕', cell)
            if label:
                error.diagnostic[key] = label[0]
        raise error
    for rule, check in (('fee_amount', _amounts), ('quantity', _quantities),
                        ('per_session', _per_session), ('per_person', _per_person)):
        expected = check(_normal(ko), japanese=False)
        actual = check(_normal(ja), japanese=True)
        if expected != actual:
            raise _counter_mismatch(rule, expected, actual)
    source_allocation = _per_session_allocations(_normal(ko), japanese=False)
    target_allocation = _per_session_allocations(_normal(ja), japanese=True)
    if source_allocation and target_allocation and source_allocation != target_allocation:
        raise _counter_mismatch('session_allocation', source_allocation, target_allocation)
    # Class IDs/visa numbers without a recognized amount/date/unit still belong
    # to this cell. This is a bounded numeric check, not meaning interpretation.
    if not (_dates_and_times(ko, known_years=known_years, bare_dates=bare_dates) or _amounts(ko, japanese=False) or _quantities(ko, japanese=False) or _durations(ko)):
        from ingest.place_ja_glossary import numeric_name_views
        ko_digits, ja_digits = numeric_name_views(ko, ja)
        source_digits = _PER_PERSON[False].sub(' ', _without_per_session(ko_digits, japanese=False))
        target_digits = _PER_PERSON[True].sub(' ', _without_per_session(ja_digits, japanese=True))
        if Counter(re.findall(r'\d+', source_digits)) != Counter(re.findall(r'\d+', target_digits)):
            raise ValidationError('opaque_numeric_identifier', 'mismatch')
    for source, target in ((r'필수|의무', r'必須|必要|義務'),
                           (r'(?:신청|참가|참여|예약)\s*(?:은|는|이|가)?\s*불가|금지',
                            r'不可|禁止|できません|できない|できなく')):
        if re.search(source, ko) and not re.search(target, ja):
            raise ValidationError('participation_constraint', 'missing')


def _validate_markdown(korean: str, japanese: str, *, report=None, seoul_grouped=False) -> None:
    ko, ja = read_body(korean), read_body(japanese)
    known_years = _date_year_context(korean)
    with _advisory(report, field='body'):
        if len(ko.tables) != len(ja.tables):
            raise ValidationError('table_count', 'mismatch', expected=len(ko.tables), actual=len(ja.tables))
    with _advisory(report, field='body'):
        if len(ko.items) != len(ja.items):
            raise ValidationError('list_item_count', 'mismatch', expected=len(ko.items), actual=len(ja.items))
    for table, (source, target) in enumerate(zip(ko.tables, ja.tables), 1):
        expected_shape = (source.section, len(source.headers), len(source.rows))
        actual_shape = (target.section, len(target.headers), len(target.rows))
        if expected_shape != actual_shape:
            with _advisory(report, field='body', table=table):
                raise ValidationError('table_shape', 'mismatch', expected=expected_shape, actual=actual_shape)
            continue
        grouped = seoul_grouped and is_weekday_matrix(source.headers, grouped=True) and tuple(map(inline_text, source.headers[1:])) == ("평일", "주말")
        for column, (source_header, target_header) in enumerate(zip(source.headers, target.headers), 1):
            with _advisory(report, field='body', table=table, row=0, column=column):
                _validate_links(source_header, target_header)
                _validate_role_label(source_header, target_header)
                _check_schedule_axis(source_header, target_header, (row[column - 1] for row in source.rows
                                                                     if len(row) >= column))
                if grouped and column > 1:
                    valid = {'平日'} if column == 2 else {'週末', '土日', '土・日'}
                    if inline_text(target_header).strip() not in valid:
                        raise ValidationError('weekday_label', 'mismatch')
        for row, (source_row, target_row) in enumerate(zip(source.rows, target.rows), 1):
            for column, (source_cell, target_cell) in enumerate(zip(source_row, target_row), 1):
                with _advisory(report, field='body', table=table, row=row, column=column):
                    if column == 1:
                        _validate_role_label(source_cell, target_cell)
                        _check_schedule_axis(source_cell, target_cell, source_row[1:])
                    if grouped:
                        _validate_session_exclusion(source_cell, target_cell)
                    if grouped or is_weekday_matrix(source.headers):
                        _validate_weekday_cell(source_cell, target_cell)
                    header = inline_text(source.headers[column - 1]).strip()
                    identifier = re.search(r'(?:버전|식별자|코드|\\b(?:version|ID|code))$', header, re.I)
                    try:
                        _validate_cell(source_cell, target_cell, known_years=known_years, bare_dates=not identifier)
                    except ValidationError as error:
                        if column > 1 and error.diagnostic['rule']=='dated_schedule_clock':
                            label = _scope_label(inline_text(source_row[0]))
                            if label and label == _scope_label(inline_text(target_row[0])):
                                error.diagnostic.setdefault('scopeLabel', label)
                        raise
    for index, (source, target) in enumerate(zip(ko.items, ja.items), 1):
        with _advisory(report, field='body', item=index):
            if (source.section, source.indent, source.number) != (target.section, target.indent, target.number):
                raise ValidationError('list_item_shape', 'mismatch')
            _validate_cell(source.markdown, target.markdown, known_years=known_years)
    source_bold, target_bold = strong_spans(korean, markdown=True), strong_spans(japanese, markdown=True)
    with _advisory(report, field='body'):
        if source_bold and not target_bold:
            raise ValidationError('emphasis', 'missing')
    if len(source_bold) == len(target_bold):
        for source, target in zip(source_bold, target_bold):
            with _advisory(report, field='body'):
                _validate_cell(source, target, known_years=known_years)
    # Recognized emphasized fact labels must keep their translated emphasis.
    # Arbitrary natural-language emphasis remains a model/human review task.
    for ko_label, ja_label in (*_PERIOD_ROLES, *_FEE_ROLES):
        if any(re.search(ko_label, span) for span in source_bold) and not any(
                re.search(ja_label, span) for span in target_bold):
            with _advisory(report, field='body'):
                raise ValidationError('emphasized_fact_label', 'missing')


def _validate_weekday_cell(korean: str, japanese: str) -> None:
    """Preserve known empty positions and explicit per-session languages.

    An empty source cell cannot become a new cancellation/absence claim.
    This is a bounded matrix check, not free-text language interpretation.
    """
    source, target = inline_text(korean).strip(), inline_text(japanese).strip()
    empty = {'', '—', '–', '-'}
    if source in empty or target in empty:
        if source not in empty or target not in empty:
            raise ValidationError('weekday_cell', 'missing' if target in empty else 'added')
    languages = ((r'일본어|日本語', r'日本語'), (r'중국어|中国語', r'中国語'),
                 (r'영어|英語', r'英語'), (r'한국어|韓国語', r'韓国語'))
    for ko_pattern, ja_pattern in languages:
        if len(re.findall(ko_pattern, source)) != len(re.findall(ja_pattern, target)):
            raise ValidationError('session_language', 'mismatch', expected=len(re.findall(ko_pattern, source)), actual=len(re.findall(ja_pattern, target)))


def _validate_session_exclusion(source, target):
    for ko_day, ja_day in zip('월화수목금토일', '月火水木金土日'):
        excluded = bool(re.search(ko_day + r'요일\s*제외', source))
        translated = bool(re.search(ja_day + r'曜(?:日)?(?:を|は)?(?:除く|除外|以外|休み)', target))
        if excluded != translated:
            raise ValidationError('weekday_cell', 'mismatch')


def _validate_role_label(korean: str, japanese: str) -> None:
    source = inline_text(korean).strip()
    day = re.fullmatch(r'([월화수목금토일])(?:요일)?', source)
    if day:
        target = '月火水木金土日'['월화수목금토일'.index(day[1])]
        if not re.fullmatch(target+r'(?:曜日)?', inline_text(japanese).strip()):
            raise ValidationError('weekday_label', 'mismatch', expected='월화수목금토일'.index(day[1])+1)
    for ko_label, ja_label in (*_PERIOD_ROLES, *_FEE_ROLES):
        if re.fullmatch(r'(?:' + ko_label + r')(?:\s*\([^)]*\))?', inline_text(korean)):
            if not re.fullmatch(r'(?:' + ja_label + r')(?:\s*[（(][^）)]*[）)])?', inline_text(japanese)):
                raise ValidationError('table_role_label', 'mismatch')


def validate_translation_fidelity(title_ko: str, content_ko: str, title_ja: str, content_ja: str, *, report=None, seoul_grouped=False) -> None:
    content_ko = normalize_schedule_heading(content_ko, 'ko')
    content_ja = normalize_schedule_heading(content_ja, 'ja')
    with _advisory(report, field='body'):
        content_ja = _scoped_bullet_view(content_ko, content_ja)
    with _advisory(report, field='title'):
        _validate_links(title_ko, title_ja)
    with _advisory(report, field='title'):
        _validate_field(title_ko, title_ja, known_years=_date_year_context(title_ko), report=report, field='title')
    with _advisory(report, field='body'):
        # Structured cells are checked before the body-wide inventory.
        _validate_markdown(content_ko, content_ja, report=report, seoul_grouped=seoul_grouped)
    with _advisory(report, field='body'):
        _validate_links(content_ko, content_ja)
    with _advisory(report, field='body'):
        inventory_ja = _schedule_inventory_view(content_ko, content_ja)
        _validate_field(content_ko, inventory_ja, known_years=_date_year_context(content_ko), report=report, field='body')
    expected = [_HEADERS[h] for h in re.findall(r"(?m)^\s*\[([^\]\n]+)\]", content_ko) if h in _HEADERS]
    actual = [h for h in re.findall(r"(?m)^\s*\[([^\]\n]+)\]", content_ja) if h in _HEADERS.values()]
    with _advisory(report):
        if actual != expected:
            raise ValidationError('translated_sections', 'missing_added_or_reordered')
    if expected and re.match(r"\s*\[", content_ko):
        # A review verdict before the first required section is not content.
        if not content_ja.lstrip().startswith(f"[{expected[0]}]"):
            with _advisory(report):
                raise ValidationError('translated_sections', 'unexpected_preamble')
