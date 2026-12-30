"""Run CN billing regression tests against an empty disposable PostgreSQL database.

Usage: python3 scripts/test-cn-billing.py -h localhost -p 5432 -d billing_test
All arguments are passed to psql. Fixtures roll back; no app credentials are read.
"""
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent.parent
source = (root / 'supabase/migrations/20260926170000_audit_reason_and_movement.sql').read_text()
function = source[source.index('CREATE OR REPLACE FUNCTION public.fn_reassign_billing_record_party('):]
function = function.split('GRANT EXECUTE ON FUNCTION public.fn_reassign_billing_record_party')[0]
with tempfile.TemporaryDirectory(prefix='vgt-cn-billing-') as directory:
    definition = Path(directory) / 'reassign.sql'
    definition.write_text(function)
    result = subprocess.run([
        'psql', '-X', '-v', 'ON_ERROR_STOP=1',
        '-v', f'reassign_function={definition}', *sys.argv[1:],
        '-f', str(root / 'scripts/tests/cn-billing.sql'),
    ])
    sys.exit(result.returncode)
