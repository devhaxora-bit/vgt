-- Changing Bill To and attaching CNs must commit together. Never detach an
-- already-billed CN or leave a reassignment behind when bill creation fails.
CREATE OR REPLACE FUNCTION public.create_cn_first_bill(p_record jsonb, p_cn_versions jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
 target public.parties;
 record public.party_billing_records;
 cn public.consignments;
 cn_number text;
 matched integer := 0;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
  RAISE EXCEPTION 'Admin access required.' USING ERRCODE='42501';
 END IF;
 IF p_record IS NULL OR jsonb_typeof(p_record)<>'object' OR EXISTS (
  SELECT 1 FROM jsonb_object_keys(p_record) key WHERE key <> ALL(ARRAY[
   'party_ledger_account_id','party_id','billing_date','billing_period_from','billing_period_to',
   'amount','bill_ref_no','assign_bill_number','narration','covered_cn_nos','cn_total_amount',
   'added_other_charges_amount','vehicle_cancel_items','vehicle_cancel_charges_total',
   'consignment_snapshot','extra_charge_items','branch_code','created_by'])
 ) THEN RAISE EXCEPTION 'Invalid bill fields.'; END IF;
 record := jsonb_populate_record(NULL::public.party_billing_records,p_record);
 SELECT * INTO target FROM public.parties WHERE id=record.party_id AND is_active;
 IF NOT FOUND OR NOT public.can_access_branch(target.branch_code)
    OR NOT public.can_access_branch(record.branch_code) THEN
  RAISE EXCEPTION 'Billing party unavailable for your branch.' USING ERRCODE='42501';
 END IF;
 IF record.created_by IS DISTINCT FROM auth.uid() OR NOT EXISTS(
  SELECT 1 FROM public.party_ledger_accounts WHERE id=record.party_ledger_account_id AND party_id=target.id
 ) THEN RAISE EXCEPTION 'Invalid billing ledger or creator.'; END IF;
 -- Match exactly the canonical locking order used by bill coverage guards.
 PERFORM pg_advisory_xact_lock(hashtextextended(k,0)) FROM (
  SELECT DISTINCT public.canonical_cn_key(n) k FROM unnest(record.covered_cn_nos) n ORDER BY 1
 ) keys;
 IF EXISTS(SELECT 1 FROM public.find_active_bills_covering_cns(record.covered_cn_nos,NULL)) THEN
  RAISE EXCEPTION 'A selected CN was already billed. Reload the CN list.' USING ERRCODE='P0409';
 END IF;
 FOR cn_number IN SELECT n FROM unnest(record.covered_cn_nos) n LOOP
  SELECT * INTO cn FROM public.consignments WHERE cn_no=cn_number
   AND cancel_cn=false AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.can_access_branch(cn.booking_branch) THEN
   RAISE EXCEPTION 'Selected CN unavailable: %',cn_number USING ERRCODE='P0409';
  END IF;
  IF (p_cn_versions->>cn_number)::timestamptz IS DISTINCT FROM cn.updated_at THEN
   RAISE EXCEPTION 'CN changed during bill creation. Reload and retry: %',cn_number USING ERRCODE='P0409';
  END IF;
  UPDATE public.consignments SET billing_party_id=target.id,billing_party=target.name,
   billing_party_code=target.code,billing_party_gst=target.gstin,billing_party_address=target.address,
   change_reason='Billing party selected during bill creation'
  WHERE id=cn.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CN billing party update denied.'; END IF;
  matched:=matched+1;
 END LOOP;
 IF matched<>COALESCE(cardinality(record.covered_cn_nos),0) THEN RAISE EXCEPTION 'Invalid selected CNs.'; END IF;
 -- Omitted columns retain defaults, particularly id/status/timestamps.
 INSERT INTO public.party_billing_records(
  party_ledger_account_id,party_id,billing_date,billing_period_from,billing_period_to,
  amount,bill_ref_no,assign_bill_number,narration,covered_cn_nos,cn_total_amount,
  added_other_charges_amount,vehicle_cancel_items,vehicle_cancel_charges_total,
  consignment_snapshot,extra_charge_items,branch_code,created_by)
 VALUES(record.party_ledger_account_id,record.party_id,record.billing_date,record.billing_period_from,record.billing_period_to,
  record.amount,record.bill_ref_no,COALESCE(record.assign_bill_number,false),record.narration,record.covered_cn_nos,record.cn_total_amount,
  record.added_other_charges_amount,record.vehicle_cancel_items,record.vehicle_cancel_charges_total,
  record.consignment_snapshot,record.extra_charge_items,record.branch_code,record.created_by)
 RETURNING * INTO record;
 RETURN to_jsonb(record);
END; $$;
REVOKE ALL ON FUNCTION public.create_cn_first_bill(jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_cn_first_bill(jsonb,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
