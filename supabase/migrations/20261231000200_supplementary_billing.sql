-- Supplementary documents store signed deltas. STANDARD amounts remain positive.
ALTER TABLE public.party_billing_records
 ADD COLUMN bill_type text NOT NULL DEFAULT 'STANDARD' CHECK(bill_type IN ('STANDARD','SUPPLEMENTARY')),
 ADD COLUMN parent_billing_record_id uuid REFERENCES public.party_billing_records(id) ON DELETE RESTRICT,
 ADD COLUMN parent_bill_ref_no text,
 ADD COLUMN parent_bill_snapshot jsonb,
 ADD COLUMN supplement_before jsonb,
 ADD COLUMN supplement_after jsonb,
 ADD COLUMN supplement_delta jsonb,
 ADD COLUMN supplement_revision text,
 ADD COLUMN creation_request_id uuid UNIQUE;
CREATE INDEX pbr_supplement_parent ON public.party_billing_records(parent_billing_record_id);
ALTER TABLE public.party_billing_records DROP CONSTRAINT party_billing_records_amount_check;
ALTER TABLE public.party_billing_records ADD CONSTRAINT pbr_document_amount CHECK(
 (bill_type='STANDARD' AND amount>0 AND parent_billing_record_id IS NULL) OR
 (bill_type='SUPPLEMENTARY' AND amount<>0 AND parent_billing_record_id IS NOT NULL));

CREATE TABLE public.bill_credit_applications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 credit_bill_id uuid NOT NULL REFERENCES public.party_billing_records ON DELETE RESTRICT,
 billing_record_id uuid NOT NULL REFERENCES public.party_billing_records ON DELETE RESTRICT,
 party_id uuid NOT NULL REFERENCES public.parties,
 amount numeric(14,2) NOT NULL CHECK(amount>0),
 status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','REVERSED')),
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by uuid REFERENCES auth.users,
 reversed_at timestamptz,
 CHECK(credit_bill_id<>billing_record_id)
);
ALTER TABLE public.bill_credit_applications ENABLE ROW LEVEL SECURITY;
CREATE POLICY bill_credit_read ON public.bill_credit_applications FOR SELECT TO authenticated
 USING(public.can_access_branch(public.party_branch_code(party_id)));
GRANT SELECT ON public.bill_credit_applications TO authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.bill_credit_applications FROM authenticated,anon;

-- Signed deltas are already included in ledger SUM(amount); applying a credit
-- to an invoice must not create another receipt or a second ledger reduction.
ALTER FUNCTION public.cbs_bill_settled(uuid,uuid) RENAME TO cbs_bill_receipt_settled;
CREATE FUNCTION public.cbs_bill_settled(p_bill uuid,p_skip uuid DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
 SELECT public.cbs_bill_receipt_settled(p_bill,p_skip)+COALESCE((SELECT sum(amount)
 FROM public.bill_credit_applications WHERE billing_record_id=p_bill AND status='ACTIVE'),0);
$$;
REVOKE ALL ON FUNCTION public.cbs_bill_settled(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.cbs_bill_settled(uuid,uuid) TO authenticated;

CREATE FUNCTION public.supplementary_bill_context(p_parent uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public AS $$
DECLARE parent public.party_billing_records; base jsonb:='{}'; current_charges jsonb; key text; value numeric; revision text; supplements jsonb; freight numeric;
BEGIN
 SELECT * INTO parent FROM public.party_billing_records WHERE id=p_parent;
 IF NOT FOUND OR NOT public.can_access_branch(parent.branch_code)
 OR NOT public.can_access_branch(public.party_branch_code(parent.party_id)) THEN
  RAISE EXCEPTION 'Original bill unavailable.' USING ERRCODE='42501'; END IF;
 IF parent.status<>'ACTIVE' OR parent.bill_type<>'STANDARD' THEN
  RAISE EXCEPTION 'Choose an active standard bill.'; END IF;
 IF parent.consignment_snapshot IS NULL OR jsonb_typeof(parent.consignment_snapshot)<>'array'
 OR jsonb_array_length(parent.consignment_snapshot)<>COALESCE(cardinality(parent.covered_cn_nos),0) THEN
  RAISE EXCEPTION 'Original bill snapshot needs repair before issuing a supplement.'; END IF;
 FOREACH key IN ARRAY ARRAY['unloading','detention','extra_km','loading','door_collection','door_delivery','traffic_challan','other_charges'] LOOP
  SELECT COALESCE(sum(COALESCE((r->>key)::numeric,0)),0) INTO value FROM jsonb_array_elements(parent.consignment_snapshot) r;
  IF key='other_charges' AND jsonb_array_length(parent.consignment_snapshot)>0
 AND (SELECT COALESCE(sum((r->>'total_amount')::numeric),0) FROM jsonb_array_elements(parent.consignment_snapshot) r)=parent.cn_total_amount+COALESCE(parent.added_other_charges_amount,0) THEN
  value:=value-COALESCE(parent.added_other_charges_amount,0);
 END IF;
  base:=base||jsonb_build_object(key,sign(value)*floor(abs(value)+0.499999999));
 END LOOP;
 base:=base||jsonb_build_object('added_other',sign(COALESCE(parent.added_other_charges_amount,0))*floor(abs(COALESCE(parent.added_other_charges_amount,0))+0.499999999),'vehicle_cancel',floor(COALESCE(parent.vehicle_cancel_charges_total,0)+0.499999999));
 current_charges:=base;
 FOR key IN SELECT jsonb_object_keys(base) LOOP
  SELECT COALESCE(sum(COALESCE((supplement_delta->>key)::numeric,0)),0) INTO value
  FROM public.party_billing_records WHERE parent_billing_record_id=p_parent AND status='ACTIVE';
  current_charges:=jsonb_set(current_charges,ARRAY[key],to_jsonb((base->>key)::numeric+value));
 END LOOP;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'bill_ref_no',bill_ref_no,'amount',amount,'status',status,'updated_at',updated_at) ORDER BY id),'[]')
 INTO supplements FROM public.party_billing_records WHERE parent_billing_record_id=p_parent;
 revision:=md5(to_jsonb(parent)::text||supplements::text);
 SELECT COALESCE(sum(COALESCE((r->>'freight')::numeric,0)),0) INTO freight FROM jsonb_array_elements(parent.consignment_snapshot) r;
 RETURN jsonb_build_object('parent',to_jsonb(parent),'charges',current_charges,'original_charges',base,'freight',freight,'revision',revision,'supplements',supplements);
