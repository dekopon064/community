"""Source-backed Seoul condition projection; never mutates stored facts.

Legacy conditions are keyword-selected lines, not complete eligibility rules.
Only uniquely located continuations and whole, bounded equivalences are used.
Unknown qualifiers remain visible rather than being guessed or discarded.
"""
import re

from ingest.body_markdown import inline_text, read_body
from ingest.seoul_condition_layout import display_text, project_layout, layout_role, condition_signature, parking_signature
from ingest.seoul_condition_layout import cancellation_covers, cancellation_steps


def plain(value):
    return display_text(value)


def key(value):
    return re.sub(r'\s+', '', plain(value)).rstrip('.。')


_BOUNDARY = re.compile(r'^\s*(?:[-*+○❍●☞▹▶■□]|\d+[.)]|\[|\||https?://)')
_HEADING = re.compile(r'^(?:교육대상|교육장 규정 및 신청시 주의사항)$')
_CONTINUATION = re.compile(r'(?:\s후|분들은|경우에는|경우에|경우)\s*$')


def projected_conditions(facts):
    """Repair legacy slices from current description only, not old observations.

    Duplicate source occurrences are ambiguous. A marked next item, heading,
    table, blank paragraph, URL or independently labelled field is a boundary.
    """
    lines = facts['description'].splitlines()
    result = []
    consumed = set()
    for value in dict.fromkeys(facts['conditions']):
        if key(value) in consumed:
            continue
        matches = [i for i, line in enumerate(lines) if key(line) == key(value)]
        text = plain(value)
        # A detached predicate carries no eligibility role. Recover only a
        # unique adjacent conditional clause from this revision.
        if re.fullmatch(r'(?:제외|면제|허용|거절)\s*(?:해\s*드립|합|됩)니다[.!]?', text):
            ending = re.escape(text.rstrip('.!'))
            tails = [m[1] for line in lines if (m := re.fullmatch(
                r'([^.!?。\n]{2,180})\s+' + ending + r'[.!]?', plain(line)))]
            if len(matches)+len(tails) != 1:
                continue
            prefix = tails[0].strip() if tails else plain(lines[matches[0]-1]) if matches[0] else ''
            if not re.search(r'(?:시면|경우|때에는|신청하면)$', prefix) or re.search(r'https?://|\||[<>]',prefix):
                continue
            text = prefix + ' ' + text
        if len(matches) == 1:
            index = matches[0]
            if _HEADING.fullmatch(text) and index + 1 < len(lines) and lines[index + 1].strip():
                continue  # Empty source label, never an operator's qualified rule.
            for following in lines[index + 1:index + 4]:
                if not _CONTINUATION.search(text):
                    break
                if (not following.strip() or _BOUNDARY.match(following)
                        or re.match(r'^[^:：]{1,30}[:：]', following.strip())
                        or _HEADING.fullmatch(plain(following))):
                    break
                text += ' ' + following.strip()
                consumed.add(key(following))
        # Explicitly conjoined capacity and application deadline, not an
        # arbitrary comma split. Preserve both numbers and obligation.
        compound = re.fullmatch(r'교육장\s*신청\s*인원은\s*최대\s*(\d+)명\s*제한이며,\s*'
                                r'반드시\s*교육희망일\s*(\d+)일\s*전에\s*교육\s*신청을\s*해야\s*함', text)
        # Keep the source bullet for contextual route identification, unless
        # this is a newly joined continuation rather than a single source row.
        values = ([f'정원: 최대 {compound[1]}명', f'신청 방법: 교육희망일 {compound[2]}일 전까지 신청해야 합니다.']
                  if compound else project_layout(value if text == plain(value) else text, lines))
        for projected in values:
            if projected not in result:
                result.append(projected)
    return result


