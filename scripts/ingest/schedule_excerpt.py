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