END; $$;
REVOKE ALL ON FUNCTION public.supplementary_bill_context(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.supplementary_bill_context(uuid) TO authenticated;

-- This function is the only writer of credit applications. Lock the same party
-- account as CBS/legacy receipts before allocating to remaining debit invoices.
CREATE FUNCTION public.apply_available_bill_credits(p_party uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE credit public.party_billing_records; debit public.party_billing_records; remaining numeric; due numeric; applied numeric;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) OR NOT public.can_access_branch(public.party_branch_code(p_party)) THEN
  RAISE EXCEPTION 'Party credit access denied.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.party_ledger_accounts WHERE party_id=p_party FOR UPDATE;
 FOR credit IN SELECT * FROM public.party_billing_records WHERE party_id=p_party AND status='ACTIVE' AND amount<0 AND public.can_access_branch(branch_code) ORDER BY billing_date,id FOR UPDATE LOOP
  SELECT -credit.amount-COALESCE(sum(amount),0) INTO remaining FROM public.bill_credit_applications WHERE credit_bill_id=credit.id AND status='ACTIVE';
  FOR debit IN SELECT * FROM public.party_billing_records WHERE party_id=p_party AND status='ACTIVE' AND amount>0 AND branch_code=credit.branch_code AND public.can_access_branch(branch_code)
   ORDER BY (id=credit.parent_billing_record_id) DESC,billing_date,id FOR UPDATE LOOP
   EXIT WHEN remaining<=0;
   due:=GREATEST(0,debit.amount-public.cbs_bill_settled(debit.id));
   applied:=LEAST(remaining,due);
   IF applied>0 THEN
    INSERT INTO public.bill_credit_applications(credit_bill_id,billing_record_id,party_id,amount,created_by)
    VALUES(credit.id,debit.id,p_party,applied,auth.uid());
    remaining:=remaining-applied;
   END IF;
  END LOOP;
 END LOOP;
END; $$;
REVOKE ALL ON FUNCTION public.apply_available_bill_credits(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_available_bill_credits(uuid) TO authenticated;

CREATE FUNCTION public.issue_supplementary_bill(p_parent uuid,p_revision text,p_charges jsonb,p_date date,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE parent public.party_billing_records; context jsonb; key text; before_values jsonb; delta jsonb:='{}'; after_values jsonb:='{}'; total numeric:=0; value numeric; result public.party_billing_records; prefix text;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Admin access required.' USING ERRCODE='42501'; END IF;
 IF p_charges IS NULL OR jsonb_typeof(p_charges)<>'object' THEN RAISE EXCEPTION 'Enter supplementary charges.'; END IF;
 IF p_request IS NULL THEN RAISE EXCEPTION 'Request identity required.'; END IF;
 SELECT * INTO parent FROM public.party_billing_records WHERE id=p_parent;
 IF NOT FOUND OR NOT public.can_access_branch(parent.branch_code) OR NOT public.can_access_branch(public.party_branch_code(parent.party_id)) THEN
  RAISE EXCEPTION 'Original bill unavailable.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.party_ledger_accounts WHERE party_id=parent.party_id FOR UPDATE;
 SELECT * INTO parent FROM public.party_billing_records WHERE id=p_parent FOR UPDATE;
 SELECT * INTO result FROM public.party_billing_records WHERE creation_request_id=p_request;
 IF FOUND THEN
  IF result.parent_billing_record_id<>p_parent OR result.supplement_revision IS DISTINCT FROM p_revision OR result.supplement_after IS DISTINCT FROM p_charges OR result.billing_date IS DISTINCT FROM p_date THEN
   RAISE EXCEPTION 'Request was already used with different values.' USING ERRCODE='P0409'; END IF;
  RETURN to_jsonb(result);
 END IF;
 context:=public.supplementary_bill_context(p_parent);
 IF context->>'revision' IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Bill charges changed. Reload the original bill before saving.' USING ERRCODE='P0409'; END IF;
 IF p_date IS NULL OR p_date<parent.billing_date THEN RAISE EXCEPTION 'Supplementary date cannot be earlier than the original bill.'; END IF;
 IF NOT EXISTS(SELECT FROM public.parties WHERE id=parent.party_id AND is_active) THEN RAISE EXCEPTION 'Billing party is inactive.'; END IF;
 IF jsonb_typeof(p_charges)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p_charges))<>10 THEN RAISE EXCEPTION 'Enter all supplementary charge fields.'; END IF;
 before_values:=context->'charges';
 FOR key IN SELECT jsonb_object_keys(p_charges) LOOP
  IF NOT before_values ? key OR jsonb_typeof(p_charges->key)<>'number' THEN RAISE EXCEPTION 'Unsupported charge field: %',key; END IF;
  value:=(p_charges->>key)::numeric;
  IF value<0 OR value>999999999999 OR value<>trunc(value) THEN RAISE EXCEPTION 'Charges must be non-negative whole rupee amounts.'; END IF;
  after_values:=after_values||jsonb_build_object(key,value);
  value:=value-(before_values->>key)::numeric;
  delta:=delta||jsonb_build_object(key,value);total:=total+value;
 END LOOP;
 IF total=0 THEN RAISE EXCEPTION 'No net charge change to bill.'; END IF;
 prefix:='VZM/'||to_char(p_date-interval '3 months','YY')||'-'||to_char(p_date+interval '9 months','YY')||'/';
 INSERT INTO public.party_billing_records(party_ledger_account_id,party_id,branch_code,billing_date,
 amount,bill_ref_no,assign_bill_number,narration,covered_cn_nos,cn_total_amount,added_other_charges_amount,
 vehicle_cancel_items,vehicle_cancel_charges_total,consignment_snapshot,extra_charge_items,created_by,
 bill_type,parent_billing_record_id,parent_bill_ref_no,parent_bill_snapshot,supplement_before,supplement_after,supplement_delta,supplement_revision,creation_request_id,change_reason)
 VALUES(parent.party_ledger_account_id,parent.party_id,parent.branch_code,p_date,total,prefix,true,
 'Supplementary '||CASE WHEN total<0 THEN 'credit' ELSE 'bill' END||' against '||parent.bill_ref_no,NULL,0,total,
 '[]',0,'[]','[]',auth.uid(),'SUPPLEMENTARY',parent.id,parent.bill_ref_no,to_jsonb(parent),before_values,after_values,delta,p_revision,p_request,'Supplementary charges entered')
 RETURNING * INTO result;
 RETURN to_jsonb(result);
END; $$;
REVOKE ALL ON FUNCTION public.issue_supplementary_bill(uuid,text,jsonb,date,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_supplementary_bill(uuid,text,jsonb,date,uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.fn_validate_billing_record_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  distinct_cn_count integer := 0;
  matched_cn_count integer := 0;
  overlapping_bill_ref text;
  has_active_linked_payment boolean := false;
  normalized_vehicle_cancel_total numeric := 0;
  is_party_only_reassign boolean := false;
  input_count integer := 0;
  canonical_count integer := 0;
BEGIN
  IF NEW.bill_type = 'SUPPLEMENTARY' THEN RETURN NEW; END IF;
  IF NEW.covered_cn_nos IS NOT NULL THEN
    NEW.covered_cn_nos := ARRAY(
      SELECT trimmed_cn
      FROM (
        SELECT trim(cn_no) AS trimmed_cn, ord
        FROM unnest(NEW.covered_cn_nos) WITH ORDINALITY AS input(cn_no, ord)
        WHERE trim(cn_no) <> ''
      ) normalized
      ORDER BY ord
    );

    IF cardinality(NEW.covered_cn_nos) = 0 THEN
      NEW.covered_cn_nos := NULL;
    END IF;
  END IF;

  IF NEW.consignment_snapshot IS NULL THEN
    NEW.consignment_snapshot := '[]'::jsonb;
  END IF;

  IF jsonb_typeof(NEW.consignment_snapshot) <> 'array' THEN
    RAISE EXCEPTION 'consignment_snapshot must be a JSON array.';
  END IF;

  IF NEW.vehicle_cancel_items IS NULL THEN
    NEW.vehicle_cancel_items := '[]'::jsonb;
  END IF;

  IF jsonb_typeof(NEW.vehicle_cancel_items) <> 'array' THEN
    RAISE EXCEPTION 'vehicle_cancel_items must be a JSON array.';
  END IF;

  SELECT COALESCE(SUM(ROUND(COALESCE((item ->> 'charges')::numeric, 0), 2)), 0)
  INTO normalized_vehicle_cancel_total
  FROM jsonb_array_elements(NEW.vehicle_cancel_items) AS item
  WHERE COALESCE(trim(item ->> 'vehicle_no'), '') <> ''
     OR COALESCE(trim(item ->> 'from_station'), '') <> ''
     OR COALESCE(trim(item ->> 'to_station'), '') <> ''
     OR COALESCE(trim(item ->> 'cancellation_date'), '') <> ''
     OR COALESCE((item ->> 'charges')::numeric, 0) > 0;

  NEW.vehicle_cancel_charges_total := ROUND(COALESCE(normalized_vehicle_cancel_total, 0), 2);
  NEW.cn_total_amount := ROUND(COALESCE(NEW.cn_total_amount, 0), 2);
  NEW.added_other_charges_amount := ROUND(COALESCE(NEW.added_other_charges_amount, 0), 2);
  NEW.amount := ROUND(COALESCE(NEW.amount, 0), 2);

  IF NEW.amount <= 0 THEN
    RAISE EXCEPTION 'Billing record amount must be greater than zero.';
  END IF;

  IF ROUND(NEW.cn_total_amount + NEW.added_other_charges_amount + NEW.vehicle_cancel_charges_total, 2) <> NEW.amount THEN
    RAISE EXCEPTION 'Billing record amount must equal cn_total_amount plus added_other_charges_amount plus vehicle_cancel_charges_total.';
  END IF;

  is_party_only_reassign :=
    TG_OP = 'UPDATE'
    AND OLD.covered_cn_nos IS NOT DISTINCT FROM NEW.covered_cn_nos
    AND OLD.consignment_snapshot IS NOT DISTINCT FROM NEW.consignment_snapshot
    AND OLD.amount IS NOT DISTINCT FROM NEW.amount
    AND OLD.cn_total_amount IS NOT DISTINCT FROM NEW.cn_total_amount
    AND OLD.added_other_charges_amount IS NOT DISTINCT FROM NEW.added_other_charges_amount
    AND OLD.vehicle_cancel_items IS NOT DISTINCT FROM NEW.vehicle_cancel_items
    AND OLD.status IS NOT DISTINCT FROM NEW.status
    AND (
      OLD.party_id IS DISTINCT FROM NEW.party_id
      OR OLD.party_ledger_account_id IS DISTINCT FROM NEW.party_ledger_account_id
    );

  IF NEW.covered_cn_nos IS NULL OR cardinality(NEW.covered_cn_nos) = 0 THEN
    IF NEW.cn_total_amount <> 0 THEN
      RAISE EXCEPTION 'cn_total_amount must be zero when no covered CNs are linked.';
    END IF;

    IF jsonb_array_length(NEW.consignment_snapshot) <> 0 THEN
      RAISE EXCEPTION 'consignment_snapshot must be empty when no covered CNs are linked.';
    END IF;
  ELSE
    SELECT
      COUNT(*),
      COUNT(DISTINCT public.canonical_cn_key(cn_no))
    INTO input_count, canonical_count
    FROM unnest(NEW.covered_cn_nos) AS cn_no
    WHERE btrim(cn_no) <> '';

    IF input_count <> cardinality(NEW.covered_cn_nos)
       OR canonical_count <> input_count THEN
      RAISE EXCEPTION 'covered_cn_nos must not contain blank or equivalent duplicate CN numbers.';
    END IF;

    distinct_cn_count := canonical_count;

    IF NOT is_party_only_reassign THEN
      SELECT COUNT(*) INTO matched_cn_count
      FROM (
        SELECT DISTINCT public.canonical_cn_key(c.cn_no)
        FROM public.consignments c
        WHERE c.billing_party_id = NEW.party_id
          AND c.cancel_cn = false
          AND c.deleted_at IS NULL
          AND public.canonical_cn_key(c.cn_no) IN (
            SELECT public.canonical_cn_key(cn_no)
            FROM unnest(NEW.covered_cn_nos) AS cn_no
          )
      ) matched_cns;

      IF matched_cn_count <> distinct_cn_count THEN
        RAISE EXCEPTION 'Every covered CN must belong to the same billing party and remain active.';
      END IF;
    END IF;

    IF jsonb_array_length(NEW.consignment_snapshot) <> cardinality(NEW.covered_cn_nos) THEN
      RAISE EXCEPTION 'consignment_snapshot must include one row per covered CN.';
    END IF;

    -- GLOBAL across parties and branches (must bypass RLS), canonical CN match
    IF NEW.status = 'ACTIVE' THEN
      SELECT COALESCE(pbr.bill_ref_no, pbr.id::text)
      INTO overlapping_bill_ref
      FROM public.party_billing_records pbr
      WHERE pbr.status = 'ACTIVE'
        AND pbr.id IS DISTINCT FROM NEW.id
        AND EXISTS (
          SELECT 1
          FROM unnest(pbr.covered_cn_nos) AS existing_cn(cn_no)
          JOIN unnest(NEW.covered_cn_nos) AS incoming_cn(cn_no)
            ON public.canonical_cn_key(existing_cn.cn_no)
             = public.canonical_cn_key(incoming_cn.cn_no)
        )
      LIMIT 1;

      IF overlapping_bill_ref IS NOT NULL THEN
        RAISE EXCEPTION 'Covered CNs are already billed on active bill %.', overlapping_bill_ref;
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.party_payment_receipts ppr
      WHERE ppr.party_id = OLD.party_id
        AND ppr.status = 'ACTIVE'
        AND (
          ppr.related_billing_record_ids @> ARRAY[OLD.id]::uuid[]
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(ppr.bill_allocations, '[]'::jsonb)) AS allocation
            WHERE allocation ->> 'billing_record_id' = OLD.id::text
          )
        )
    )
    INTO has_active_linked_payment;

    IF has_active_linked_payment AND (
      OLD.amount IS DISTINCT FROM NEW.amount
      OR OLD.billing_date IS DISTINCT FROM NEW.billing_date
      OR OLD.billing_period_from IS DISTINCT FROM NEW.billing_period_from
      OR OLD.billing_period_to IS DISTINCT FROM NEW.billing_period_to
      OR OLD.bill_ref_no IS DISTINCT FROM NEW.bill_ref_no
      OR OLD.narration IS DISTINCT FROM NEW.narration
      OR OLD.covered_cn_nos IS DISTINCT FROM NEW.covered_cn_nos
      OR OLD.status IS DISTINCT FROM NEW.status
      OR OLD.cn_total_amount IS DISTINCT FROM NEW.cn_total_amount
      OR OLD.added_other_charges_amount IS DISTINCT FROM NEW.added_other_charges_amount
      OR OLD.vehicle_cancel_charges_total IS DISTINCT FROM NEW.vehicle_cancel_charges_total
      OR OLD.vehicle_cancel_items IS DISTINCT FROM NEW.vehicle_cancel_items
      OR OLD.consignment_snapshot IS DISTINCT FROM NEW.consignment_snapshot
    ) THEN
      RAISE EXCEPTION 'Bills with active linked payments cannot be edited or cancelled.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


