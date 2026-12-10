"""Presentation of version-bound Seoul booking facts for a new candidate."""
import re
from datetime import date

from ingest.seoul_content import PAIRS, public_date
from ingest.seoul_evidence import activity_locations, label_match, matching_place, period_proof, variable_venue, venue_heading

_PERIOD_LABELS = ('운영기간', '진행기간', '개최기간', '개최일', '운영일', '행사일', '운영일시', '행사일시', '일시')
_MIDNIGHT = re.compile(r'자정|(?:밤|오전)\s*12\s*(?:시|[:：]\s*00)|(?<![\d:])(?:0{1,2}|24)\s*(?:[:：]\s*00(?!\d)|시(?!간))|다음\s*날|익일')
_DATE = re.compile(r'(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?:\s*일|\.)?(?:\s*\([월화수목금토일](?:요일)?\))?')


def _date_only_bounds(description, days, zero_length):
    """Require a scoped date statement. An operation clock always wins."""
    supported = False
    for line in description.splitlines():
        if label_match(line, ('신청기간', '접수기간', '신청마감', '접수마감')):
            continue
        if _MIDNIGHT.search(line):
            return False
        row = label_match(line, _PERIOD_LABELS)
        if not row:
            continue
        value = row[1]
        single = _DATE.fullmatch(value)
        if single:
            try:
                day = date(*map(int, single.groups())).isoformat()
            except ValueError:
                continue
            supported |= days == (day, day)
        else:
            bounds, clocks, issue = period_proof(value, 'SVCOPN')
            if not issue and bounds == days and clocks == (None, None):
                supported = True
            # A dated daytime session also proves that a zero-length, single-day
            # provider period cannot be its actual opening and closing instants.
            elif zero_length and row[0].endswith('일시'):
                from ingest.seoul_calendar_sessions import record_calendar_sessions
                records = record_calendar_sessions(value)
                if len(records) == 1:
                    stamp, times = records[0]
                    day = date.fromisoformat(days[0])
                    supported |= (stamp[1:] == (day.month, day.day) and bool(times)
                                  and all(t[1:3] != (0, 0) for t in times))
    return supported


def _public_periods(facts, source):
    periods = facts['periods']
    bounds = PAIRS['operation']
    if not source:
        return periods
    labels = tuple(public_date(periods[k]) for k in bounds)
    dates = tuple(label.split()[0] for label in labels)
    zero_length = labels[0] == labels[1] and labels[0].endswith(' 00:00')
    if not _date_only_bounds(facts['description'], dates, zero_length):
        return periods
    result = dict(periods)
    for k, day in zip(bounds, dates):
        endpoint = periods[k]
        if source.get(k) == endpoint and public_date(endpoint) == day + ' 00:00':
            result[k] = {**endpoint, 'raw': day, 'precision': 'day', 'value': day}
    return result


def _public_locations(facts, context):
    stored = facts['activity_evidence']
    retained = [v for v in stored if not venue_heading(v)]
    if retained or facts['delivery_mode'] == 'online':
        return retained
    filters = context.get('filters') or (context.get('filterContext') or {}).get('data', {})
    venues = ((filters.get('location') or {}).get('value') or {}).get('venues', [])
    selected = [v.get('facility') or v.get('address') for v in venues]
    if selected and all(selected):
        return list(dict.fromkeys(selected))
    if any(selected) or len(venues) > 1:
        return retained
    description = facts['description']
    if variable_venue(description):
        return retained
    from ingest.editorial_evidence import source_evidence
    facilities = {v['value'].strip() for v in source_evidence(context)['officialFields']
                  if isinstance(v, dict) and v.get('field') == 'venue' and v.get('origin') in ('header','structured')
                  and isinstance(v.get('value'), str)}
    actual = activity_locations(description)
    if (len(facilities) == 1 and matching_place(next(iter(facilities)), actual)
            and all(not re.search(r'문의|주최|기관\s*주소|https?://', v) for v in actual)):
        return list(actual)
    return retained


def public_generation_context(context):
    """Project after claim validation. Never change the decision, dates or saved revision."""
    native = context.get('nativeConfirmedFacts')
    facts = native.get('programFacts') if native else context.get('facts')
    if (context.get('source') != 'seoul_reservation' or not facts
            or facts.get('schema_version') != 'program-scope-v1-local'):
        return context
    projected = {**facts, 'periods':_public_periods(facts, context.get('reservationSourcePeriods')),
                 'activity_evidence':_public_locations(facts, context)}
    if projected == facts:
        return context
    if native:
        return {**context, 'nativeConfirmedFacts':{**native,'programFacts':projected}}
    return {**context, 'facts':projected}
