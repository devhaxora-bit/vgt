-- Runs inside the empty disposable CN billing fixtures, using production functions.
CREATE TABLE auth.users(id uuid PRIMARY KEY);
INSERT INTO auth.users VALUES('00000000-0000-0000-0000-000000000001');
ALTER TABLE party_billing_records ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now();
ALTER TABLE party_billing_records ADD CONSTRAINT party_billing_records_amount_check CHECK(amount>0);
ALTER TABLE parties ADD COLUMN phone text;
ALTER TABLE party_payment_receipts ADD COLUMN amount numeric DEFAULT 0, ADD COLUMN cbs_statement_id uuid;
CREATE TABLE bill_number_counters(prefix text PRIMARY KEY,last_number numeric);
\i :supplement_deps
CREATE TRIGGER assign_billing_reference BEFORE INSERT OR UPDATE OF bill_ref_no ON party_billing_records FOR EACH ROW EXECUTE FUNCTION assign_billing_reference();
\ir ../../supabase/migrations/20261231000200_supplementary_billing.sql
\i :receipt_guard
CREATE TRIGGER trg_protect_billing_record BEFORE UPDATE ON party_billing_records FOR EACH ROW EXECUTE FUNCTION fn_protect_billing_record();
DO $$
DECLARE p uuid; q uuid; acc uuid; c uuid; parent uuid; context jsonb; charges jsonb; result jsonb; debit uuid; credit uuid; token uuid:=gen_random_uuid(); balance numeric; before_cn jsonb;
BEGIN
 PERFORM set_config('test.is_admin','true',true);
 INSERT INTO parties(name,code) VALUES('Supplement test','003') RETURNING id INTO p;
 INSERT INTO party_ledger_accounts(party_id) VALUES(p) RETURNING id INTO acc;
 INSERT INTO consignments(cn_no,billing_party_id) VALUES('90001',p) RETURNING id INTO c;
 SELECT to_jsonb(cn) INTO before_cn FROM consignments cn WHERE id=c;
 INSERT INTO party_billing_records(party_ledger_account_id,party_id,branch_code,billing_date,amount,cn_total_amount,covered_cn_nos,consignment_snapshot,created_by)
 VALUES(acc,p,'A',current_date,10000,10000,ARRAY['90001'],'[{"cn_no":"90001","freight":8000,"unloading":1000,"detention":1000,"total_amount":10000}]',auth.uid()) RETURNING id INTO parent;
 context:=supplementary_bill_context(parent);
 PERFORM pg_temp.assert_true((context->'charges'->>'unloading')::numeric=1000 AND (context->>'freight')::numeric=8000,'supplement baseline comes from saved bill charges with locked freight');
 charges:=context->'charges'||'{"unloading":1500,"detention":2000}'::jsonb;
 result:=issue_supplementary_bill(parent,context->>'revision',charges,current_date,token);
 debit:=(result->>'id')::uuid;
 PERFORM pg_temp.assert_true((result->>'amount')::numeric=1500 AND result->>'bill_type'='SUPPLEMENTARY' AND result->>'parent_billing_record_id'=parent::text,'positive supplement records only the 1500 difference against its parent');
 PERFORM pg_temp.assert_true((SELECT to_jsonb(cn)=before_cn FROM consignments cn WHERE id=c)
 AND (SELECT amount=10000 AND cn_total_amount=10000 FROM party_billing_records WHERE id=parent),'issuing a supplement leaves CN and original bill charges unchanged');
 PERFORM pg_temp.assert_true((issue_supplementary_bill(parent,context->>'revision',charges,current_date,token)->>'id')::uuid=debit,'identical request retry returns the same supplement');
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',charges,current_date,gen_random_uuid());
  RAISE EXCEPTION 'Stale supplementary baseline accepted';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true(true,'stale supplementary baseline rejected');
 context:=supplementary_bill_context(parent);
 charges:=context->'charges'||'{"unloading":1000,"detention":1000}'::jsonb;
 result:=issue_supplementary_bill(parent,context->>'revision',charges,current_date,gen_random_uuid());
 credit:=(result->>'id')::uuid;
 PERFORM pg_temp.assert_true((result->>'amount')::numeric=-1500,'reducing charge prices issues a signed supplementary credit');
 PERFORM pg_temp.assert_true(cbs_bill_settled(parent)=1500 AND cbs_bill_receipt_settled(parent)=0,'credit applies to original invoice without creating a payment receipt');
 SELECT sum(amount) INTO balance FROM party_billing_records WHERE party_id=p AND status='ACTIVE';
 PERFORM pg_temp.assert_true(balance=10000 AND (SELECT count(*) FROM party_payment_receipts WHERE party_id=p)=0,'net ledger includes debit and credit once without treating credit as cash');
 BEGIN
  INSERT INTO party_payment_receipts(party_id,related_billing_record_ids) VALUES(p,ARRAY[credit]);
  RAISE EXCEPTION 'Credit payment accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Supplementary credit documents cannot receive payments.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'credit documents cannot receive payments');
 BEGIN
  INSERT INTO party_payment_receipts(party_id,amount,bill_allocations,related_billing_record_ids)
  VALUES(p,9000,jsonb_build_array(jsonb_build_object('billing_record_id',parent,'settled_amount',9000)),ARRAY[parent]);
  RAISE EXCEPTION 'Collection ignored applied credit';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Bill balance changed. Reload the ledger before collecting payment.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'receipt posting cannot collect beyond the credit-reduced invoice due');
 BEGIN
  UPDATE party_billing_records SET amount=11000,cn_total_amount=11000 WHERE id=parent;
  RAISE EXCEPTION 'Original bill edit accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Resolve active supplementary bills before changing the original bill.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'original bill edits blocked while active supplements depend on it');
 context:=supplementary_bill_context(parent);
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',context->'charges'||'{"freight":1}',current_date,gen_random_uuid());
  RAISE EXCEPTION 'Freight override accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Freight override accepted' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'freight field cannot be submitted or changed');
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',context->'charges',current_date,gen_random_uuid());
  RAISE EXCEPTION 'Zero change accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'No net charge change to bill.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'zero net changes are rejected');
 context:=supplementary_bill_context(parent);
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',context->'charges'||'{"unloading":-1}',current_date,gen_random_uuid());
  RAISE EXCEPTION 'Negative charge accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Negative charge accepted' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'charge values cannot be negative even when the difference is a credit');
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',context->'charges'||'{"unloading":123.5}',current_date,gen_random_uuid());
  RAISE EXCEPTION 'Fractional charge accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Fractional charge accepted' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'whole-rupee supplementary charges are enforced server-side');
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',context->'charges'||'{"unloading":123}',current_date-1,gen_random_uuid());
  RAISE EXCEPTION 'Earlier supplementary date accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Supplementary date cannot be earlier than the original bill.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'supplementary date cannot precede its original bill');
 PERFORM set_config('test.is_admin','false',true);
 BEGIN
  PERFORM issue_supplementary_bill(parent,context->>'revision',context->'charges',current_date,gen_random_uuid());
  RAISE EXCEPTION 'Non-admin issue accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('test.is_admin','true',true);
 PERFORM pg_temp.assert_true(true,'only authorized admins can issue supplementary bills');
 UPDATE party_billing_records SET status='CANCELLED',cancel_reason='Supplement cancelled',cancelled_by=auth.uid(),cancelled_at=now() WHERE id=credit;
 PERFORM pg_temp.assert_true(cbs_bill_settled(parent)=0 AND EXISTS(SELECT FROM bill_credit_applications WHERE credit_bill_id=credit AND status='REVERSED'),'cancelling credit reverses its applications and restores invoice due');
 context:=supplementary_bill_context(parent);
 -- Mark original/debit settled with actual receipts, then credit must remain available.
 INSERT INTO party_payment_receipts(party_id,related_billing_record_ids,amount) VALUES(p,ARRAY[parent],10000),(p,ARRAY[debit],1500);
 charges:=context->'charges'||'{"unloading":1000,"detention":1000}'::jsonb;
 result:=issue_supplementary_bill(parent,context->>'revision',charges,current_date,gen_random_uuid());
 PERFORM pg_temp.assert_true((result->>'amount')::numeric=-1500 AND NOT EXISTS(SELECT FROM bill_credit_applications WHERE credit_bill_id=(result->>'id')::uuid AND status='ACTIVE'),'credit after full payment remains unapplied party credit');
 SELECT (SELECT sum(amount) FROM party_billing_records WHERE party_id=p AND status='ACTIVE')-(SELECT sum(amount) FROM party_payment_receipts WHERE party_id=p AND status='ACTIVE') INTO balance;
 PERFORM pg_temp.assert_true(balance=-1500,'fully paid bill plus supplementary reduction produces a negative party balance');
 INSERT INTO parties(name,code) VALUES('Charge only supplementary test','004') RETURNING id INTO q;
 INSERT INTO party_ledger_accounts(party_id) VALUES(q) RETURNING id INTO acc;
 INSERT INTO party_billing_records(party_ledger_account_id,party_id,branch_code,billing_date,amount,cn_total_amount,added_other_charges_amount,consignment_snapshot,created_by)
 VALUES(acc,q,'A',current_date,1000,0,1000,'[]',auth.uid()) RETURNING id INTO parent;
 context:=supplementary_bill_context(parent);
 PERFORM pg_temp.assert_true((context->'charges'->>'other_charges')::numeric=0 AND (context->'charges'->>'added_other')::numeric=1000,'charge-only standard bill baseline does not invent negative other charges');
 charges:=context->'charges'||'{"added_other":800}';
 result:=issue_supplementary_bill(parent,context->>'revision',charges,current_date,gen_random_uuid());
 PERFORM pg_temp.assert_true((result->>'amount')::numeric=-200,'supplementary reduction works for a charge-only original bill');
END; $$;