CREATE OR REPLACE FUNCTION public.fn_protect_billing_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.bill_type='STANDARD' AND NEW.amount<=0) OR NEW.amount=0 THEN RAISE EXCEPTION 'Invalid billing amount.'; END IF;
 IF OLD.branch_code IS DISTINCT FROM NEW.branch_code THEN RAISE EXCEPTION 'Branch cannot be changed on a billing record.'; END IF;
 IF OLD.status='CANCELLED' AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Cancelled billing documents cannot be changed.'; END IF;
 RETURN NEW;
END; $$;

CREATE FUNCTION public.guard_supplementary_bill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE parent public.party_billing_records; key text; delta_total numeric:=0; remaining numeric; context jsonb;
BEGIN
 IF TG_OP='UPDATE' AND NEW.bill_type IS DISTINCT FROM OLD.bill_type THEN RAISE EXCEPTION 'Bill type cannot be changed after issue.'; END IF;
 IF NEW.bill_type='STANDARD' THEN
  IF TG_OP='UPDATE' AND EXISTS(SELECT FROM public.party_billing_records WHERE parent_billing_record_id=OLD.id AND status='ACTIVE')
   AND (to_jsonb(NEW)-'updated_at'-'change_reason') IS DISTINCT FROM (to_jsonb(OLD)-'updated_at'-'change_reason') THEN
   RAISE EXCEPTION 'Resolve active supplementary bills before changing the original bill.'; END IF;
  IF TG_OP='UPDATE' AND OLD.status='ACTIVE' AND NEW.status='CANCELLED' AND EXISTS(SELECT FROM public.bill_credit_applications WHERE billing_record_id=OLD.id AND status='ACTIVE') THEN
   RAISE EXCEPTION 'Cancel or reverse applied supplementary credits first.'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO parent FROM public.party_billing_records WHERE id=NEW.parent_billing_record_id FOR UPDATE;
 IF NOT FOUND OR parent.bill_type<>'STANDARD' OR parent.status<>'ACTIVE'
 OR parent.party_id<>NEW.party_id OR parent.party_ledger_account_id<>NEW.party_ledger_account_id OR parent.branch_code IS DISTINCT FROM NEW.branch_code THEN
  RAISE EXCEPTION 'Supplement must reference its active original billing party and branch.'; END IF;
 IF TG_OP='INSERT' THEN
  context:=public.supplementary_bill_context(parent.id);
  IF NEW.created_by IS DISTINCT FROM auth.uid() OR NEW.creation_request_id IS NULL OR NEW.supplement_before IS DISTINCT FROM context->'charges'
   OR NEW.supplement_revision IS DISTINCT FROM context->>'revision'
   OR NEW.parent_bill_snapshot IS DISTINCT FROM to_jsonb(parent) OR NEW.parent_bill_ref_no IS DISTINCT FROM parent.bill_ref_no THEN
   RAISE EXCEPTION 'Original bill or supplementary baseline changed. Reload before saving.' USING ERRCODE='P0409'; END IF;
 END IF;
 IF NEW.covered_cn_nos IS NOT NULL OR NEW.cn_total_amount<>0 OR NEW.consignment_snapshot<>'[]'::jsonb
 OR NEW.added_other_charges_amount IS DISTINCT FROM NEW.amount OR NEW.vehicle_cancel_charges_total IS DISTINCT FROM 0::numeric THEN
  RAISE EXCEPTION 'Supplementary bills must contain only the signed extra-charge difference.'; END IF;
 IF NEW.billing_date<parent.billing_date OR NEW.created_by IS NULL THEN RAISE EXCEPTION 'Invalid supplementary date or creator.'; END IF;
 IF jsonb_typeof(NEW.supplement_delta)<>'object' OR jsonb_typeof(NEW.supplement_after)<>'object' OR jsonb_typeof(NEW.supplement_before)<>'object'
 OR (SELECT count(*) FROM jsonb_object_keys(NEW.supplement_delta))<>10 THEN RAISE EXCEPTION 'Invalid supplementary charge snapshot.'; END IF;
 FOR key IN SELECT jsonb_object_keys(NEW.supplement_delta) LOOP
  IF NOT key=ANY(ARRAY['unloading','detention','extra_km','loading','door_collection','door_delivery','traffic_challan','other_charges','added_other','vehicle_cancel'])
  OR (NEW.supplement_after->>key)::numeric<0
  OR (NEW.supplement_after->>key)::numeric-(NEW.supplement_before->>key)::numeric IS DISTINCT FROM (NEW.supplement_delta->>key)::numeric THEN
   RAISE EXCEPTION 'Invalid supplementary charge change.'; END IF;
  delta_total:=delta_total+(NEW.supplement_delta->>key)::numeric;
 END LOOP;
 IF delta_total IS DISTINCT FROM NEW.amount THEN RAISE EXCEPTION 'Supplementary amount must match its charge changes.'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (to_jsonb(NEW)-'status'-'cancel_reason'-'cancelled_at'-'cancelled_by'-'change_reason'-'updated_at')
  IS DISTINCT FROM (to_jsonb(OLD)-'status'-'cancel_reason'-'cancelled_at'-'cancelled_by'-'change_reason'-'updated_at') THEN
   RAISE EXCEPTION 'Issued supplementary details are immutable. Cancel and issue a new supplement.'; END IF;
  IF OLD.status='ACTIVE' AND NEW.status='CANCELLED' THEN
   IF public.cbs_bill_receipt_settled(OLD.id)>0 OR EXISTS(SELECT FROM public.bill_credit_applications WHERE billing_record_id=OLD.id AND status='ACTIVE') THEN
    RAISE EXCEPTION 'Reverse linked settlements or applied credits before cancelling this supplement.'; END IF;
   FOR key IN SELECT jsonb_object_keys(OLD.supplement_delta) LOOP
    SELECT COALESCE(sum((supplement_delta->>key)::numeric),0) INTO remaining FROM public.party_billing_records
     WHERE parent_billing_record_id=parent.id AND status='ACTIVE' AND id<>OLD.id;
    remaining:=remaining+COALESCE((public.supplementary_bill_context(parent.id)->'original_charges'->>key)::numeric,0);
    IF remaining<0 THEN RAISE EXCEPTION 'Later supplementary reductions depend on this charge. Cancel those first.'; END IF;
   END LOOP;
   UPDATE public.bill_credit_applications SET status='REVERSED',reversed_at=now() WHERE credit_bill_id=OLD.id AND status='ACTIVE';
  END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER aa_guard_supplementary_bill BEFORE INSERT OR UPDATE ON public.party_billing_records
