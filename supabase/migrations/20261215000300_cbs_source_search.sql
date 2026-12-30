-- Match before paging, including numbers within a bill and names from the ledger.
CREATE FUNCTION public.cbs_source_search(p_branch text, p_type text, p_search text, p_offset integer DEFAULT 0)
RETURNS TABLE (id uuid, display_name text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH documents AS (
    SELECT c.id, c.created_at, c.cn_no AS ref, concat_ws(' → ',nullif(c.consignor_name,''),nullif(c.consignee_name,'')) AS display_name,
      concat_ws(' ',c.vehicle_no,c.bkg_date) AS extra
    FROM consignments c WHERE p_type='CN' AND c.booking_branch=p_branch AND c.status <> 'CANCELLED' AND c.deleted_at IS NULL
    UNION ALL
    SELECT b.id,b.created_at,b.bill_ref_no,p.name,concat_ws(' ',array_to_string(b.covered_cn_nos,' '),b.narration,b.billing_date)
    FROM party_billing_records b LEFT JOIN parties p ON p.id=b.party_id
    WHERE p_type='BILL' AND b.branch_code=p_branch AND b.status='ACTIVE'
    UNION ALL
    SELECT b.id,b.created_at,b.bill_ref_no,p.name,concat_ws(' ',array_to_string(b.covered_challan_nos,' '),b.narration,b.billing_date)
    FROM broker_challan_billing_records b LEFT JOIN brokers p ON p.id=b.broker_id
    WHERE p_type='BROKER_BILL' AND b.branch_code=p_branch AND b.status='ACTIVE'
    UNION ALL
    SELECT c.id,c.created_at,c.challan_no,c.broker_name,c.vehicle_no
    FROM challans c WHERE p_type='CHALLAN' AND c.origin_branch_code=p_branch AND c.status='ACTIVE'
    UNION ALL
    SELECT r.id,r.created_at,coalesce(nullif(r.reference_no,''),left(r.id::text,8)),p.name,concat_ws(' ',r.narration,r.bank_name,r.receipt_date,r.payment_mode)
    FROM party_payment_receipts r LEFT JOIN parties p ON p.id=r.party_id
    WHERE p_type='PARTY_RECEIPT' AND r.branch_code=p_branch AND r.status='ACTIVE'
    UNION ALL
    SELECT r.id,r.created_at,coalesce(nullif(r.reference_no,''),left(r.id::text,8)),c.challan_no,concat_ws(' ',r.paid_to,r.narration,r.payment_date,r.bank_name,c.vehicle_no)
    FROM lorry_hire_payments r LEFT JOIN challans c ON c.id=r.challan_id AND c.origin_branch_code=r.branch_code
    WHERE p_type='LORRY_PAYMENT' AND r.branch_code=p_branch
    UNION ALL
    SELECT r.id,r.created_at,coalesce(nullif(r.reference_no,''),left(r.id::text,8)),p.name,concat_ws(' ',r.narration,r.bank_name,r.receipt_date,r.payment_mode)
    FROM broker_challan_payment_receipts r LEFT JOIN brokers p ON p.id=r.broker_id
    WHERE p_type='BROKER_PAYMENT' AND r.branch_code=p_branch AND r.status='ACTIVE'
      AND NOT EXISTS (SELECT FROM lorry_hire_payments l WHERE l.broker_receipt_id=r.id)
  )
  SELECT d.id,d.display_name FROM documents d
  WHERE public.can_access_branch(p_branch)
    AND strpos(lower(concat_ws(' ',d.ref,d.display_name,d.extra)),lower(trim(p_search))) > 0
  ORDER BY (lower(coalesce(d.ref,''))=lower(trim(p_search))) DESC, d.created_at DESC, d.id
  LIMIT 21 OFFSET greatest(p_offset,0)
$$;
REVOKE ALL ON FUNCTION public.cbs_source_search(text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cbs_source_search(text,text,text,integer) TO authenticated;