def additional_role(text):
    """Positive contextual labels only; participant restrictions still win."""
    text = plain(text)
    role = layout_role(text)
    if role:
        return role
    if re.search(r'촬영.*(?:제외|거부|원하지)|(?:재료|재료비품).*(?:반출|소장)', text):
        return 'activity'
    if (re.match(r'^(?:신청|예약|접수|체험비|수강료)[^,.\n]{0,50}(?:입금|납부)',text)
            and not re.search(r'불가|제한|자격|대상자|가능자|보호자|동반|거주|국적|학년|\d+\s*세', text)):
        return 'booking'
    if re.match(r'교육\s*신청\s*가능\s*(?:요일|시간)\s*[:：]', text):
        return 'schedule'
    if re.match(r'교육희망일에\s*신청인원', text):
        return 'schedule'
    # An age/residence/language/guardian restriction is not a booking procedure.
    if re.search(r'보호자|동반|거주|국적|비자|학년|연령|\d+\s*세|가능자|소지자', text):
        return None
    if (re.match(r'(?:교육신청은|달력에\s*신청|.*홈페이지\s*[-–])', text)
            or re.match(r'(?:반드시\s*)?사전\s*예약\s*(?:및|·)', text)
            or re.match(r'(?:\d+\s*명\s*이상의?\s*)?단체(?:교육\s*)?신청', text)
            or re.match(r'(?:당일\s*)?명단\s*변경', text)
            or re.match(r'교육장\s*신청\s*인원', text)
            or re.match(r'교육희망일에\s*신청인원', text)):
        return 'booking'
    return None


def _sentences(body):
    """No splitting decimal numbers, addresses, table cells or continuations."""
    for line in body.splitlines():
        if '|' in line or line[:1].isspace():
            continue
        yield from (plain(s) for s in re.split(r'(?<=[.!?。])\s+', line.rstrip('\\').strip()) if s.strip())


def reservation_clauses(value):
    """Fully understood booking statements only. Each clause can stand alone."""
    text = key(re.sub(r'^예약 절차\s*[:：]\s*', '', plain(value)))
    free = '참가비는 무료입니다.'
    advance = '사전 예약제로 진행합니다.'
    order = '선착순으로 모집합니다.'
    onsite = '현장 접수는 받지 않습니다.'

    def limits(sessions, people):
        return (f'최대 {sessions}개 회차를 예약할 수 있습니다.', f'신청당 최대 {people}명까지 예약할 수 있습니다.')

    match = re.fullmatch(r'참가비[:：]무료\(최대(\d+)회차예약가능/1회에(\d+)(?:명|인)까지신청가능\)', text)
    if match:
        return (free, *limits(*match.groups()))
    match = re.fullmatch(r'(선착순사전예약(?:제로|으로))?최대(\d+)(?:개)?회차,'
                         r'(?:신청당|1회신청에)(\d+)(?:명|인)까지예약할수'
                         r'(?:있습니다|있으며,?(현장접수는(?:받지않습니다|없습니다)))', text)
    if match:
        clauses = limits(match[2], match[3])
        if match[1]:
            clauses = (order, advance, *clauses)
        if match[4]:
            clauses += (onsite,)
        return clauses
    match = re.fullmatch(r'(?:1회신청시,?|신청당)최대(\d+)(?:인|명)까지예약할수있습니다', text)
    if match:
        return (f'신청당 최대 {match[1]}명까지 예약할 수 있습니다.',)
    match = re.fullmatch(r'최대(\d+)개회차를예약할수있습니다', text)
    if match:
        return (f'최대 {match[1]}개 회차를 예약할 수 있습니다.',)
    if re.fullmatch(r'(?:본행사는)?(?:원활한운영과사전준비를위해)?사전신청제로진행되며,?현장접수는받지않습니다', text):
        return (advance, onsite)
    if text == '선착순사전예약제입니다':
        return (order, advance)
    if text in ('현장접수는불가합니다', '현장접수는없습니다'):
        return (onsite,)
    for clause in (free, advance, order, onsite):
        if text == key(clause):
            return (clause,)
    if condition_signature(value) == ('photo_consent',):
        return ('신청하면 행사 중 사진 촬영에 동의한 것으로 봅니다.',)
    return ()


def reservation_evidence(method, reviewed_main):
    # A group-specific limit or a following exception is not a general rule.
    if re.search(r'단,|다만|예외|에\s*한해|에만\s*해당|(?:개인|단체|가족)\s*(?:예약|신청)'
                 r'|(?:한정|전용|대상자|대상|경우)\s*$|[:：]\s*$|^\s*\[[^]]+\]\s*$',
                 inline_text(method), re.MULTILINE):
        return set()
    proof = {clause for sentence in _sentences(method) for clause in reservation_clauses(sentence)}
    if any(key(line) == '비용:무료' for line in reviewed_main.splitlines()):
        proof.add('참가비는 무료입니다.')
    return proof