FOR EACH ROW EXECUTE FUNCTION public.guard_supplementary_bill();
CREATE FUNCTION public.settle_supplementary_credit() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF NEW.status='ACTIVE' AND EXISTS(SELECT FROM public.party_billing_records WHERE party_id=NEW.party_id AND status='ACTIVE' AND amount<0) THEN PERFORM public.apply_available_bill_credits(NEW.party_id); END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER zz_settle_supplementary_credit AFTER INSERT ON public.party_billing_records
FOR EACH ROW EXECUTE FUNCTION public.settle_supplementary_credit();

-- Catch every collection path, including legacy related-bill-only receipts.
CREATE FUNCTION public.guard_supplementary_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.status='ACTIVE' AND EXISTS(SELECT FROM public.party_billing_records b WHERE b.amount<0
  AND (b.id=ANY(COALESCE(NEW.related_billing_record_ids,'{}')) OR EXISTS(SELECT FROM jsonb_array_elements(COALESCE(NEW.bill_allocations,'[]')) a WHERE a->>'billing_record_id'=b.id::text))) THEN
  RAISE EXCEPTION 'Supplementary credit documents cannot receive payments.'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER aa_supplementary_payment BEFORE INSERT OR UPDATE ON public.party_payment_receipts
FOR EACH ROW EXECUTE FUNCTION public.guard_supplementary_payment();
NOTIFY pgrst,'reload schema';

