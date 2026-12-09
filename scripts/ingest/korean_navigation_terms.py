"""Exact Korean UI/search literals in Japanese application guidance only.

No inferred proper-name exception: literals must be quoted in the Korean
instructions with an explicit search/selection role and quoted again in a
Japanese instruction. This module never changes stored text.
"""
import re

HANGUL = re.compile(r'[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]')
_QUOTED = re.compile(r'‘([^’\n]{1,80})’|「([^」\n]{1,80})」|"([^"\n]{1,80})"|\x27([^\x27\n]{1,80})\x27')
_SECTION = re.compile(r'^\s*\[[^\]\n]+\]\s*$')
_KO_AFTER = re.compile(r'^\s*(?:에서\s*(?:예약|신청)(?:을|를)?\s*취소|(?:을|를|으로|로)\s*(?:검색|입력|선택|클릭)|에서\s*[^.!?。\n‘’「」]{0,40}선택|(?:메뉴|탭|버튼|예약\s*항목)(?:에서|으로|을|를|에|\s|$))')
_KO_BEFORE = re.compile(r'(?:검색어|검색\s*입력어|메뉴명|메뉴|탭|버튼|예약\s*항목명|예약\s*항목)\s*[:：]?\s*$')
_JA_AFTER = re.compile(r'^\s*(?:[（(][^()（）\n]{1,80}[）)]\s*)?(?:で\s*(?:予約|申込(?:み)?)を(?:キャンセル|取り消)|(?:を|で|と)\s*(?:検索|入力|選択|クリック)|で[^.!?。\n「」]{0,40}選択|(?:メニュー|タブ|ボタン|予約項目)(?:を|から|で|に|へ|の|\s|$))')
_JA_BEFORE = re.compile(r'(?:検索語|検索キーワード|入力語|メニュー名|メニュー|タブ|ボタン|予約項目名|予約項目)\s*[:：]?\s*$')

# Confirm a complete navigation instruction before allowing labels separated by
# arrows. The unquoted reservation number is an action, never an exempt label.
_KO_PATH = re.compile(
    r'(?:온라인\s*)?(?:예약|신청)(?:\s*취소)?(?:\s*(?:방법|경로|절차))?\s*(?:는|은|[:：])\s*'
    r'LABEL(?:\s*→\s*(?:해당\s*(?:회차\s*)?예약\s*번호(?:\s*클릭)?\s*→\s*)?LABEL)+'
    r'(?:\s*순서로\s*(?:진행|선택|클릭)(?:하세요|합니다|해\s*주세요))?[.!]?')
_JA_PATH = re.compile(
    r'(?:オンライン)?(?:予約|申込)(?:のキャンセル)?(?:方法|手順)?\s*(?:は、?|[:：])\s*'
    r'LABEL(?:\s*→\s*(?:該当(?:する)?回の予約番号(?:をクリック)?\s*→\s*)?LABEL)+'
    r'\s*(?:の順に|を)?(?:選択|クリック)してください。?')


def _in_menu_path(line, matches, pattern):
    if '→' not in line or 'LABEL' in line:
        return False
    skeleton = _QUOTED.sub('LABEL', line.strip().rstrip('\\').rstrip())
    if pattern is _JA_PATH:
        skeleton = re.sub(r'LABEL（[^（）「」\n]{1,80}）', 'LABEL', skeleton)
    return len(matches) >= 2 and pattern.fullmatch(skeleton) is not None


def _eligible_lines(text, headers):
    """With structured bodies, never authorize quotes outside application."""
    lines = text.splitlines(keepends=True)
    structured = any(_SECTION.fullmatch(line.strip()) for line in lines)
    active = not structured
    offset = 0
    for line in lines:
        if _SECTION.fullmatch(line.strip()):
            active = line.strip() in headers
        elif active:
            yield offset, line
        offset += len(line)


def _literals(text, headers, before, after, conjunction, path_pattern):
    for offset, line in _eligible_lines(text, headers):
        # Do not interpret opaque links, code or table cells as UI instructions.
        if '://' in line or '`' in line or '|' in line:
            continue
        matches = list(_QUOTED.finditer(line))
        menu_path = _in_menu_path(line, matches, path_pattern)
        accepted = set()
        for index in range(len(matches) - 1, -1, -1):
            match = matches[index]
            term = next(v for v in match.groups() if v is not None)
            if (HANGUL.search(term) and term == term.strip()
                    and not re.search(r'[<>\[\]{}\\\x00-\x1f]', term)
                    and (menu_path or before.search(line[:match.start()]) or after.match(line[match.end():])
                         or (index + 1 in accepted and re.fullmatch(conjunction,
                             line[match.end():matches[index + 1].start()])))):
                accepted.add(index)
        for index in sorted(accepted):
            match = matches[index]
            yield next(v for v in match.groups() if v is not None), offset + match.start(), offset + match.end()


def navigation_literals(korean):
    return list(_literals(korean, {'[신청 방법]'}, _KO_BEFORE, _KO_AFTER, r'\s*(?:또는|혹은|및|와|과)\s*', _KO_PATH))


_JA_APPLICATION = {'[申請方法]', '[申込方法]'}


def _japanese_literals(text):
    return _literals(text, _JA_APPLICATION, _JA_BEFORE, _JA_AFTER,
                     r'\s*(?:または|もしくは|と|及び|および)\s*', _JA_PATH)


def remaining_hangul_context(text, position):
    """Called only for a span still present after exact navigation literals were masked."""
    sections = {'[要約]': 'summary', '[対象]': 'audience', '[日程案内]': 'schedule',
                '[期間・状況]': 'schedule', '[主な内容]': 'main'}
    offset = 0
    section = 'unknown'
    for line in text.splitlines(keepends=True):
        heading = line.strip()
        if _SECTION.fullmatch(heading):
            section = 'application' if heading in _JA_APPLICATION else sections.get(heading, 'unknown')
        if offset + len(line) > position:
            break
        offset += len(line)
    if section == 'application' and any(start <= position < end for _, start, end in _japanese_literals(text)):
        return 'application_unmatched_literal'
    return section


def checked_navigation_texts(korean, japanese):
    """Return validation-only views and missing exact literals; no rewrites."""
    source = navigation_literals(korean)
    terms = {term for term, _, _ in source}
    target = [entry for entry in _japanese_literals(japanese)
              if entry[0] in terms]
    def mask(text, entries):
        for _, start, end in sorted(entries, key=lambda item: item[1], reverse=True):
            text = text[:start] + (' ' * (end - start)) + text[end:]
        return text
    return mask(korean, source), mask(japanese, target), sorted(terms - {t for t, _, _ in target})
