"""Bounded operator diagnostics; never transport model text or provider exceptions."""
import json
from pathlib import Path
from uuid import UUID

from ingest.schedule_excerpt import LANGUAGE_CONTEXTS, RULES as SCHEDULE_RULES, valid_excerpt, valid_language_excerpt
from ingest.ai_errors import ALLOWED_AI_ERROR_CODES, AiJobError, ValidationError, _diagnostic_location, _FACT_LABELS

LABELS = json.loads((Path(__file__).resolve().parents[2] / 'app/lib/pc-worker/failure-labels.json').read_text(encoding='utf-8'))


def comparison(value, depth=0):
    if value is None or type(value) is bool:
        return value
    if type(value) is int and abs(value) <= 1_000_000_000:
        return value
    if isinstance(value, str) and value in _FACT_LABELS:
        return value
    if isinstance(value, str) and len(value) <= 18:
        import re
        if re.fullmatch(r'-?[0-9]{1,10}(?:\.[0-9]{1,6})?', value):
            return value
    if isinstance(value, list) and depth < 3:
        return [comparison(part, depth + 1) for part in value[:6]]
    return None


def safe_detail(stage, code, diagnostic):
    d = diagnostic if isinstance(diagnostic, dict) else {}
    if stage == 'claim' and d == {'rule': 'weekly_schedule_source', 'reason': 'missing_cell_positions'}:
        d = {'rule': 'weekly_schedule_cell', 'reason': 'missing'}
    location = d.get('location')
    result = {'stage': stage if stage in LABELS['stage'] else 'unknown',
              'code': code if code in ALLOWED_AI_ERROR_CODES else 'unknown',
              'rule': d.get('rule') if d.get('rule') in LABELS['rule'] else 'unknown',
              'reason': d.get('reason') if d.get('reason') in LABELS['reason'] else 'unknown'}
    if isinstance(location, dict):
        result['location'] = _diagnostic_location(location)
    if result['rule'] != 'unknown':
        for key in ('expected', 'actual'):
            if key in d:
                result[key] = comparison(d[key])
    if result['rule'] in SCHEDULE_RULES:
        for key in ('koExcerpt', 'jaExcerpt'):
            anchored = (result['rule']=='translation_language' and result['reason']=='untranslated_hangul'
                        and result.get('location', {}).get('column'))
            if anchored and key=='koExcerpt':
                continue
            check = valid_language_excerpt if anchored else valid_excerpt
            if check(d.get(key)):
                result[key] = d[key]
    if (result['rule'] == 'translation_language' and result['reason'] == 'untranslated_hangul'
            and result.get('location', {}).get('column') and 'jaExcerpt' not in result
            and d.get('excerptOmission') in ('protected_line', 'outside_vocabulary')):
        result['excerptOmission'] = d['excerptOmission']
    position = result.get('location', {})
    context = d.get('languageContext')
    if (result['rule'] == 'translation_language' and result['reason'] == 'untranslated_hangul'
            and position.get('field') == 'content_ja' and position.get('line') and position.get('column')
            and isinstance(context, str) and context in LANGUAGE_CONTEXTS):
        result['languageContext'] = context
    if result['rule'] == 'dated_schedule_clock' and result['reason'] == 'ambiguous':
        for key, side in (('koCandidateQuotes', 'expected'), ('jaCandidateQuotes', 'actual')):
            quotes = d.get(key)
            values = result.get(side)
            if (isinstance(quotes, list) and isinstance(values, list) and 1 <= len(quotes) == len(values) <= 6
                    and all(q is None or valid_excerpt(q) for q in quotes)):
                result[key] = quotes
    scope = d.get('scopeLabel')
    if result['rule']=='dated_schedule_clock' and isinstance(scope,str):
        import re
        if re.fullmatch(r'(?:공연|전시|장소|프로그램|홀|관)(?: [A-Z0-9]{1,3})?', scope):
            result['scopeLabel'] = scope
    if result['rule']=='cell_date_time':
        import re
        for key in ('koLabel','jaLabel'):
            if d.get(key) in ('공연','프로그램','일시','장소','일정','전시','개막','폐막','公演','プログラム','日時','会場','日程','展示','開幕','閉幕'):
                result[key]=d[key]
        for key in ('koDate','jaDate'):
            token=d.get(key)
            if isinstance(token,str) and len(token)<=32 and re.fullmatch(r'[0-9]{4} *(?:[./-]|[년年]) *[0-9]{1,2} *(?:[./-]|[월月]) *[0-9]{1,2}[일日]?',token):
                result[key]=token
    return result


def program_failure_detail(stage, error):
    return safe_detail(stage, error.code if isinstance(error, AiJobError) else 'ai_or_enqueue_failed',
                       error.diagnostic if isinstance(error, ValidationError) else None)


def response_detail(diagnostic):
    d = diagnostic if isinstance(diagnostic, dict) else {}
    code = d.get('code')
    detail = {'code': code if isinstance(code, str) and code in LABELS['response'] else 'unknown',
              'completedSeen': d.get('completedSeen') if type(d.get('completedSeen')) is bool else None}
    # Only enumerated causes and the HTTP status leave this process.
    causes = d.get('causeChain')
    for cause in [*(causes if isinstance(causes, list) else ()), d.get('exceptionKind')]:
        if isinstance(cause, str) and cause in LABELS['transport']:
            detail['transport'] = cause
            break
    status = d.get('httpStatus')
    if type(status) is int and 100 <= status <= 599:
        detail['httpStatus'] = status
    return detail


def batch_failures(items, stopped):
    """The next row records actual processing, including across chunk boundaries."""
    rows = []
    for index, item in enumerate(items):
        if not (item['failed'] or item['retried'] or item['stateUnknown'] or item.get('held')):
            continue
        stage, diagnostic = item['failureStage'], item['diagnostic']
        if stage == 'failure_termination' and isinstance(diagnostic, dict):
            original = diagnostic.get('validationStage')
            diagnostic = diagnostic.get('validation')
        else:
            original = None
        if stage == 'hold_storage' and isinstance(diagnostic, dict):
            original = diagnostic.get('stage')
            if original == 'review_correction':
                original = 'correction'
        detail = safe_detail(original or stage, item['errorCode'], diagnostic)
        rows.append(dict(source=item['sourceName'], sourceItemId=str(UUID(item['sourceItemId'])),
                         sequence=index+1, detail=detail,
                         stopStage=stage if stage in LABELS['stage'] and stopped and index+1 == len(items) else None,
                         terminationConfirmed=item['terminationConfirmed'],
                         flow='continued' if index+1 < len(items) else 'stopped' if stopped else 'last'))
        if item.get('held'):
            rows[-1]['held'] = True
        if (item['stateUnknown'] or item.get('held')) and stage in ('summary', 'translation', 'correction', 'hold_storage'):
            rows[-1]['response'] = response_detail(diagnostic)
    return rows
