-- Run only against an EMPTY, disposable PostgreSQL database:
-- python3 scripts/test-cn-billing.py -d <test_database>
-- Fixtures and functions roll back at the end. Existing tables make setup fail.
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
 SELECT '00000000-0000-0000-0000-000000000001'::uuid;
$$;
CREATE ROLE authenticated;
CREATE FUNCTION public.is_admin(uuid) RETURNS boolean LANGUAGE sql AS $$
 SELECT COALESCE(current_setting('test.is_admin', true), 'true') = 'true';
$$;
CREATE FUNCTION public.can_access_branch(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = 'A'; $$;
CREATE TABLE public.parties(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, branch_code text DEFAULT 'A', is_active boolean DEFAULT true);
CREATE TABLE public.party_ledger_accounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), party_id uuid);
CREATE TABLE public.consignments(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cn_no text, booking_branch text DEFAULT 'A',
 billing_party_id uuid, cancel_cn boolean DEFAULT false, deleted_at timestamptz, change_reason text, remarks text
);
CREATE TABLE public.party_billing_records(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), party_id uuid, party_ledger_account_id uuid,
 branch_code text DEFAULT 'A', bill_ref_no text, status text DEFAULT 'ACTIVE',
 amount numeric, cn_total_amount numeric, added_other_charges_amount numeric DEFAULT 0,
 vehicle_cancel_items jsonb DEFAULT '[]', vehicle_cancel_charges_total numeric DEFAULT 0,
 covered_cn_nos text[], consignment_snapshot jsonb, billing_date date DEFAULT current_date,
 billing_period_from date, billing_period_to date, narration text,
 cancel_reason text, cancelled_at timestamptz, cancelled_by uuid, change_reason text
);
CREATE TABLE public.party_payment_receipts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), party_id uuid, party_ledger_account_id uuid,
 status text DEFAULT 'ACTIVE', related_billing_record_ids uuid[], bill_allocations jsonb DEFAULT '[]', change_reason text
);
CREATE FUNCTION public.party_branch_code(uuid) RETURNS text LANGUAGE sql AS $$ SELECT branch_code FROM public.parties WHERE id = $1; $$;
\ir ../../supabase/migrations/20260923130000_canonical_cn_bill_coverage.sql
CREATE TRIGGER trg_validate_billing_record_integrity BEFORE INSERT OR UPDATE ON public.party_billing_records
 FOR EACH ROW EXECUTE FUNCTION public.fn_validate_billing_record_integrity();
CREATE TRIGGER trg_prevent_cross_party_cn_rebill BEFORE INSERT OR UPDATE OF covered_cn_nos, status ON public.party_billing_records
 FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_cross_party_cn_rebill();
