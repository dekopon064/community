"""Public editorial evidence from the immutable generation claim."""
import re

FESTIVAL_SCHEDULE_RULES = ' confirmedFestivalSchedule의 overall은 전체 행사, sessions는 각 활동의 일정입니다. 세부 회차를 전체 시간으로 바꾸지 마세요. 예약 미기재는 한·일 모두 생략하고, 활동별 예약 조건을 입장 전체로 넓히지 마세요. 충돌한 시각은 confirmedFestivalFacts의 해당 활동 확정값만 사용하세요. 종료 시각 생략은 해당 활동의 시작 시각만 안내한다는 뜻입니다. 생략한 시각과 지난 회차의 서로 다른 시각은 한·일 모두 복원하지 마세요.'


def source_evidence(context):
    captured = context.get('editorialEvidence') or {}
    tables = captured.get('tables') or []
    structured = []
    for table in tables:
        if not isinstance(table, list) or not table:
            continue
        # Preserve physical cells and spans. A merged entry is one session.
        occupied = {}
        cells = []
        for row_index, row in enumerate(table):
            if not isinstance(row, list):
                break
            column = 0
            for cell in row:
                while occupied.get(column, 0) > row_index:
                    column += 1
                if not isinstance(cell, dict) or cell.get('nested_tables'):
                    break
                height, width = cell.get('rowspan', 1), cell.get('colspan', 1)
                if not (isinstance(cell.get('text'), str) and type(height) is int and type(width) is int
                        and 1 <= height <= len(table) - row_index and 1 <= width <= 100
                        and column + width <= 100 and not any(occupied.get(i, 0) > row_index for i in range(column, column + width))):
                    break
                cells.append(dict(row=row_index + 1, column=column + 1, rowspan=height, colspan=width,
                                  header=cell.get('header') is True, text=cell['text']))
                for i in range(column, column + width):
                    occupied[i] = row_index + height
                column += width
            else:
                continue
            break
        else:
            if cells:
                structured.append(cells)
    # Older portal tables have only text; preserve the row boundaries without
    # claiming that missing spans or the weekdays of short rows are known.
    text_rows = [table for table in tables if isinstance(table, list) and table
                 and all(isinstance(row, list) and all(isinstance(v, str) for v in row) for row in table)]
    return dict(cellTables=structured, textTables=text_rows, officialFields=captured.get('officialFields') or [],
                incomplete=bool(captured.get('incomplete') or len(structured)+len(text_rows)!=len(tables)))


def supplement_reservation_venue(body, context):
    """Use the booking facility only as a fallback, never override an operator's location."""
    from ingest.myseoul_content import merge_reviewed_sections
    from ingest.body_markdown import format_reviewed_block
    from ingest.seoul_evidence import variable_venue, matching_place, activity_locations
    native = (context.get('nativeConfirmedFacts') or {}).get('programFacts') or context['facts']
    mode = context['facts'].get('delivery') or native.get('delivery_mode')
    if mode == 'offline' and len(native.get('activity_evidence', [])) == 1:
        from ingest.location_evidence import meeting_places
        meetings = set(meeting_places(native.get('description', '')))
        if len(meetings) == 1:
            meeting = meetings.pop()
            if (meeting not in body and not variable_venue(native['description'])
                    and not re.search(r'https?://|[<>|]|문의|미정|추후|코스별|회차별', meeting)
                    and len(meeting) <= 150):
                body = merge_reviewed_sections(body, {'[주요 내용]':format_reviewed_block('집결 장소: '+meeting)})
    if mode != 'offline' or native.get('activity_evidence') or native.get('meeting_evidence'):
        return body
    filters = context.get('filters') or (context.get('filterContext') or {}).get('data', {})
    places = ((filters.get('location') or {}).get('value') or {}).get('venues',[])
    if len(places)>1 or any(v.get('facility') or v.get('address') for v in places):
        return body
    description = native.get('description') or ''
    if variable_venue(description) or activity_locations(description):
        return body
    if re.search(r'(?:장소|집결|교육장|공연장|행사장|모이는 곳)\s*[:：]', body + '\n' + native.get('description','')):
        return body
    values = {e['value'].strip() for e in source_evidence(context)['officialFields']
              if isinstance(e,dict) and e.get('field')=='venue' and e.get('origin') in ('header','structured') and isinstance(e.get('value'),str)}
    if len(values)!=1:
        return body
    value = values.pop()
    # A provider facility mentioned only as an office, contact or meeting point
    # does not establish where the activity takes place.
    if any(value in line and re.search(r'문의|주최|기관\s*주소|집결|집합|거주', line)
           for line in description.splitlines()):
        return body
    if (not matching_place(value,(value,)) or variable_venue(value) or len(value)>150 or re.search(r'[\r\n<>\[\]|*]|https?://|문의|주최|거주|온라인|미정|별도\s*안내|추후|홈페이지',value)
            or value in body or value in context.get('title','')):
        return body
    return merge_reviewed_sections(body, {'[주요 내용]':format_reviewed_block('장소: '+value)})


