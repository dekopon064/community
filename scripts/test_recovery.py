"""Replay archived SQL in a disposable, socket-only PG17 cluster. No URLs or credentials."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
RECOVERY = ROOT / 'supabase/recovery'
IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.167'
BOOT = """
set -eu
cd /tmp
initdb --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C -D /tmp/db >/dev/null
pg_ctl -D /tmp/db -l /tmp/db.log -o "-k /tmp -c listen_addresses='' -c fsync=off" -w start >/dev/null || { cat /tmp/db.log; exit 1; }
exec psql -h /tmp -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1
"""


def manifests():
    rows = json.loads((RECOVERY/'migration-map.json').read_text(encoding='utf8'))
    paths = sorted([*ROOT.glob('supabase/migrations/*.sql'), *RECOVERY.glob('archive/*.sql')], key=lambda p:p.name)
    if [p.relative_to(ROOT).as_posix() for p in paths] != [r['file'] for r in rows]:
        raise ValueError('Missing, unexpected or reordered migration')
    prev = None
    for row, path in zip(rows, paths):
        digest = hashlib.sha256(path.read_text(encoding='utf-8-sig').encode()).hexdigest()
        if row['local_sha256'] != digest or row['previous'] != prev or (prev and row['version'] <= prev):
            raise ValueError('Check migration history at ' + path.name)
        prev = row['version']
    return paths



def replay():
    yield (RECOVERY/'baseline.sql').read_text(encoding='utf8')
    for p in manifests():
        if p.name.startswith('20261209') and 'manual_candidate_quality' in p.name:
            yield r'\connect postgres'
        if p.name.startswith('20261006051000'):
            yield (RECOVERY/'legacy-body-endings.sql').read_text(encoding='utf8')
        yield r'\echo applying '+p.name
        yield p.read_text(encoding='utf-8-sig')
        if p.name.startswith('20260827022301'):
            yield """insert into machimoa_review.curation_candidates(source,source_item_id,source_revision_hash,slug,title,summary,content,raw_payload,ai_status)
select 'youthcenter','baseline-'||n,repeat('a',64),'candidate-'||n,'title','summary','content','{}','success' from generate_series(1,4)n;"""
    from recovery_sources import seed
    yield (RECOVERY/'claim-boundary.sql').read_text(encoding='utf8').replace('-- PC observation fixtures', seed())
    yield "select 'REPLAY_OK '||count(*) from pg_tables where schemaname='machimoa_review';"


def check_local():
    if any(os.environ.get(k) for k in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG')):
        raise RuntimeError('Unset Docker endpoint overrides for isolated tests')
    host=json.loads(subprocess.check_output(['docker','context','inspect']))[0]['Endpoints']['docker']['Host']
    if not (host.startswith('unix:///') or host=='npipe:////./pipe/dockerDesktopLinuxEngine'):
        raise RuntimeError('Local Docker socket required')


def check_pc(stdout):
    from ingest.pc_worker_queue import frozen_queue_targets
    from ingest.pc_worker_sources import SOURCES

    pages = [json.loads(x.removeprefix('PC_QUEUE=')) for x in stdout.splitlines() if x.startswith('PC_QUEUE=')]
    if len(pages) != 2:
        raise ValueError('Missing local queue reads')

    class LocalQueue:
        def invoke(self, name, params):
            if name != 'admin_review_ai_queue' or params != {'p_offset': 0, 'p_limit': 25, 'p_watch': []}:
                raise RuntimeError('Unexpected queue operation')
            return pages.pop(0)

    targets, counts = frozen_queue_targets(LocalQueue(), sources=SOURCES)
    selected = sorted(x['sourceName'] for x in targets)
    print('PC selection', selected, counts['scanned'])
    if selected != sorted(SOURCES) or counts['scanned'] != 5:
        raise ValueError('Unexpected PC sources or queue size')


def run():
    check_local()
    args=['docker','run','--rm','-i','--pull=never','--network','none','--user','postgres',
          '--entrypoint','sh',IMAGE,'-c',BOOT]
    r=subprocess.run(args,input=('\n'.join(replay())+'\n').encode(),capture_output=True,timeout=180)
    print([x for x in r.stdout.decode('utf8',errors='replace').splitlines() if x.startswith(('prior-candidate','REPLAY_OK'))])
    print([x for x in r.stderr.decode().splitlines() if "probe " in x])
    if r.returncode or not r.stdout.rstrip().endswith(b'REPLAY_OK 91'):
        print(r.stderr.decode('utf8',errors='replace')[:810])
        sys.exit(1)
    output = r.stdout.decode()
    if 'prior-candidate|youthcenter_policy' in output:
        print('RISK: queued policy with existing candidate was claimed in synthetic inconsistency')
    check_pc(output)


if __name__=='__main__':
    run()
