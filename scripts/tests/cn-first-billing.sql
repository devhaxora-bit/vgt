-- Included by cn-billing.sql; uses its disposable fixtures and real integrity triggers.
ALTER TABLE parties ADD COLUMN code text, ADD COLUMN gstin text, ADD COLUMN address text;
ALTER TABLE consignments ADD COLUMN billing_party text, ADD COLUMN billing_party_code text,
 ADD COLUMN billing_party_gst text, ADD COLUMN billing_party_address text, ADD COLUMN updated_at timestamptz DEFAULT now();
ALTER TABLE party_billing_records ADD COLUMN assign_bill_number boolean DEFAULT false,
 ADD COLUMN extra_charge_items jsonb DEFAULT '[]', ADD COLUMN created_by uuid;
\ir ../../supabase/migrations/20261231000100_cn_first_bill_creation.sql
DO $$
DECLARE p uuid; q uuid; account uuid; c uuid; bill jsonb; payload jsonb; versions jsonb;
BEGIN
 PERFORM set_config('test.is_admin','true',true);
 INSERT INTO parties(name,code,address) VALUES('CN source','001','Source address') RETURNING id INTO p;
 INSERT INTO parties(name,code,address) VALUES('Bill recipient','002','Recipient address') RETURNING id INTO q;
 INSERT INTO party_ledger_accounts(party_id) VALUES(q) RETURNING id INTO account;
 INSERT INTO consignments(cn_no,billing_party_id) VALUES('80001',p) RETURNING id INTO c;
 SELECT jsonb_build_object(cn_no,updated_at) INTO versions FROM consignments WHERE id=c;
 payload:=jsonb_build_object('party_id',q,'party_ledger_account_id',account,'billing_date',current_date,
  'amount',100,'cn_total_amount',100,'added_other_charges_amount',0,'vehicle_cancel_items','[]'::jsonb,
  'vehicle_cancel_charges_total',0,'bill_ref_no','CN-FIRST-TEST','covered_cn_nos',ARRAY['80001'],
  'consignment_snapshot','[{"cn_no":"80001","total_amount":100}]'::jsonb,'branch_code','A',
  'created_by',auth.uid());
 BEGIN
  PERFORM create_cn_first_bill(payload||'{"amount":0}'::jsonb,versions);
  RAISE EXCEPTION 'Invalid bill unexpectedly saved';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Invalid bill unexpectedly saved' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id=p FROM consignments WHERE id=c)
  AND NOT EXISTS(SELECT FROM party_billing_records WHERE bill_ref_no='CN-FIRST-TEST'), 'failed CN-first bill rolls back party reassignment');
 BEGIN
  PERFORM create_cn_first_bill(payload,'{}');
  RAISE EXCEPTION 'Stale CN unexpectedly accepted';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true((SELECT billing_party_id=p FROM consignments WHERE id=c),'changed or missing CN version rejected without reassignment');
 bill:=create_cn_first_bill(payload,versions);
 PERFORM pg_temp.assert_true(bill->>'party_id'=q::text AND (bill->>'amount')::numeric=100
  AND (SELECT billing_party_id=q AND billing_party='Bill recipient' AND billing_party_code='002' AND billing_party_address='Recipient address' FROM consignments WHERE id=c),
  'CN-first bill and recipient fields commit together under the selected ledger');
 BEGIN
  PERFORM create_cn_first_bill(payload||'{"bill_ref_no":"CN-FIRST-SECOND"}'::jsonb,versions);
  RAISE EXCEPTION 'Already billed CN unexpectedly accepted';
 EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
 PERFORM pg_temp.assert_true(NOT EXISTS(SELECT FROM party_billing_records WHERE bill_ref_no='CN-FIRST-SECOND'),'already billed CN cannot be attached again');
 BEGIN
  PERFORM create_cn_first_bill(payload||'{"status":"CANCELLED"}'::jsonb,versions);
  RAISE EXCEPTION 'Extra fields unexpectedly accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Invalid bill fields.' THEN RAISE; END IF;
 END;
 PERFORM pg_temp.assert_true(true,'CN-first creation rejects protected fields');
END; $$;
