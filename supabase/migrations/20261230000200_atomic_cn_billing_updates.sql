-- Keep CN changes and bill coverage/amount changes in a single transaction.
-- SECURITY INVOKER preserves RLS; explicit access checks also protect the
-- SECURITY DEFINER reassignment function called from this entry point.
CREATE OR REPLACE FUNCTION public.update_consignment_with_billing(
  p_consignment_id uuid,
  p_patch jsonb,
  p_remove_from_bills boolean DEFAULT false,
  p_move_bill_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  original public.consignments;
  updated public.consignments;
  bill public.party_billing_records;
  new_party_id uuid;
  cancelling boolean;
  party_changing boolean;
  bill_ids uuid[];
  rows_json jsonb;
  kept_rows jsonb;
  row_sum numeric;
  new_cn_total numeric;
  new_amount numeric;
  added numeric;
  allocation_index integer;
  assignments text;
  locked_cn_key text;
  reason text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Admin access required.' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' OR p_patch = '{}'::jsonb THEN
    RAISE EXCEPTION 'A consignment update is required.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_patch) AS input(key)
    WHERE key <> ALL (ARRAY[
      'cn_no',
      'bkg_date',
      'booking_branch',
      'dest_branch',
      'loading_point',
      'delivery_point',
      'delivery_type',
      'distance_km',
      'owner_risk',
      'door_collection',
      'cancel_cn',
      'bkg_basis',
      'consignor_name',
      'consignor_code',
      'consignor_gst',
      'consignor_address',
      'consignor_pincode',
      'consignor_mobile',
      'consignor_email',
      'consignee_name',
      'consignee_code',
      'consignee_gst',
      'consignee_address',
      'consignee_pincode',
      'consignee_mobile',
      'consignee_email',
      'billing_party',
      'billing_party_code',
      'billing_party_gst',
      'billing_party_address',
      'billing_branch',
      'no_of_pkg',
      'total_qty',
      'is_loose',
      'packages',
      'goods_value',
      'hsn_desc',
      'goods_desc',
      'actual_weight',
      'charged_weight',
      'load_unit',
      'dimension_l',
      'dimension_w',
      'dimension_h',
      'volume',
      'private_mark',
      'freight_pending',
      'freight_rate',
      'basic_freight',
      'unload_charges',
      'retention_charges',
      'extra_km_charges',
      'mhc_charges',
      'door_coll_charges',
      'door_del_charges',
      'traffic_challan_charges',
      'other_charges',
      'total_freight',
      'advance_amount',
      'balance_amount',
      'invoice_no',
      'invoice_date',
      'invoice_amount',
      'invoices',
      'eway_bill',
      'eway_from_date',
      'eway_to_date',
      'insurance_company',
      'policy_no',
      'policy_date',
      'policy_amount',
      'po_no',
      'po_date',
      'stf_no',
      'stf_date',
      'stf_valid_upto',
      'business_type',
      'transport_mode',
      'doc_prepared_by',
      'vehicle_no',
      'remarks',
      'amount_in_words',
      'parent_cn_id',
      'freight_included',
      'billing_party_id'
    ])
  ) THEN
    RAISE EXCEPTION 'Unsupported consignment field.';
  END IF;

  -- Use the same canonical-key lock as active bill writes. Read the row again
  -- after locking so concurrent CN edits cannot apply stale party/coverage data.
  SELECT * INTO original FROM public.consignments WHERE id = p_consignment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consignment not found.'; END IF;
  locked_cn_key := public.canonical_cn_key(original.cn_no);
  PERFORM pg_advisory_xact_lock(hashtextextended(locked_cn_key, 0));
  SELECT * INTO original FROM public.consignments WHERE id = p_consignment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Consignment not found.'; END IF;
  IF public.canonical_cn_key(original.cn_no) IS DISTINCT FROM locked_cn_key THEN
    RAISE EXCEPTION 'CN number changed during this edit. Reload and retry.' USING ERRCODE = 'P0409';
  END IF;
  IF NOT public.can_access_branch(original.booking_branch)
     OR NOT public.can_access_branch(COALESCE(p_patch->>'booking_branch', original.booking_branch)) THEN
    RAISE EXCEPTION 'Consignment branch access denied.' USING ERRCODE = '42501';
  END IF;

  new_party_id := CASE WHEN p_patch ? 'billing_party_id'
    THEN (p_patch->>'billing_party_id')::uuid ELSE original.billing_party_id END;
  cancelling := COALESCE((p_patch->>'cancel_cn')::boolean, original.cancel_cn) AND NOT original.cancel_cn;
  party_changing := new_party_id IS DISTINCT FROM original.billing_party_id;
  IF party_changing AND new_party_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.parties p WHERE p.id = new_party_id
      AND p.is_active AND public.can_access_branch(p.branch_code)
  ) THEN
    RAISE EXCEPTION 'New billing party is unavailable for your branch.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO bill_ids
  FROM public.find_active_bills_covering_cns(ARRAY[original.cn_no], NULL);

  IF cardinality(bill_ids) > 0 AND p_patch ? 'cn_no'
     AND public.canonical_cn_key(p_patch->>'cn_no') IS DISTINCT FROM public.canonical_cn_key(original.cn_no) THEN
    RAISE EXCEPTION 'A CN on an active bill cannot be renumbered. Remove it from the bill first.' USING ERRCODE = 'P0409';
  END IF;
  IF p_move_bill_id IS NOT NULL AND (p_remove_from_bills OR cancelling OR NOT party_changing OR new_party_id IS NULL) THEN
    RAISE EXCEPTION 'Moving a bill requires a billing-party change without cancellation or removal.';
  END IF;
  IF (cancelling OR party_changing) AND cardinality(bill_ids) > 0
     AND NOT p_remove_from_bills AND p_move_bill_id IS NULL THEN
    RAISE EXCEPTION 'CN is covered by an active bill. Confirm removing the CN or moving its bill.' USING ERRCODE = 'P0409';
  END IF;

  reason := CASE WHEN cancelling THEN 'CN cancelled; removed from bill'
    ELSE 'CN billing party changed; removed from old bill' END;
  IF p_move_bill_id IS NOT NULL THEN
    IF cardinality(bill_ids) <> 1 OR NOT (p_move_bill_id = ANY(bill_ids)) THEN
      RAISE EXCEPTION 'The selected bill does not cover this CN.' USING ERRCODE = 'P0409';
    END IF;
    SELECT * INTO bill FROM public.party_billing_records WHERE id = p_move_bill_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Bill not accessible.' USING ERRCODE = '42501'; END IF;
    IF NOT public.can_access_branch(bill.branch_code)
       OR NOT public.can_access_branch(public.party_branch_code(bill.party_id)) THEN
      RAISE EXCEPTION 'Bill branch access denied.' USING ERRCODE = '42501';
    END IF;
    IF cardinality(bill.covered_cn_nos) <> 1 OR bill.party_id IS DISTINCT FROM original.billing_party_id THEN
      RAISE EXCEPTION 'Only the single-CN bill belonging to this billing party can be moved.' USING ERRCODE = 'P0409';
    END IF;
    -- Any failure (including mixed-bill payments) rolls back the CN and bill.
    PERFORM public.fn_reassign_billing_record_party(
      bill.id, original.billing_party_id, new_party_id, true,
      'Billing party corrected from CN ' || original.cn_no
    );
  ELSIF p_remove_from_bills AND (cancelling OR party_changing) THEN
    FOREACH p_move_bill_id IN ARRAY bill_ids LOOP
      SELECT * INTO bill FROM public.party_billing_records WHERE id = p_move_bill_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Bill not accessible.' USING ERRCODE = '42501'; END IF;
      IF bill.status <> 'ACTIVE' THEN
        RAISE EXCEPTION 'Bill changed during this edit. Reload and retry.' USING ERRCODE = 'P0409';
      END IF;
      IF NOT public.can_access_branch(bill.branch_code) THEN
        RAISE EXCEPTION 'Bill branch access denied.' USING ERRCODE = '42501';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.party_payment_receipts r
        WHERE r.status = 'ACTIVE' AND (
          r.related_billing_record_ids @> ARRAY[bill.id]
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.bill_allocations, '[]')) a
            WHERE a->>'billing_record_id' = bill.id::text)
        )
      ) THEN
        RAISE EXCEPTION 'Reverse active linked payments before removing this CN from its bill.' USING ERRCODE = 'P0409';
      END IF;
      rows_json := bill.consignment_snapshot;
      IF rows_json IS NULL OR jsonb_typeof(rows_json) <> 'array'
         OR jsonb_array_length(rows_json) <> cardinality(bill.covered_cn_nos)
         OR EXISTS (
           SELECT 1 FROM unnest(bill.covered_cn_nos) cn
           WHERE (SELECT count(*) FROM jsonb_array_elements(rows_json) r
             WHERE public.canonical_cn_key(r->>'cn_no') = public.canonical_cn_key(cn)) <> 1
         ) THEN
        RAISE EXCEPTION 'Bill snapshot is incomplete. Repair the bill before removing a CN.';
      END IF;
      added := COALESCE(bill.added_other_charges_amount, 0);
      SELECT COALESCE(sum((r->>'total_amount')::numeric), 0) INTO row_sum
      FROM jsonb_array_elements(rows_json) r;
      -- Bill-level extras are embedded in the last billable snapshot row.
      -- Older all-included snapshots may leave these extras outside the rows.
      IF round(row_sum, 2) = round(bill.cn_total_amount + added, 2) AND added <> 0 THEN
        SELECT COALESCE(max(ord) FILTER (WHERE NOT COALESCE((r->>'freight_included')::boolean, false)), max(ord))::integer
        INTO allocation_index FROM jsonb_array_elements(rows_json) WITH ORDINALITY t(r, ord);
        rows_json := jsonb_set(rows_json, ARRAY[(allocation_index - 1)::text, 'total_amount'],
          to_jsonb((rows_json->(allocation_index - 1)->>'total_amount')::numeric - added));
        rows_json := jsonb_set(rows_json, ARRAY[(allocation_index - 1)::text, 'other_charges'],
          to_jsonb(COALESCE((rows_json->(allocation_index - 1)->>'other_charges')::numeric, 0) - added));
      ELSIF round(row_sum, 2) <> round(bill.cn_total_amount, 2) THEN
        RAISE EXCEPTION 'Bill snapshot totals are inconsistent. Repair the bill before removing a CN.';
      END IF;
      SELECT COALESCE(jsonb_agg(r ORDER BY ord), '[]'::jsonb), COALESCE(sum((r->>'total_amount')::numeric), 0)
      INTO kept_rows, new_cn_total
      FROM jsonb_array_elements(rows_json) WITH ORDINALITY t(r, ord)
      WHERE public.canonical_cn_key(r->>'cn_no') <> public.canonical_cn_key(original.cn_no);
      new_cn_total := round(new_cn_total, 2);
      new_amount := round(new_cn_total + added + COALESCE(bill.vehicle_cancel_charges_total, 0), 2);
      IF new_amount < 0 THEN RAISE EXCEPTION 'Removing this CN would leave a negative bill amount.'; END IF;
      IF new_amount = 0 THEN
        -- Preserve the original bill as cancelled history; zero-value active
        -- bills are invalid. Cancel before the CN update for integrity checks.
        UPDATE public.party_billing_records SET status = 'CANCELLED',
          cancel_reason = reason, change_reason = reason, cancelled_at = now(), cancelled_by = auth.uid()
        WHERE id = bill.id;
      ELSE
        IF jsonb_array_length(kept_rows) > 0 THEN
          SELECT COALESCE(max(ord) FILTER (WHERE NOT COALESCE((r->>'freight_included')::boolean, false)), max(ord))::integer
          INTO allocation_index FROM jsonb_array_elements(kept_rows) WITH ORDINALITY t(r, ord);
          kept_rows := jsonb_set(kept_rows, ARRAY[(allocation_index - 1)::text, 'total_amount'],
            to_jsonb((kept_rows->(allocation_index - 1)->>'total_amount')::numeric + added));
          kept_rows := jsonb_set(kept_rows, ARRAY[(allocation_index - 1)::text, 'other_charges'],
            to_jsonb(COALESCE((kept_rows->(allocation_index - 1)->>'other_charges')::numeric, 0) + added));
        END IF;
        UPDATE public.party_billing_records SET
          covered_cn_nos = (SELECT array_agg(cn ORDER BY ord)
            FROM unnest(bill.covered_cn_nos) WITH ORDINALITY t(cn, ord)
            WHERE public.canonical_cn_key(cn) <> public.canonical_cn_key(original.cn_no)),
          consignment_snapshot = kept_rows, cn_total_amount = new_cn_total,
          amount = new_amount, change_reason = reason
        WHERE id = bill.id;
      END IF;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Bill update was denied. No CN changes were saved.' USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;

  -- Identifiers are quoted, field names are allowlisted, and values stay bound.
  SELECT string_agg(format('%I = patched.%I', key, key), ', ') INTO assignments
  FROM jsonb_object_keys(p_patch) AS input(key);
  EXECUTE format('UPDATE public.consignments AS c SET %s
    FROM jsonb_populate_record(NULL::public.consignments, $1) AS patched
    WHERE c.id = $2 RETURNING c.*', assignments)
  INTO updated USING p_patch, p_consignment_id;
  IF updated.id IS NULL THEN RAISE EXCEPTION 'Consignment update failed.'; END IF;
  RETURN to_jsonb(updated);
END;
$$;

REVOKE ALL ON FUNCTION public.update_consignment_with_billing(uuid, jsonb, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_consignment_with_billing(uuid, jsonb, boolean, uuid) TO authenticated;

-- Protect the number-based bill link even for writes outside the API.
CREATE OR REPLACE FUNCTION public.guard_billed_cn_renumber()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.canonical_cn_key(NEW.cn_no) IS DISTINCT FROM public.canonical_cn_key(OLD.cn_no) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(public.canonical_cn_key(OLD.cn_no), 0));
    IF EXISTS (SELECT 1 FROM public.find_active_bills_covering_cns(ARRAY[OLD.cn_no], NULL)) THEN
      RAISE EXCEPTION 'A CN on an active bill cannot be renumbered. Remove it from the bill first.' USING ERRCODE = 'P0409';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_billed_cn_renumber BEFORE UPDATE OF cn_no ON public.consignments
FOR EACH ROW EXECUTE FUNCTION public.guard_billed_cn_renumber();

NOTIFY pgrst, 'reload schema';