-- Load the production reassignment function without its unrelated audit schema.
-- Pass the extracted production function file using -v reassign_function=<file>.
\i :reassign_function
\ir ../../supabase/migrations/20261230000200_atomic_cn_billing_updates.sql
CREATE FUNCTION pg_temp.assert_true(condition boolean, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF condition IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', message; END IF;
 RAISE NOTICE 'PASS: %', message;
END;
$$;
DO $$
DECLARE
 p uuid; q uuid; foreign_party uuid; c uuid; c2 uuid; b uuid; b2 uuid; receipt uuid;
BEGIN
 INSERT INTO parties(name) VALUES ('Old party') RETURNING id INTO p;
 INSERT INTO parties(name) VALUES ('New party') RETURNING id INTO q;
 INSERT INTO parties(name, branch_code) VALUES ('Foreign party', 'B') RETURNING id INTO foreign_party;
 INSERT INTO party_ledger_accounts(party_id) VALUES (p), (q), (foreign_party);
 INSERT INTO consignments(cn_no, billing_party_id) VALUES ('100', p) RETURNING id INTO c;
 INSERT INTO consignments(cn_no, billing_party_id) VALUES ('101', p) RETURNING id INTO c2;
 INSERT INTO party_billing_records(party_id, amount, cn_total_amount, added_other_charges_amount,
   covered_cn_nos, consignment_snapshot)
 VALUES (p, 330, 300, 30, ARRAY['0100', '101'],
   '[{"cn_no":"0100","freight":100,"other_charges":0,"total_amount":100},{"cn_no":"101","freight":200,"other_charges":30,"total_amount":230}]') RETURNING id INTO b;

 BEGIN
   PERFORM update_consignment_with_billing(c, '{"cn_no":"200"}');
   RAISE EXCEPTION 'Renumber unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT cn_no = '100' FROM consignments WHERE id = c), 'billed CN renumber rejected without changes');
 BEGIN
   UPDATE consignments SET cn_no = '200' WHERE id = c;
   RAISE EXCEPTION 'Direct renumber unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT cn_no = '100' FROM consignments WHERE id = c), 'direct database renumber also rejected');
 BEGIN
   PERFORM update_consignment_with_billing(c, jsonb_build_object('billing_party_id', q));
   RAISE EXCEPTION 'Unconfirmed removal unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id = p FROM consignments WHERE id = c), 'party change requires bill confirmation');

 INSERT INTO party_payment_receipts(party_id, related_billing_record_ids) VALUES(p, ARRAY[b]) RETURNING id INTO receipt;
 BEGIN
   PERFORM update_consignment_with_billing(c, '{"cancel_cn":true}', true);
   RAISE EXCEPTION 'Paid removal unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT NOT cancel_cn FROM consignments WHERE id = c)
   AND (SELECT amount = 330 AND cardinality(covered_cn_nos) = 2 FROM party_billing_records WHERE id = b), 'paid bill removal leaves CN and bill unchanged');
 UPDATE party_payment_receipts SET status = 'REVERSED' WHERE id = receipt;

 -- Removing the extras-bearing row moves bill-level extras to the remaining CN.
 PERFORM update_consignment_with_billing(c2, jsonb_build_object('billing_party_id', q), true);
 PERFORM pg_temp.assert_true((SELECT amount = 130 AND cn_total_amount = 100 AND covered_cn_nos = ARRAY['0100']
   AND (consignment_snapshot->0->>'other_charges')::numeric = 30 AND (consignment_snapshot->0->>'total_amount')::numeric = 130
   FROM party_billing_records WHERE id = b), 'canonical CN removal recalculates totals and retains bill extras');
 PERFORM pg_temp.assert_true((SELECT billing_party_id = q FROM consignments WHERE id = c2), 'CN party change commits with bill removal');

 -- Last CN with bill-level extras leaves a valid charge-only bill.
 PERFORM update_consignment_with_billing(c, '{"cancel_cn":true}', true);
 PERFORM pg_temp.assert_true((SELECT amount = 30 AND cn_total_amount = 0 AND covered_cn_nos IS NULL
   AND consignment_snapshot = '[]'::jsonb AND status = 'ACTIVE' FROM party_billing_records WHERE id = b), 'last CN preserves remaining bill-level charges');

 INSERT INTO consignments(cn_no, billing_party_id) VALUES ('102', p) RETURNING id INTO c;
 INSERT INTO party_billing_records(party_id, amount, cn_total_amount, covered_cn_nos, consignment_snapshot)
 VALUES(p, 100, 100, ARRAY['102'], '[{"cn_no":"102","other_charges":0,"total_amount":100}]') RETURNING id INTO b;
 PERFORM update_consignment_with_billing(c, '{"cancel_cn":true}', true);
 PERFORM pg_temp.assert_true((SELECT status = 'CANCELLED' AND amount = 100 AND cancel_reason IS NOT NULL FROM party_billing_records WHERE id = b)
   AND (SELECT cancel_cn FROM consignments WHERE id = c), 'zero remainder cancels bill and preserves original bill history');

 INSERT INTO consignments(cn_no, billing_party_id) VALUES ('103', p) RETURNING id INTO c;
 INSERT INTO party_billing_records(party_id, amount, cn_total_amount, covered_cn_nos, consignment_snapshot)
 VALUES(p, 100, 100, ARRAY['103'], '[{"cn_no":"103","other_charges":0,"total_amount":100}]') RETURNING id INTO b;
 INSERT INTO party_payment_receipts(party_id, related_billing_record_ids) VALUES(p, ARRAY[b]) RETURNING id INTO receipt;
 PERFORM update_consignment_with_billing(c, jsonb_build_object('billing_party_id', q), false, b);
 PERFORM pg_temp.assert_true((SELECT party_id = q FROM party_billing_records WHERE id = b)
   AND (SELECT party_id = q FROM party_payment_receipts WHERE id = receipt)
   AND (SELECT billing_party_id = q FROM consignments WHERE id = c), 'single-CN bill and exclusive payment move with CN atomically');

 INSERT INTO consignments(cn_no, billing_party_id) VALUES ('104', p) RETURNING id INTO c;
 INSERT INTO party_billing_records(party_id, amount, cn_total_amount, covered_cn_nos, consignment_snapshot)
 VALUES(p, 100, 100, ARRAY['104'], '[{"cn_no":"104","other_charges":0,"total_amount":100}]') RETURNING id INTO b;
 INSERT INTO party_payment_receipts(party_id, related_billing_record_ids) VALUES(p, ARRAY[b]) RETURNING id INTO receipt;
 -- A CHECK is evaluated only at the final CN update, after bill cancellation.
 ALTER TABLE consignments ADD CONSTRAINT test_late_cancel CHECK(NOT(cancel_cn AND cn_no = '104'));
 BEGIN
   PERFORM update_consignment_with_billing(c, '{"cancel_cn":true}', true);
   RAISE EXCEPTION 'Late failure unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 UPDATE party_payment_receipts SET status = 'REVERSED' WHERE id = receipt;
 BEGIN
   PERFORM update_consignment_with_billing(c, '{"cancel_cn":true}', true);
   RAISE EXCEPTION 'Late failure unexpectedly succeeded';
 EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT NOT cancel_cn FROM consignments WHERE id = c)
   AND (SELECT status = 'ACTIVE' AND amount = 100 FROM party_billing_records WHERE id = b), 'late CN failure rolls back earlier bill cancellation');

 -- A failure at the final CN write must also roll back a completed bill/payment move.
 ALTER TABLE consignments ADD CONSTRAINT test_remarks CHECK(remarks IS DISTINCT FROM 'fail');
 INSERT INTO consignments(cn_no, billing_party_id) VALUES ('105', p) RETURNING id INTO c2;
 INSERT INTO party_billing_records(party_id, amount, cn_total_amount, covered_cn_nos, consignment_snapshot)
 VALUES(p, 100, 100, ARRAY['105'], '[{"cn_no":"105","other_charges":0,"total_amount":100}]') RETURNING id INTO b2;
 INSERT INTO party_payment_receipts(party_id, related_billing_record_ids) VALUES(p, ARRAY[b2]) RETURNING id INTO receipt;
 BEGIN
   PERFORM update_consignment_with_billing(c2, jsonb_build_object('billing_party_id', q, 'remarks', 'fail'), false, b2);
   RAISE EXCEPTION 'Late move failure unexpectedly succeeded';
 EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id = p FROM consignments WHERE id = c2)
   AND (SELECT party_id = p FROM party_billing_records WHERE id = b2)
   AND (SELECT party_id = p FROM party_payment_receipts WHERE id = receipt), 'late CN failure rolls back bill and payment reassignment');

 UPDATE party_payment_receipts SET related_billing_record_ids = ARRAY[b,b2] WHERE id = receipt;
 BEGIN
   PERFORM update_consignment_with_billing(c2, jsonb_build_object('billing_party_id', q), false, b2);
   RAISE EXCEPTION 'Mixed payment move unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id = p FROM consignments WHERE id = c2)
   AND (SELECT party_id = p FROM party_billing_records WHERE id = b2)
   AND (SELECT party_id = p FROM party_payment_receipts WHERE id = receipt), 'mixed-bill payments block entire move without partial saves');

 -- The RPC must never move an unrelated or multi-CN bill.
 BEGIN
   PERFORM update_consignment_with_billing(c, jsonb_build_object('billing_party_id', q), false, gen_random_uuid());
   RAISE EXCEPTION 'Unrelated bill move unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id = p FROM consignments WHERE id = c), 'unrelated bill cannot be moved');
 BEGIN
   PERFORM update_consignment_with_billing(c, jsonb_build_object('billing_party_id', foreign_party), true);
   RAISE EXCEPTION 'Foreign party update unexpectedly succeeded';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id = p FROM consignments WHERE id = c), 'foreign branch party rejected');
 BEGIN
   PERFORM update_consignment_with_billing(c, '{"id":"00000000-0000-0000-0000-000000000099"}');
   RAISE EXCEPTION 'Protected field update unexpectedly succeeded';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'Unsupported consignment field.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(EXISTS(SELECT 1 FROM consignments WHERE id = c), 'protected identifiers cannot be patched');
 PERFORM set_config('test.is_admin', 'false', true);
 BEGIN
   PERFORM update_consignment_with_billing(c, '{"cancel_cn":true}', true);
   RAISE EXCEPTION 'Non-admin update unexpectedly succeeded';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT NOT cancel_cn FROM consignments WHERE id = c), 'non-admin RPC rejected');
END;
$$;
ROLLBACK;
