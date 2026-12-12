"""Allowlisted local checks only. No git, workflow dispatch, cloud credentials or deployment."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / 'scripts/test-tools/node_modules'
PY = sys.executable


def unit(*names):
    return [PY, '-B', '-m', 'unittest', *('test_' + name for name in names)]


def js(name, *options):
    return ['node', 'scripts/test_' + name + '.mjs', *options]


GROUPS = {
    'quick': [
        js('auth'), js('admin_review'), js('admin_review_database'), js('public_content_search'),
        unit('ingest_ai_worker', 'portal_event_editorial', 'editorial_guards', 'reclassification_ai'),
    ],
    'content': [
        unit('seoul_fact_roles', 'seoul_workflow', 'myseoul_schedule_table_continuity',
             'editorial_alignment', 'common_schedule', 'translation_multilingual_cells',
             'ingest_translation_fidelity', 'candidate_schedule_advice', 'manual_candidate_quality',
             'candidate_quality_batch', 'scoped_translation_evidence'),
        *[js('generated_body_candidate', flag) for flag in ('--portal', '--seoul', '--actual-summary')],
    ],
    'worker': [
        js('ai_workflow_policy'),
        unit('pc_worker', 'pc_worker_all', 'pc_worker_start', 'manual_ai_policy',
             'manual_ai_queue_contract', 'manual_ai_canary_contract', 'ingest_common_run',
             'run_ingest_architecture', 'program_target_cli', 'one_off_ai_10799',
             'seoul_ai_no_retry', 'ingest_ai_chatgpt_plan', 'chatgpt_plan_probe'),
        js('pc_worker_control'),
    ],
    'public': [js('home_presentation'), js('service_worker_page_request'), js('ga4'),
               ['node', 'scripts/test_resident_numeric_ui.cjs']],
    'database': [[PY, '-B', 'scripts/test_recovery.py'],
                 [PY, '-B', 'scripts/test_recovery.py'],  # Independent new cluster.
                 [PY, '-B', 'scripts/check_historical_upgrade.py'],
                 js('admin_review_sql'), js('review_assistance_sql')],
    'admin': [js('editorial_alignment_db'), js('review_assistance_ui','--portal-event-test'), js('review_assistance_ui','--editorial-test')],
    'static': [['node', 'node_modules/eslint/bin/eslint.js', '.'],
               ['node', 'node_modules/next/dist/bin/next', 'typegen'],
               ['node', 'node_modules/typescript/bin/tsc', '--noEmit'],
               ['node', 'node_modules/next/dist/bin/next', 'build', '--webpack']],
}


def environment():
    names = ('PATH SYSTEMROOT WINDIR USERPROFILE HOMEDRIVE HOMEPATH HOME TMP TEMP TMPDIR '
             'LOCALAPPDATA APPDATA COMSPEC PATHEXT SYSTEMDRIVE PROGRAMFILES PROGRAMDATA '
             'PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS LANG LC_ALL USER USERNAME').split()
    env = {k: os.environ[k] for k in names if k in os.environ}
    env.update(PYTHONUTF8='1', PYTHONDONTWRITEBYTECODE='1', NEXT_TELEMETRY_DISABLED='1',
               MACHIMOA_TEST_PYTHON=PY, PLAYWRIGHT_MODULE=str(TOOLS/'playwright-core'),
               MACHIMOA_PGLITE_MODULE=str(TOOLS/'@electric-sql/pglite/dist/index.js'),
               PGLITE_MODULE=str(TOOLS/'@electric-sql/pglite'),
               PATH=str(Path(PY).parent)+os.pathsep+env['PATH'])
    if os.environ.get('TEST_BROWSER_PATH'):
        env['TEST_BROWSER_PATH'] = os.environ['TEST_BROWSER_PATH']
    return env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('group', choices=[*GROUPS, 'release'])
    parser.add_argument('--list', action='store_true')
    args = parser.parse_args()
    groups = list(GROUPS) if args.group == 'release' else [args.group]
    if not args.list:
        if any((ROOT/name).exists() for name in ('.env','.env.production','.env.local','.env.production.local','.env.test','.env.test.local')):
            parser.error('Use a clean checkout without dotenv files')
        if 'database' in groups and any(os.environ.get(k) for k in ('DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG')):
            parser.error('Remove Docker overrides, local default context required')
    total = 0
    for group in groups:
        for command in GROUPS[group]:
            print(f'[{group}]', *command, flush=True)
            if args.list:
                continue
            env = environment()
            if group == 'static':
                env.update(NEXT_PUBLIC_SUPABASE_URL='http://127.0.0.1:1', NEXT_PUBLIC_SUPABASE_ANON_KEY='synthetic',
                           NEXT_PUBLIC_TURNSTILE_SITE_KEY='synthetic-local-only',
                           NEXT_PUBLIC_TURNSTILE_SUBMIT_ACTION='synthetic_submit',
                           NEXT_PUBLIC_TURNSTILE_DELETE_ACTION='synthetic_delete')
            start = time.monotonic()
            cwd = ROOT/'scripts' if command[2:4] == ['-m','unittest'] else ROOT
            result = subprocess.run(command, cwd=cwd, env=env)
            if result.returncode:
                sys.exit(f'FAIL {group} after {total} passed commands. Remaining commands not run.')
            total += 1
            print(f'PASS {time.monotonic()-start:.1f}s', flush=True)
    if not args.list:
        print(f'{total} commands passed')


if __name__ == '__main__':
    main()
