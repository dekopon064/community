"""Anchor an advisory edit to one saved schedule, its weekday and its source."""
import re

from ingest.schedule_excerpt import protected_schedule_context
from ingest.translation_validation import (
    _CLAUSE, _FACILITY_NAMES, _OPERATING_SUFFIX_KO, _named_pair, _split_schedule, _weekday_mask,
)


def _units(text):
    for index, line in enumerate(text.splitlines()):
        if protected_schedule_context(line):
            continue
        for cell in line.split('|'):
            unit = re.sub(r'^\s*[-*+]\s+', '', cell).strip()
            if unit and len(unit) <= 180:
                yield index, unit


def _readings(parts):
    return {days: value[0] for days, value in parts.items()}


def _official_hours(owner, reference, context):
    """Require a verbatim named official schedule; a classification draft alone is insufficient."""
    wanted = _readings(reference)
    supported = []
    hours = (context.get('portalSchedule') or {}).get('overall', '')
    if hours:
        _, parsed = _split_schedule(hours)
        if not parsed or _readings(parsed) != wanted:
            return None
    if context.get('portalSessionNotices'):
        return None
    facility = _OPERATING_SUFFIX_KO.sub('', owner).strip()
    for raw in dict.fromkeys([context.get('body') or '', context.get('reviewSource') or '']):
        for line in raw.splitlines():
            if not re.search(r'\d\s*(?::|시|時)', line):
                continue
            matched_unit = False
            for _, unit in _units(line):
                name, parts = _split_schedule(unit)
                if not parts:
                    continue
                matched_unit = True
                if name and name != owner:
                    other = _OPERATING_SUFFIX_KO.sub('', name).strip()
                    if other in _FACILITY_NAMES and facility in _FACILITY_NAMES and other != facility:
                        continue
                    return None  # More than one source owner requires editorial attribution.
                if any((mask == day or mask & day) and (
                        value[0][3:] != expected[3:] or
                        (value[0][2] is not None and expected[2] is not None and value[0][2] != expected[2])
                ) for mask, value in parts.items() for day, expected in wanted.items()):
                    return None
                if name == owner and _readings(parts) == wanted:
                    supported.append(unit)
            if not matched_unit:
                # A clock-bearing source passage we cannot attribute may contain a competing time.
                return None
    return supported[0] if supported else None


def schedule_advice(detail, pair, content, context):
    if detail['rule'] != 'dated_schedule_clock' or not pair:
        return {}
    ko, ja = (v.strip() for v in pair)
    matches = [(line, unit) for line,unit in _units(content['contentJa']) if unit == ja]
    if len(matches) != 1:
        return {'possibleLines':sorted({line+1 for line,_ in matches})[:20]} if matches else {}
    anchor = {'line': matches[0][0]+1}
    source_line = content['contentJa'].splitlines()[anchor['line'] - 1].strip()
    if '|' in source_line:
        cells = source_line.removeprefix('|').removesuffix('|').split('|')
        columns = [index for index, cell in enumerate(cells, 1) if cell.strip() == ja]
        if len(columns) != 1 or r'\|' in source_line:
            return {'possibleLines': [anchor['line']]}
        anchor['column'] = columns[0]
    result = {'anchor': anchor}
    if detail['reason'] == 'ambiguous':
        for raw in (context.get('body'), context.get('reviewSource')):
            if isinstance(raw, str) and any(unit == ko for _, unit in _units(raw)):
                result['quote'] = ko
                break
    if detail['reason'] != 'mismatch' or content['contentKo'].count(ko)!=1 or content['contentJa'].count(ja)!=1:
        return result
    left_name, left = _split_schedule(ko)
    right_name, right = _split_schedule(ja)
    if not left_name or not right_name or not _named_pair(left_name,right_name) or not left or not right or left.keys()!=right.keys():
        return result
    diffs = [days for days in left if left[days][0]!=right[days][0]]
    if len(diffs)!=1 or not diffs[0]:
        return result
    days, = diffs
    a,b = left[days][0],right[days][0]
    if a[2]!=b[2] or a[4]!=b[4] or a[3]==b[3] or list(detail.get('expected') or [])[:2]!=['time',days]:
        return result
    original = _official_hours(left_name,left,context)
    if not original:
        return {**result,'needsSource':True}
    def endpoint(text):
        for m in _CLAUSE.finditer(text):
            if _weekday_mask(m['days'] or m['suffix'] or '')==days:
                return m
        return None
    old, new = endpoint(ja), endpoint(original)
    if not old or not new or not all(re.fullmatch(r'\d{1,2}:\d{2}', m['closing']) for m in (old,new)):
        return result
    corrected = ja[:old.start('closing')]+new['closing']+ja[old.end('closing'):]
    _, checked = _split_schedule(corrected)
    if not checked or _readings(checked)!=_readings(left):
        return result
    labels='·'.join(day for index,day in enumerate('월화수목금토일') if days & (1<<index))
    minutes=abs(60*(a[3][0]-b[3][0])+a[3][1]-b[3][1])
    return {**result,'patch':dict(field='contentJa',before=ja,after=corrected,korean=ko,quote=original,
                                   reason=f'{labels} 종료 시각이 {minutes}분 다릅니다.')}


def combine_findings(diagnostics, editorial, content=None):
    """A second suggestion must not override a source-checked or unresolved clock."""
    def overlaps_clock(row, diagnostic):
        if row['field'] != 'contentJa' or diagnostic['detail']['rule'] != 'dated_schedule_clock':
            return False
        patch = diagnostic.get('patch')
        before, after = row['before'], row['after']
        if patch and before and patch['before'].count(before) == 1:
            if patch['before'].replace(before, after, 1) == patch['after']:
                return True
        if not content or not before or not after:
            return False
        # Only suppress competing edits to clock-bearing text in the same diagnosed line.
        clocks = r'\d{1,2}\s*[:시時]\s*\d{1,2}|\d{1,2}\s*時'
        if re.findall(clocks, before) == re.findall(clocks, after):
            return False
        text = content['contentJa']
        start = text.find(before)
        if start < 0:
            return False
        first = text.count('\n', 0, start) + 1
        last = first + before.count('\n')
        lines = diagnostic.get('possibleLines') or [diagnostic.get('anchor', {}).get('line')]
        return any(line and first <= line <= last for line in lines)

    return diagnostics + [row for row in editorial
                          if not any(overlaps_clock(row, d) for d in diagnostics)]