def _advice_signature(text):
    # Whole simple clauses. Extra qualifications/negation prevent a match.
    text = key(text)
    if re.fullmatch(r'(?:반드시)?사전예약(?:및|·)문의후(?:교육)?신청(?:바랍니다|하세요)', text):
        return ('advance_reservation_inquiry',)
    m = re.fullmatch(r'(?:달력의)?(?:교육신청은)?(?:하얀색으로떠있는|흰색)날짜만신청가능(?:합니다)?', text)
    if m:
        return ('white_calendar_dates',)
    m = re.fullmatch(r'(?:변경된?명단은)?교육(?:시작)?일(\d+)일전까지(?:변경된?명단을)?'
                     r'(?:이메일|메일)(?:로)?(?:제출해야하며|보내주시면됩니다)', text)
    if m:
        return ('changed_roster_days', int(m[1]))
    text = re.sub(r'^(?:신청방법|예약절차|신청안내)[:：]', '', text)
    m = re.fullmatch(r'(?:선착순사전예약이며)?교육희망일(\d+)일전까지신청(?:해야합니다|해야함)', text)
    if m:
        return ('application_days', int(m[1]))
    m = re.fullmatch(r'당일명단변경은절대로불가능하며명단이바뀔시단체교육시작일(\d+)일전까지'
                     r'변경된명단을메일로보내주시면됩니다', text)
    if not m:
        m = re.fullmatch(r'변경명단은교육시작일(\d+)일전까지이메일로제출해야하며당일변경은불가합니다', text)
    if m:
        return ('roster_change_and_same_day_denied', int(m[1]))
    m = re.fullmatch(r'(\d+)명이상의단체교육신청은반드시교육장\(☎?([\d-]+)\)으로별도로전화후예약가능', text)
    if m:
        return ('group_phone', int(m[1]), m[2])
    # This complete positive clause can carry a following roster instruction;
    # that additional instruction is retained verbatim in generated prose.
    m = re.fullmatch(r'(\d+)명이상단체는([\d-]+)로사전전화하여교육일을협의한뒤,'
                     r'이름·생년월일·성별·휴대폰번호명단을([^\s]+@[^\s]+)로보내야합니다', text)
    if m:
        return ('group_phone_roster', int(m[1]), m[2], m[3])
    m = re.fullmatch(r'단체신청시신청자의이름,생년월일,성별,휴대폰번호를적어'
                     r'([^\s]+@[^\s]+)로보내주시기바랍니다', text)
    if m:
        return ('group_roster', m[1])
    m = re.fullmatch(r'달력에신청가능하신날짜가보이지않으시는분들은(.+?)홈페이지-'
                     r'(.+?)탭을클릭하여링크로넘어와야날짜확인이가능합니다', text)
    if m:
        return ('calendar_entry', m[1], m[2])
    m = re.fullmatch(r'날짜가보이지않으면(.+?)홈페이지의[‘\'「](.+?)[’\'」]탭을통해접속하세요', text)
    if m:
        return ('calendar_entry', m[1], m[2])
    m = re.fullmatch(r'교육희망일에신청인원이(\d+)명이하의경우교육장운영상교육진행이어려우며'
                     r'교육진행불가시전날개별연락후다른교육일정안내', text)
    if m:
        return ('low_enrollment_notice', int(m[1]))
    m = re.fullmatch(r'(?:\d+명이상이면교육확정으로안내되지만,)?신청자가(\d+)명이하이면진행이어려울수있습니다\.'
                     r'진행불가시전날개별연락하여다른일정을안내합니다', text)
    if m:
        return ('low_enrollment_notice', int(m[1]))
    return None


