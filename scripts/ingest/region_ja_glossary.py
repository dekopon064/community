"""Approved Korean-to-Japanese region names. The YAML file is the only copy."""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from ingest.ai_errors import ValidationError

_GLOSSARY_PATH = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "ingest-inputs"
    / "region_ja_glossary.v1.yaml"
)
_ENTRY_RE = re.compile(
    r"^-\s*\{parent_ko: (null|[^,}]+), ko: ([^,]+), level: ([^,]+), "
    r"ja: ([^,]+), status: ([^}]+)\}$"
)
_HANGUL_RE = re.compile(r"[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3]+")
# Currency expressions, not characters inside ordinary words such as 円滑/円満.
_YEN = re.compile(r'[￥¥]|[\d０-９一二三四五六七八九十百千万億兆〇零]+(?:[,.，．]\d+)*\s*円|日本円|円建て|円換算|(?<!\w)円(?!\w)')


def yen_match(text: str):
    return _YEN.search(text)


@dataclass(frozen=True)
class RegionEntry:
    parent_ko: str | None
    ko: str
    level: str
    ja: str
    status: str


def glossary_path() -> Path:
    return _GLOSSARY_PATH


@lru_cache(maxsize=1)
def load_region_entries() -> tuple[RegionEntry, ...]:
    text = _GLOSSARY_PATH.read_text(encoding="utf-8")
    entries: list[RegionEntry] = []
    seen: set[tuple[str | None, str]] = set()
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line.startswith("- {"):
            continue
        match = _ENTRY_RE.fullmatch(line)
        if match is None:
            raise ValueError("region_glossary_entry_unparsed")
        parent_raw, ko, level, ja, status = match.groups()
        parent_ko = None if parent_raw == "null" else parent_raw.strip()
        entry = RegionEntry(
            parent_ko=parent_ko,
            ko=ko.strip(),
            level=level.strip(),
            ja=ja.strip(),
            status=status.strip(),
        )
        key = (entry.parent_ko, entry.ko)
        if key in seen:
            raise ValueError("region_glossary_duplicate")
        seen.add(key)
        entries.append(entry)
    if not entries:
        raise ValueError("region_glossary_empty")
    return tuple(entries)


def approved_ja(ko: str, parent_ko: str | None = None) -> str:
    matches = [
        entry
        for entry in load_region_entries()
        if entry.ko == ko and (parent_ko is None or entry.parent_ko == parent_ko)
    ]
    if len(matches) != 1:
        raise KeyError(ko)
    return matches[0].ja


def glossary_prompt_block() -> str:
    lines = [
        "Approved region glossary. Use these Japanese forms exactly:",
    ]
    for entry in load_region_entries():
        parent = "" if entry.parent_ko is None else f"{entry.parent_ko}/"
        lines.append(f"{parent}{entry.ko} → {entry.ja}")
    return "\n".join(lines)


def regions_in_text(text: str) -> tuple[RegionEntry, ...]:
    """Longest non-overlapping Korean names present in text."""
    claimed = [False] * len(text)
    found: list[RegionEntry] = []
    seen: set[tuple[str | None, str]] = set()
    entries = sorted(load_region_entries(), key=lambda entry: len(entry.ko), reverse=True)
    for entry in entries:
        start = 0
        while True:
            index = text.find(entry.ko, start)
            if index < 0:
                break
            end = index + len(entry.ko)
            if not any(claimed[index:end]):
                for cursor in range(index, end):
                    claimed[cursor] = True
                key = (entry.parent_ko, entry.ko)
                if key not in seen:
                    seen.add(key)
                    found.append(entry)
            start = index + 1
    return tuple(found)


def validate_japanese_output(title_ja: str, content_ja: str, korean_source: str) -> None:
    from ingest.schedule_excerpt import add_schedule_excerpts, hangul_excerpt
    if not isinstance(title_ja, str) or not title_ja.strip():
        raise ValidationError('required_text_field', 'missing_or_invalid', location={'field': 'title_ja'})
    if not isinstance(content_ja, str) or not content_ja.strip():
        raise ValidationError('required_text_field', 'missing_or_invalid', location={'field': 'content_ja'})
    from ingest.korean_navigation_terms import checked_navigation_texts, remaining_hangul_context
    source_prose, japanese_prose, missing = checked_navigation_texts(korean_source, content_ja)
    combined = f"{title_ja}\n{content_ja}"
    for field, prose in (('title_ja', title_ja), ('content_ja', japanese_prose)):
        if match := _HANGUL_RE.search(prose):
            line = prose.count('\n', 0, match.start()) + 1
            offset = prose.rfind('\n', 0, match.start()) + 1
            original = title_ja if field == 'title_ja' else content_ja
            error = ValidationError('translation_language', 'untranslated_hangul',
                                    location={'field': field, 'line': line, 'column': match.start()-offset+1})
            if field == 'content_ja':
                error.diagnostic['languageContext'] = remaining_hangul_context(original, match.start())
            excerpt, omission = hangul_excerpt(original[offset:].split('\n', 1)[0], prose[offset:].split('\n', 1)[0],
                                     match.start()-offset, match.end()-offset)
            if excerpt:
                error.diagnostic['jaExcerpt'] = excerpt
            else:
                error.diagnostic['excerptOmission'] = omission
            raise error
    if missing:
        raise ValidationError('navigation_literal', 'missing_or_mismatched',
                              location={'field': 'content_ja'}, expected=len(missing), actual=0)
    for field, text in (('title', title_ja), ('body', content_ja)):
        if match := yen_match(text):
            error = ValidationError('translation_currency', 'unexpected_yen',
                                  location={'field': field, 'line': text.count('\n', 0, match.start()) + 1})
            add_schedule_excerpts(error, '', text[text.rfind('\n',0,match.start())+1:].split('\n',1)[0])
            raise error
    for entry in regions_in_text(source_prose):
        if entry.ja not in combined:
            raise ValidationError('region_glossary', 'missing')
