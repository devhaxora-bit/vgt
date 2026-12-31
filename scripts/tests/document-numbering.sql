-- Empty disposable database only. All fixtures roll back unless persist=true.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE party_billing_records(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bill_ref_no text, narration text,
 branch_code text, status text DEFAULT 'ACTIVE', created_at timestamptz DEFAULT now(),
 CHECK(narration IS DISTINCT FROM 'reject')
);
CREATE TABLE broker_challan_billing_records(LIKE party_billing_records INCLUDING ALL);
CREATE TABLE branches(code text PRIMARY KEY, next_challan_no bigint);
CREATE TABLE challans(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), challan_no text UNIQUE, origin_branch_code text);
CREATE FUNCTION test_noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;
CREATE TRIGGER trg_validate_billing_record_integrity BEFORE UPDATE ON party_billing_records FOR EACH ROW EXECUTE FUNCTION test_noop();
CREATE TRIGGER trg_protect_billing_record BEFORE UPDATE ON party_billing_records FOR EACH ROW EXECUTE FUNCTION test_noop();
INSERT INTO party_billing_records(bill_ref_no,branch_code,status) VALUES
 ('VZM/26-27/5','A','ACTIVE'),('VZM/26-27/10','B','ACTIVE'),('VZM/26-27/14','B','CANCELLED');
INSERT INTO broker_challan_billing_records(bill_ref_no,branch_code) VALUES ('VZM/26-27/12','A');
\ir ../../supabase/migrations/20260917130000_bill_ref_no_db_uniqueness.sql
\ir ../../supabase/migrations/20261230000100_allocate_document_numbers.sql
CREATE FUNCTION pg_temp.assert_true(condition boolean, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF condition IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',message; END IF;
 RAISE NOTICE 'PASS: %',message;
END; $$;
DO $$
DECLARE reference text; i integer; before_no text;
BEGIN
 PERFORM pg_temp.assert_true(preview_bill_suffix('VZM/26-27/')='15','backfill considers both bill tables, every branch and cancelled bills');
 FOR i IN 15..19 LOOP
  INSERT INTO party_billing_records(bill_ref_no,assign_bill_number,branch_code) VALUES('VZM/26-27/',true,'A') RETURNING bill_ref_no INTO reference;
  PERFORM pg_temp.assert_true(reference='VZM/26-27/'||i,'five automatic bills on branch A: '||i);
 END LOOP;
 FOR i IN 20..24 LOOP
  INSERT INTO party_billing_records(bill_ref_no,assign_bill_number,branch_code) VALUES('VZM/26-27/',true,'B') RETURNING bill_ref_no INTO reference;
  PERFORM pg_temp.assert_true(reference='VZM/26-27/'||i,'five automatic bills after switching to branch B: '||i);
 END LOOP;
 INSERT INTO party_billing_records(bill_ref_no,assign_bill_number,branch_code) VALUES('VZM/26-27/',true,'A') RETURNING bill_ref_no INTO reference;
 PERFORM pg_temp.assert_true(reference='VZM/26-27/25','returning to branch A continues the global sequence');
 INSERT INTO broker_challan_billing_records(bill_ref_no,assign_bill_number,branch_code) VALUES('VZM/26-27/',true,'B') RETURNING bill_ref_no INTO reference;
 PERFORM pg_temp.assert_true(reference='VZM/26-27/26','broker bills share the same sequence');
 INSERT INTO party_billing_records(bill_ref_no) VALUES('VZM/26-27/100');
 PERFORM pg_temp.assert_true(preview_bill_suffix('VZM/26-27/')='101','manual higher reference advances the shared counter');
 INSERT INTO party_billing_records(bill_ref_no) VALUES('VZM/26-27/50');
 PERFORM pg_temp.assert_true(preview_bill_suffix('VZM/26-27/')='101','manual lower reference cannot move counter backwards');
 UPDATE party_billing_records SET status='CANCELLED' WHERE bill_ref_no='VZM/26-27/100';
 PERFORM pg_temp.assert_true(preview_bill_suffix('VZM/26-27/')='101','cancelling a bill never reuses its number');
 INSERT INTO party_billing_records(bill_ref_no,assign_bill_number) VALUES('VZM/27-28/',true) RETURNING bill_ref_no INTO reference;
 PERFORM pg_temp.assert_true(reference='VZM/27-28/1','new financial year has its own sequence');
 before_no:=preview_bill_suffix('VZM/26-27/');
 BEGIN
  INSERT INTO party_billing_records(bill_ref_no,assign_bill_number,narration) VALUES('VZM/26-27/',true,'reject');
  RAISE EXCEPTION 'Rejected bill unexpectedly saved';
 EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.assert_true(preview_bill_suffix('VZM/26-27/')=before_no,'failed insert rolls back its counter allocation');
 BEGIN
  INSERT INTO broker_challan_billing_records(bill_ref_no) VALUES('VZM/26-27/50');
  RAISE EXCEPTION 'Duplicate unexpectedly saved';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT count(*) FROM broker_challan_billing_records WHERE bill_ref_no='VZM/26-27/50')=0,'cross-table duplicate manual references are rejected');
 INSERT INTO branches VALUES('A',1000),('B',1000);
 INSERT INTO challans(challan_no,origin_branch_code) VALUES(NULL,'A') RETURNING challan_no INTO reference;
 PERFORM pg_temp.assert_true(reference='1000','first challan uses its branch start');
 INSERT INTO challans(challan_no,origin_branch_code) VALUES(NULL,'B') RETURNING challan_no INTO reference;
 PERFORM pg_temp.assert_true(reference='1001','overlapping branch challan ranges skip occupied numbers');
END; $$;
\if :{?persist}
COMMIT;
\else
ROLLBACK;
\endif