def covered_condition(value, body):
    """Exact whole statement or explicitly recognized complete equivalent only.

    No substring/number-bag coverage: '필수' is not covered by '필수 아님'.
    Safe uncertainty costs an extra note, never a silently lost condition.
    """
    source = key(value)
    signature = _advice_signature(value) or condition_signature(value) or parking_signature(value)
    # A following exception changes applicability. Don't use isolated prose to
    # erase the source in that case, even when an earlier sentence is identical.
    if re.search(r'단,|다만|예외|에 한해|에만 해당', body):
        return False
    sentences = list(_sentences(body))
    # Compare the whole opt-out, including its advance-notice requirement.
    # A bare "촬영" refers to photos only under an explicit photo statement.
    opt_out = r'촬영을?원하지않(?:는경우|으면|으시면)(?:사전에|미리)(?:말씀해|알려)'
    if re.fullmatch(r'(?:사진)?'+opt_out+r'주시면(?:촬영대상에서)?제외해드립니다', source):
        for i, sentence in enumerate(sentences):
            notice = key(sentence)
            photo_context = i > 0 and '사진' in sentences[i-1] and '촬영' in sentences[i-1] and '영상' not in sentences[i-1]
            if re.fullmatch(r'(?:사진)?'+opt_out+r'주세요', notice) and (notice.startswith('사진') or photo_context):
                return True
    # A prohibition can also be an independent first clause of a longer
    # instruction. Keep the entire generated sentence including its other rules.
    if signature == ('no_recording',):
        for sentence in sentences:
            ban = re.fullmatch(r'(?:전시\s*)?해설(?:의|은)?\s*녹취(?:는|가)?\s*'
                               r'(?:불가하며|할\s*수\s*없으며)\s*,\s*(.+)', sentence)
            if (ban and re.match(r'직원\s*안내에\s*협조|전시관\s*내\s*음식물\s*섭취', ban[1])
                    and not re.search(r'예외|허용|허가|제외|한해|녹취|녹음|경우|가능', ban[1])):
                return True
    for sentence in [*sentences, *(a + ' ' + b for a, b in zip(sentences, sentences[1:]))]:
        sentence = re.sub(r'^(?:참가 조건|예약 절차|신청 안내)\s*[:：]\s*', '', sentence)
        if source == key(sentence):
            return True
        if signature is not None:
            proof = _advice_signature(sentence) or condition_signature(sentence) or parking_signature(sentence)
            if signature == proof:
                return True
            if proof and proof[0] == 'group_phone_roster':
                if signature == ('group_phone', proof[1], proof[2]) or signature == ('group_roster', proof[3]):
                    return True
    return False


def weekly_covered(value, body):
    """Exact weekday-to-clock mapping in a two-column table, not number sets."""
    text = key(value)
    heading = re.fullmatch(r'교육신청가능(요일|시간)[:：](.+)', text)
    if not heading:
        return False
    tables = [table for table in read_body(body).tables if tuple(table.headers) == ('요일', '시간')]
    if len(tables) != 1:
        return False
    days_pattern = r'[월화수목금토일](?:요일)?(?:[,·][월화수목금토일](?:요일)?)*'
    def days(text):
        return set(re.findall(r'[월화수목금토일]', text.replace('요일', ''))) if re.fullmatch(days_pattern, text) else None
    actual = {}
    for day_text, clock_text in tables[0].rows:
        names = days(key(day_text))
        clocks = re.fullmatch(r'(\d{1,2}):([0-5]\d)[~～](\d{1,2}):([0-5]\d)', key(clock_text))
        if not names or not clocks or names & actual.keys():
            return False
        pair = tuple(map(int, clocks.groups()))
        if pair[0] > 23 or pair[2] > 23:
            return False
        actual.update(dict.fromkeys(names, pair))
    remaining = heading[2]
    if heading[1] == '요일':
        holiday = remaining.startswith('(공휴일제외)')
        if holiday:
            remaining = remaining[len('(공휴일제외)'):]
        return days(remaining) == set(actual) and (not holiday or
            any(key(s) == '공휴일을제외한일정입니다' for s in _sentences(body)))
    expected = {}
    for part in remaining.split('/'):
        m = re.fullmatch(r'('+days_pattern+r')(오전|오후)?(\d{1,2}):([0-5]\d)[~～](\d{1,2}):([0-5]\d)', part)
        if not m:
            return False
        names = days(m[1])
        if names & expected.keys():
            return False
        start_h, start_m, end_h, end_m = map(int, m.groups()[2:])
        if m[2] == '오후':
            start_h += 12 if start_h < 12 else 0
            end_h += 12 if end_h < 12 else 0
        elif m[2] == '오전':
            start_h = 0 if start_h == 12 else start_h
            end_h = 0 if end_h == 12 else end_h
        expected.update(dict.fromkeys(names, (start_h, start_m, end_h, end_m)))
    return bool(expected) and expected == actual


