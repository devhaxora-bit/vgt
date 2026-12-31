"""Test numbering in an automatically removed local PostgreSQL test database.

Usage: python3 scripts/test-document-numbering.py --port 55439
Requires a local PostgreSQL instance with permission to create disposable databases.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import uuid

parser = argparse.ArgumentParser()
parser.add_argument('--port', default='5432')
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
database = 'vgt_numbers_' + uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', args.port, '-v', 'ON_ERROR_STOP=1', '-At']

def run(sql, db=database):
    result = subprocess.run(base + ['-d', db], input=sql, text=True, capture_output=True, check=True)
    return result.stdout.strip()

run(f'CREATE DATABASE {database};', db='postgres')
try:
    # Roles are cluster-wide: create only missing ones in this isolated test server.
    fixture = (root / 'scripts/tests/document-numbering.sql').read_text()
    for role in ('anon', 'authenticated', 'service_role'):
        fixture = fixture.replace(f'CREATE ROLE {role};', f"DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='{role}') THEN CREATE ROLE {role}; END IF; END $$;")
    # psql resolves relative includes against cwd for stdin input.
    fixture = fixture.replace('\\ir ../../', '\\i ' + str(root) + '/')
    result = subprocess.run(base + ['-d', database, '-v', 'persist=true'], input=fixture, text=True, capture_output=True, check=True)
    print(result.stderr.strip())

    def allocate(i):
        table = 'party_billing_records' if i % 2 else 'broker_challan_billing_records'
        sql = f"INSERT INTO {table}(bill_ref_no,assign_bill_number,branch_code) VALUES('VZM/26-27/',true,'{'A' if i % 3 else 'B'}') RETURNING bill_ref_no;"
        return run(sql).splitlines()[0]

    with ThreadPoolExecutor(max_workers=10) as pool:
        references = list(pool.map(allocate, range(10)))
    serials = sorted(int(ref.rsplit('/', 1)[1]) for ref in references)
    assert serials == list(range(101, 111)), references
    print('PASS: 10 simultaneous saves across branches and both bill tables receive unique consecutive references')
    assert run("SELECT preview_bill_suffix('VZM/26-27/');") == '111'
    print('PASS: next preview reflects all 10 concurrent saves')
finally:
    run(f'DROP DATABASE {database};', db='postgres')