def official_visitor_rows(context):
    """Only labelled, unambiguous values; exclude contacts, posters and prose."""
    from ingest.body_markdown import format_reviewed_block
    fields = source_evidence(context)['officialFields']
    labels = {'venue': ('[주요 내용]', '관람 장소'), 'fee': ('[주요 내용]', '이용 요금'), 'audience': ('[대상]', '참여 대상'),
              'target': ('[대상]', '참여 대상'), 'age': ('[대상]', '연령 조건'),
              'admission': ('[주요 내용]', '입장료'), 'materials': ('[주요 내용]', '재료비'), 'tuition': ('[주요 내용]', '수강료')}
    native = (context.get('nativeConfirmedFacts') or {}).get('programFacts') or {}
    reviewed = context.get('portalReviewedFacts') or {}
    # Typed reviewer decisions take precedence over source headers.
    location=((context.get('filters') or {}).get('location') or {}).get('value') or {}
    facilities=[v.get('facility') for v in location.get('venues',[]) if isinstance(v,dict)]
    if facilities and all(isinstance(v,str) and v.strip() for v in facilities) and context['facts'].get('delivery')!='online':
        value=' / '.join(dict.fromkeys(facilities))
        yield '[주요 내용]',value,format_reviewed_block('관람 장소: '+value)
    for field, (section, label) in labels.items():
        values = {e['value'].strip() for e in fields if isinstance(e, dict) and e.get('origin') in ('header','structured')
                  and e.get('field') == field and isinstance(e.get('value'), str) and e['value'].strip()}
        if len(values) != 1 or any(field in key for key in reviewed):
            continue
        if field == 'venue' and (any(facilities) or native.get('venue') or context['facts'].get('delivery') == 'online'):
            continue
        if field in ('fee','materials','admission','tuition') and (native.get('fees') or native.get('fee_amounts')):
            continue
        if field == 'age' and native.get('age'):
            continue
        if field in ('audience','target') and (native.get('target') or native.get('target_raw')):
            continue
        value = values.pop()
        if len(value) > 350 or re.search(r'[<>\r\n]|https?://', value):
            continue
        from ingest.portal_event_copy import is_event, general_audience
        if is_event(context):
            if field in ('audience','target') and general_audience(value):
                continue
            if field == 'fee' and value == '무료':
                label = '행사 기본요금'
            yield section, value, f'- **{label}:** {value}'
        else:
            yield section, value, format_reviewed_block(label + ': ' + value)

# Only closed weekday labels establish a table comparison. A label with a
# holiday exception, an activity name or a condition needs that extra scope.
_WEEKDAYS = dict(zip('月火水木金土日','월화수목금토일'))
_CLOCK = r'(?:[01]?\d|2[0-4]):[0-5]\d'


def day_group(label):
    label = label.strip()
    if label in ('평일','平日'):
        return {'평일'}
    if label in ('주말','週末','土日'):
        return {'주말'}
    if re.fullmatch(r'주말\s*(?:및|[·∙ㆍ/])\s*공휴일|(?:週末|土日)[・、と]?祝日|土日祝',label):
        return {'주말','공휴일'}
    if match := re.fullmatch(r'([월화수목금토일])요일',label):
        return {match[1]}
    if match := re.fullmatch(r'([月火水木金土日])曜日',label):
        return {_WEEKDAYS[match[1]]}
    return set()


def clock_assertion(excerpt):
    match = re.fullmatch(r'([^:：\d]+?)[\s:：]*('+_CLOCK+r'(?:\s*[·・、,]\s*'+_CLOCK+r')*)[.。]?',excerpt.strip())
    return (day_group(match[1]),set(re.findall(_CLOCK,match[2]))) if match else (set(),set())


def schedule_assignment(row, reference):
    """Check an explicit clock/weekday attribution within one identifiable table."""
    days, clocks = clock_assertion(row['before'])
    if not days or not clocks:
        return 'unknown'
    tables = reference.get('sourceEvidence', {})
    structured = tables.get('cellTables', [])
    # Independently confirmed text can supply a missing column relationship.
    quoted_days, quoted_clocks = clock_assertion(row['quote'])
    # A quote copied out of a flattened table cannot prove its own weekday.
    # A separate confirmed, scoped session line can establish the relationship.
    sessions=reference.get('sessionEvidence') or []
    if isinstance(sessions,str):
        sessions=sessions.splitlines()
    if (not structured and clocks <= quoted_clocks and quoted_days
            and any(isinstance(line,str) and row['quote']==line.strip() for line in sessions)):
        return 'same' if days <= quoted_days else 'different'
    if len(structured)!=1 or tables.get('textTables') or tables.get('incomplete'):
        return 'unknown'
    cells, = structured
    headings = [c for c in cells if c['row']==1]
    if not headings or any(not day_group(h['text']) for h in headings):
        return 'unknown'
    assignments = {clock:set() for clock in clocks}
    for cell in cells:
        clock=cell['text'].strip()
        if clock not in clocks:
            continue
        owners = [h for h in headings if h['column'] <= cell['column']
                  and h['column']+h['colspan'] >= cell['column']+cell['colspan']]
        if len(owners)!=1:
            return 'unknown'
        assignments[clock].update(day_group(owners[0]['text']))
    if not all(assignments.values()):
        return 'unknown'
    return 'same' if all(days<=owners for owners in assignments.values()) else 'different'