def clean_projected_duplicates(content, sections, facts):
    """Remove old canonical copies, then preserve one correctly placed copy.

    Legacy generated input is supported for local reassembly, not bulk editing.
    Only exact canonical rows from these current facts qualify for relocation.
    """
    from ingest.seoul_fact_roles import public_roles, optional_section, viewing_hours, is_booking_capacity
    from ingest.ai_worker import KO_SECTION_HEADERS
    roles = public_roles(facts)
    garden_windows = {key(re.split(r'[:：]', row, maxsplit=1)[1]) for row, _ in viewing_hours(facts['description'])
                      if re.match(r'^정원\s*[:：]', row)}
    destinations = {key(v): header
                    for role, header in (('activity', '[주요 내용]'), ('booking', '[신청 방법]'),
                                         ('schedule', '[일정 안내]'))
                    for v in roles[role] if role != 'schedule' or additional_role(v) == 'schedule'}
    destinations.update({key(v): '[신청 방법]' if is_booking_capacity(v) else '[대상]' for v in roles['capacity']})
    # On reassembly, regenerate partial booking rows from the current facts too.
    booking_rows = {'- **예약 절차:** ' + clause for v in roles['booking'] for clause in reservation_clauses(v)}
    cancellations = [v for v in roles['booking'] if cancellation_steps(v)]
    originals = {key(v) for v in facts['conditions']}
    originals.update(key(v) for values in roles.values() for v in values if additional_role(v))
    old_keys = {key(v) for v in facts['conditions']}
    originals.update(key(v) for v in projected_conditions(facts) if key(v) not in old_keys)
    if not originals and not garden_windows:
        return content, sections
    lines = []
    current = None
    source_lines = content.splitlines()
    attached = set()
    for index, line in enumerate(source_lines):
        if line.strip() in KO_SECTION_HEADERS:
            current = line.strip()
        match = re.fullmatch(r'\s*- \*\*(?:참가 조건|예약 절차|신청 안내|진행 일정|이용 안내):\*\*\s*(.+)', line)
        continuation = index + 1 < len(source_lines) and source_lines[index + 1][:1].isspace() and source_lines[index + 1].strip()
        if match and continuation:
            attached.add(key(match[1]))
        # An old summary can already call the garden's clock range a headcount.
        # Drop that erroneous label only when the same complete window is in
        # the confirmed viewing-hours block, which supplies the correct row.
        cap = re.fullmatch(r'모집\s*인원\s*[:：]\s*(.+)', plain(line))
        if (current in ('[대상]', '[일정 안내]', '[주요 내용]', '[신청 방법]')
                and cap and key(cap[1]) in garden_windows and not continuation
                and not line[:1].isspace()):
            continue
        if (current in ('[대상]', '[주요 내용]', '[일정 안내]', '[신청 방법]')
                and not line[:1].isspace() and '|' not in line and not continuation):
            destination = destinations.get(key(line.rstrip('\\')))
            if destination and destination != current:
                continue  # The complete source row is already routed below.
        if current == '[신청 방법]' and not continuation and line in booking_rows:
            continue
        if (current in ('[대상]', '[신청 방법]') and line.strip() and not continuation
                and not line[:1].isspace() and '|' not in line
                and any(cancellation_covers(v, line) and
                        (current == '[대상]' or line.startswith('- **취소 방법:** ')
                         or not cancellation_covers(line, v)) for v in cancellations)):
            continue
        if current != '[한 줄 요약]' and match and key(match[1]) in originals and not continuation:
            continue
        lines.append(line)
    content = '\n'.join(lines)
    result = dict(sections)
    # Same complete statement in its destination is sufficient, never unrelated
    # sentences spread across the document or the canonical row itself.
    for header in ('[대상]', '[일정 안내]', '[주요 내용]', '[신청 방법]'):
        proof = optional_section(content, header)
        kept = []
        for line in result[header].splitlines():
            match = re.fullmatch(r'- \*\*(?:참가 조건|예약 절차|신청 안내|진행 일정|이용 안내):\*\*\s*(.+)', line)
            # Schedule extraction can supply the same source record as an
            # ordinary bullet. Deduplicate the whole row, never table cells.
            value = match[1] if match else plain(line)
            if (not line[:1].isspace() and '|' not in line and key(value) in originals and key(value) not in attached
                    and (covered_condition(value, proof) or weekly_covered(value, proof))):
                continue
            kept.append(line)
            # Identical complete source rows may be supplied by both the
            # schedule extractor and the condition roles. Retain one copy.
            if key(value) in originals:
                proof += '\n' + value
        result[header] = '\n'.join(kept)
    # Remove only the separately represented, fully matched parenthetical age
    # rule; the API audience list itself is still displayed and stored intact.
    target = re.fullmatch(r'(.+)\(실습 교육 특성상 초등학생의 경우 고학년이상만 접수가능합니다\.\)', facts['target_raw'])
    proof = optional_section(content, '[대상]')
    if target and any(key(s) == '초등학생은고학년이상만접수가능합니다' for s in _sentences(proof)):
        result['[대상]'] = result['[대상]'].replace('- **대상:** ' + facts['target_raw'], '- **대상:** ' + target[1])
    return content, result