create or replace function public.cbs_mr_document(p_branch text,p_kind text,p_id uuid,p_skip uuid default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
 c consignments%rowtype; b party_billing_records%rowtype; party parties%rowtype;
 numbers text[]; total numeric; settled numeric := 0; collected numeric; charges jsonb;
 ref text; d date; payer text; code text; phone text; gst text; billed text;
begin
 if can_access_branch(p_branch) is not true then raise exception 'Branch unavailable'; end if;
 if p_kind='CN' then
   select * into strict c from consignments where id=p_id and booking_branch=p_branch and deleted_at is null and status<>'CANCELLED';
   numbers:=array[c.cn_no]; ref:=c.cn_no; d:=c.bkg_date; total:=c.total_freight;
   select coalesce(nullif(bill_ref_no,''),'existing bill') into billed from party_billing_records
     where branch_code=p_branch and status='ACTIVE' and c.cn_no=any(covered_cn_nos) limit 1;
   payer:=coalesce(nullif(c.billing_party,''),case when c.bkg_basis='TOPAY' then c.consignee_name else c.consignor_name end);
   code:=coalesce(nullif(c.billing_party_code,''),case when c.bkg_basis='TOPAY' then c.consignee_code else c.consignor_code end);
   gst:=coalesce(nullif(c.billing_party_gst,''),case when c.bkg_basis='TOPAY' then c.consignee_gst else c.consignor_gst end);
   phone:=case when payer=c.consignee_name then c.consignee_mobile when payer=c.consignor_name then c.consignor_mobile end;
   select * into party from parties where id=c.billing_party_id;
 elsif p_kind='BILL' then
   select * into strict b from party_billing_records where id=p_id and branch_code=p_branch and status='ACTIVE';
   if b.amount<0 then raise exception 'Supplementary credits cannot be collected as payments'; end if;
   numbers:=b.covered_cn_nos; ref:=coalesce(nullif(b.bill_ref_no,''),left(b.id::text,8)); d:=b.billing_date; total:=b.amount;
   select * into party from parties where id=b.party_id;
   settled:=cbs_bill_settled(b.id);
 else raise exception 'Choose CN or bill'; end if;
 select jsonb_build_object('basic',sum(basic_freight),'loading',sum(mhc_charges),'unloading',sum(unload_charges),
   'retention',sum(retention_charges),'extraKm',sum(extra_km_charges),'collection',sum(door_coll_charges),
   'delivery',sum(door_del_charges),'traffic',sum(traffic_challan_charges),'other',sum(other_charges),
   'advance',sum(advance_amount)) into charges
 from consignments where booking_branch=p_branch and cn_no=any(numbers) and deleted_at is null and status<>'CANCELLED';
 if p_kind='BILL' and b.bill_type='SUPPLEMENTARY' then
 charges:=jsonb_build_object('basic',0,'loading',coalesce((b.supplement_delta->>'loading')::numeric,0),
 'unloading',coalesce((b.supplement_delta->>'unloading')::numeric,0),'retention',coalesce((b.supplement_delta->>'detention')::numeric,0),
 'extraKm',coalesce((b.supplement_delta->>'extra_km')::numeric,0),'collection',coalesce((b.supplement_delta->>'door_collection')::numeric,0),
 'delivery',coalesce((b.supplement_delta->>'door_delivery')::numeric,0),'traffic',coalesce((b.supplement_delta->>'traffic_challan')::numeric,0),
 'other',coalesce((b.supplement_delta->>'other_charges')::numeric,0)+coalesce((b.supplement_delta->>'added_other')::numeric,0)+coalesce((b.supplement_delta->>'vehicle_cancel')::numeric,0),'advance',0);
 end if;
 select coalesce(sum(e.amount),0) into collected from cbs_entries e join cbs_statements s on s.id=e.statement_id
 where (p_kind='CN' or not exists(select from party_payment_receipts p where p.cbs_mr_id=e.mr_id or p.cbs_adjustment_id=e.adjustment_id))
 and s.branch_code=p_branch and e.id is distinct from p_skip and e.direction='RECEIPT' and
 ((e.source_type=p_kind and e.source_id=p_id) or
  (p_kind='BILL' and e.source_type='CN' and e.source_id in
    (select id from consignments where booking_branch=p_branch and cn_no=any(numbers))));
 if p_kind='CN' then settled:=coalesce(c.advance_amount,0); end if;
 return jsonb_build_object('id',p_id,'ref',ref,'date',d,'party',coalesce(party.name,payer),'code',coalesce(party.code,code),
   'phone',coalesce(party.phone,phone),'gst',coalesce(party.gstin,gst),'charges',charges,'total',ceil(round(total,2)-0.50),
   'covered',numbers,'billed',billed,'previous',settled+collected,'due',greatest(0,ceil(round(total-settled-collected,2)-0.50)));
end $$;

NOTIFY pgrst,'reload schema';

-- Remove credit documents from CBS search as well as its detail/collection API.
DO $$
DECLARE definition text;
BEGIN
 IF to_regprocedure('public.cbs_source_search(text,text,text,integer)') IS NOT NULL THEN
  SELECT pg_get_functiondef('public.cbs_source_search(text,text,text,integer)'::regprocedure) INTO definition;
  IF position('WHERE p_type=''BILL'' AND b.branch_code=p_branch AND b.status=''ACTIVE''' in definition)>0 THEN
   definition:=replace(definition,'WHERE p_type=''BILL'' AND b.branch_code=p_branch AND b.status=''ACTIVE''',
    'WHERE p_type=''BILL'' AND b.branch_code=p_branch AND b.status=''ACTIVE'' AND b.amount>0');
   EXECUTE definition;
  ELSE RAISE EXCEPTION 'CBS source search definition changed; review credit filtering before migration.';
  END IF;
 END IF;
END; $$;
NOTIFY pgrst,'reload schema';
