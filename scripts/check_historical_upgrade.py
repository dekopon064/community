"""Run the 20261010 migration's original upgrade/rollback suite on an owned cluster."""
import subprocess
import sys
import time
from uuid import uuid4

from test_recovery import BOOT, IMAGE, ROOT, check_local


def run():
    check_local()
    name = 'machimoa-history-' + uuid4().hex
    start = BOOT.split('pg_ctl')[0] + 'exec postgres -D /tmp/db -k /tmp -c listen_addresses= -c fsync=off'
    cid = subprocess.check_output([
        'docker', 'run', '--rm', '-d', '--pull=never', '--network', 'none',
        '--label', 'machimoa.purpose=isolated-program-ai-concurrency', '--name', name,
        '--user', 'postgres', '--env', 'PGHOST=/tmp', '--entrypoint', 'sh', IMAGE, '-c', start
    ], text=True).strip()
    try:
        for _ in range(45):
            if not subprocess.run(['docker','exec',cid,'pg_isready','-q','-U','postgres']).returncode:
                break
            time.sleep(1)
        else:
            raise RuntimeError('Isolated instance not ready')
        subprocess.run([sys.executable, '-B', 'scripts/test_review_reclassification_sql.py',
                        '--container', cid, '--install-new'], cwd=ROOT, check=True, timeout=900)
    finally:
        subprocess.run(['docker','stop',cid],check=True)


if __name__ == '__main__':
    run()
