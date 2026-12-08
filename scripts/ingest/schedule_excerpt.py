"""Bounded verbatim schedule fragments, using a shared positive vocabulary."""
import json
import re
from pathlib import Path

_POLICY = json.loads((Path(__file__).resolve().parents[2] / 'app/lib/pc-worker/schedule-excerpt.json').read_text(encoding='utf-8'))
RULES = frozenset(_POLICY['rules'])
_TOKEN = re.compile(_POLICY['tokens'])
_UNSAFE = re.compile(r'https?://|www\.|@|://|[=?&#_]|(?:password|secret|bearer|token|api.key|pin|전화|연락처|비밀번호|인증|암호|パスワード|電話)|\d{5}|\d{2,4}[- ]\d{3,4}[- ]\d{4}', re.I)


def valid_excerpt(value):
    return (isinstance(value, str) and 0 < len(value) <= 64 and not _UNSAFE.search(value)
            and ''.join(m[0] for m in _TOKEN.finditer(value)) == value and any(c.isalnum() for c in value))


def protected_schedule_context(text):
    return bool(_UNSAFE.search(text))


def _excerpt(text, value):
    # Do not take a substring of a sensitive line. Never emit an arbitrary name or identifier.
    if not text or _UNSAFE.search(text):
        return None
    matches = list(_TOKEN.finditer(text))
    if not matches:
        return None
    position = 0
    if isinstance(value, list) and len(value) >= 3:
        if value[0] == 'time' and type(value[2]) is int:
            needle = rf'(?<!\d)0?{value[1]}[:시時]\s*{value[2]:02d}'
        elif value[0] == 'date' and len(value) >= 4:
            needle = rf'(?<!\d)0?{value[2]}\s*[./월月-]\s*0?{value[3]}(?!\d)'
        else:
            needle = ''
        hit = re.search(needle, text) if needle else None
        if hit:
            position = hit.start()
    spans = []
    for m in matches:
        if spans and spans[-1][1] == m.start():
            spans[-1][1] = m.end()
        else:
            spans.append([m.start(), m.end()])
    for start, end in sorted(spans, key=lambda s: max(s[0]-position, position-s[1], 0)):
        left = max(start, min(position-24, end-64))
        snippet = text[left:min(end,left+64)].strip(' ,、')
        # A single Hangul syllable embedded in an unrecognized word is not a quote.
        if len(snippet) == 1 and snippet.isalpha():
            continue
        if valid_excerpt(snippet):
            return snippet
    return None



_LANGUAGE = json.loads((Path(__file__).resolve().parents[2] / 'app/lib/pc-worker/language-excerpt.json').read_text(encoding='utf-8'))
LANGUAGE_CONTEXTS = frozenset(_LANGUAGE['reasons'])
_LANGUAGE_TOKEN = re.compile(_LANGUAGE['context'])
_LANGUAGE_TERM = re.compile(_LANGUAGE['term'])
_LANGUAGE_QUOTE = re.compile(f"(?:{_LANGUAGE['context']})*{_LANGUAGE['term']}(?:{_LANGUAGE['context']})*")


def valid_language_excerpt(value):
    return isinstance(value, str) and 0 < len(value) <= 64 and bool(_LANGUAGE_QUOTE.fullmatch(value))


def hangul_excerpt(original_line, masked_line, start, end):
    """Quote only a whole detected run, anchored in a verified public vocabulary."""
    if _UNSAFE.search(original_line) or re.search(
            r'성명|이름|주소|담당자|주민번호|氏名|住所|担当者|メール|トークン|携帯|'
            r'\b(?:sk-|gh[pousr]_|eyJ[A-Za-z0-9_-]+\.)|\d{2,4}[.\s]\d{3,4}[.\s]\d{4}', original_line, re.I):
        return None, "protected_line"
    word = masked_line[start:end]
    if not _LANGUAGE_TERM.fullmatch(word):
        return None, 'outside_vocabulary'
    # Take adjacent Japanese context without quoting masked or unrelated Korean.
    left = start
    right = end
    for match in reversed(list(_LANGUAGE_TOKEN.finditer(masked_line[:start]))):
        if match.end() != left or start - match.start() > 18 or re.search('[가-힣]', match[0]):
            break
        left = match.start()
    for match in _LANGUAGE_TOKEN.finditer(masked_line, end):
        if match.start() != right or match.end() - end > 18 or re.search('[가-힣]', match[0]):
            break
        right = match.end()
    snippet = masked_line[left:right].strip()
    if valid_language_excerpt(snippet) and snippet in original_line:
        return snippet, None
    return word, None


def add_schedule_excerpts(error, korean, japanese, *, contexts=None):
    diagnostic = error.diagnostic
    if diagnostic['rule'] not in RULES:
        return
    for (key, text, value), context in zip((('koExcerpt', korean, 'expected'), ('jaExcerpt', japanese, 'actual')),
                                           contexts or (korean, japanese)):
        if _UNSAFE.search(context):
            continue
        if snippet := _excerpt(text, diagnostic.get(value)):
            diagnostic.setdefault(key, snippet)
