-- Dev-only catch-up, prepared for cbvgtrdmfpoptmfohchu on 2026-12-13.
-- Run this entire file in ONE Supabase SQL Editor execution.
-- If any preflight or migration statement fails, the transaction must be rolled back.
-- Never paste this into another Supabase project.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $preflight$
BEGIN
  IF to_regclass('public._migration_party_merge_map') IS NULL
     OR to_regclass('public.ledger_audit_logs') IS NULL
     OR to_regprocedure('public.fn_reassign_billing_record_party(uuid,uuid,uuid,boolean)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='consignments' AND column_name='invoices')
     OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations)
     OR to_regclass('public.cbs_statements') IS NOT NULL
     OR to_regclass('public.lorry_hire_payments') IS NOT NULL
     OR to_regclass('public.auth_login_attempts') IS NOT NULL
     OR to_regprocedure('public.canonical_cn_key(text)') IS NOT NULL
  THEN
    RAISE EXCEPTION 'Dev schema differs from the audited snapshot; stop and recheck before applying';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.challans
    WHERE engagement_type IS NOT NULL AND engagement_type NOT IN ('broker','direct')
       OR length(broker_code) > 20
  ) THEN RAISE EXCEPTION 'Challan values need review before adding missing constraints'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.branch_cn_ranges candidate
    WHERE candidate.status IN ('pending','inactive')
      AND EXISTS (SELECT 1 FROM public.branch_cn_ranges other
        WHERE other.id <> candidate.id
          AND int8range(candidate.range_start,candidate.range_end+1,'[)')
              && int8range(other.range_start,other.range_end+1,'[)')
          AND (other.status IN ('active','pending') OR
               (other.status='exhausted' AND EXISTS
                 (SELECT 1 FROM public.consignments c
                  WHERE c.deleted_at IS NULL AND c.cn_no ~ '^\d+$'
                    AND c.cn_no::bigint BETWEEN greatest(candidate.range_start,other.range_start)
                                            AND least(candidate.range_end,other.range_end)))))
  ) THEN RAISE EXCEPTION 'Overlapping CN ranges require review before migration'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.consignments c JOIN (
      SELECT DISTINCT ON (trim(cn_no)) trim(cn_no) cn_no, pbr.party_id
      FROM public.party_billing_records pbr
      CROSS JOIN LATERAL unnest(coalesce(pbr.covered_cn_nos,array[]::text[])) cn_no
      WHERE pbr.status='ACTIVE' AND trim(cn_no)<>''
      ORDER BY trim(cn_no), pbr.updated_at DESC NULLS LAST, pbr.created_at DESC
    ) latest ON trim(c.cn_no)=latest.cn_no
    WHERE c.billing_party_id IS DISTINCT FROM latest.party_id
      AND c.cancel_cn=false AND c.deleted_at IS NULL
  ) THEN RAISE EXCEPTION 'CN billing-party repairs require review before migration'; END IF;
  IF EXISTS (SELECT 1 FROM public.consignments WHERE deleted_at IS NULL AND cn_no ~ '^\d+$'
             GROUP BY cn_no::bigint HAVING count(*)>1)
  THEN RAISE EXCEPTION 'Duplicate live numeric CNs require review'; END IF;
  IF EXISTS (SELECT 1 FROM public.party_billing_records WHERE bill_ref_no IS NOT NULL
             GROUP BY upper(trim(bill_ref_no)) HAVING count(*)>1)
     OR EXISTS (SELECT 1 FROM public.broker_challan_billing_records WHERE bill_ref_no IS NOT NULL
                GROUP BY upper(trim(bill_ref_no)) HAVING count(*)>1)
     OR EXISTS (SELECT 1 FROM public.broker_challan_billing_records b
                JOIN public.party_billing_records p ON upper(trim(p.bill_ref_no))=upper(trim(b.bill_ref_no))
                WHERE b.bill_ref_no IS NOT NULL AND p.bill_ref_no IS NOT NULL)
  THEN RAISE EXCEPTION 'Duplicate bill references require review'; END IF;
  RAISE NOTICE 'Dev catch-up preflight passed';
END;
$preflight$;

-- These two columns predate the September gap but differ from the repository schema.
ALTER TABLE public.challans ALTER COLUMN engagement_type SET DEFAULT 'broker';
DO $constraint$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.challans'::regclass
                 AND conname='challans_engagement_type_check') THEN
    ALTER TABLE public.challans ADD CONSTRAINT challans_engagement_type_check
      CHECK (engagement_type IN ('broker','direct'));
  END IF;
END;
$constraint$;
ALTER TABLE public.challans ALTER COLUMN broker_code TYPE varchar(20);

-- ===== 20260908120000_reassign_cns_follow_bill.sql =====
-- Covered CNs must follow the bill on reassignment.
-- Leftover CNs on the old party were showing as open/unbilled (e.g. bill 1926).

CREATE OR REPLACE FUNCTION public.fn_reassign_billing_record_party(
  p_bill_id uuid,
  p_old_party_id uuid,
  p_new_party_id uuid,
  p_confirm_move_payments boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bill public.party_billing_records;
  v_new_account_id uuid;
  v_new_party_name text;
  v_payment public.party_payment_receipts;
  v_bill_ids uuid[];
  v_exclusive_payment_ids uuid[] := ARRAY[]::uuid[];
  v_blocked_payment_ids uuid[] := ARRAY[]::uuid[];
  v_moved_payment_ids uuid[] := ARRAY[]::uuid[];
  v_alloc_id uuid;
  v_exclusive_count integer := 0;
  v_moved_cn_count integer := 0;
  v_covered_cn_nos text[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  IF p_new_party_id IS NULL OR p_old_party_id IS NULL OR p_bill_id IS NULL THEN
    RAISE EXCEPTION 'Bill and party ids are required.';
  END IF;

  IF p_new_party_id = p_old_party_id THEN
    RAISE EXCEPTION 'New party is the same as the current party';
  END IF;

  SELECT *
  INTO v_bill
  FROM public.party_billing_records
  WHERE id = p_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Billing record not found';
  END IF;

  IF v_bill.party_id IS DISTINCT FROM p_old_party_id THEN
    RAISE EXCEPTION 'Billing record not found';
  END IF;

  IF v_bill.status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Only active billing records can be reassigned';
  END IF;

  SELECT p.name, a.id
  INTO v_new_party_name, v_new_account_id
  FROM public.parties p
  JOIN public.party_ledger_accounts a ON a.party_id = p.id
  WHERE p.id = p_new_party_id
    AND p.is_active = true;

  IF v_new_account_id IS NULL THEN
    RAISE EXCEPTION 'New party not found, is inactive, or does not have a ledger account';
  END IF;

  FOR v_payment IN
    SELECT *
    FROM public.party_payment_receipts
    WHERE status = 'ACTIVE'
      AND (
        related_billing_record_ids @> ARRAY[p_bill_id]::uuid[]
        OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(bill_allocations, '[]'::jsonb)) AS allocation
          WHERE NULLIF(allocation->>'billing_record_id', '')::uuid = p_bill_id
        )
      )
    FOR UPDATE
  LOOP
    v_bill_ids := COALESCE(v_payment.related_billing_record_ids, ARRAY[]::uuid[]);

    FOR v_alloc_id IN
      SELECT DISTINCT NULLIF(allocation->>'billing_record_id', '')::uuid
      FROM jsonb_array_elements(COALESCE(v_payment.bill_allocations, '[]'::jsonb)) AS allocation
      WHERE NULLIF(allocation->>'billing_record_id', '') IS NOT NULL
    LOOP
      IF v_alloc_id IS NOT NULL AND NOT (v_alloc_id = ANY (v_bill_ids)) THEN
        v_bill_ids := array_append(v_bill_ids, v_alloc_id);
      END IF;
    END LOOP;

    IF (
      SELECT COUNT(DISTINCT bill_id)
      FROM unnest(v_bill_ids) AS bill_id
      WHERE bill_id IS NOT NULL
    ) > 1 THEN
      v_blocked_payment_ids := array_append(v_blocked_payment_ids, v_payment.id);
    ELSE
      v_exclusive_payment_ids := array_append(v_exclusive_payment_ids, v_payment.id);
    END IF;
  END LOOP;

  IF cardinality(v_blocked_payment_ids) > 0 THEN
    RAISE EXCEPTION '% payment receipt(s) linked to this bill also cover other bills. Reverse those payments first, then reassign the bill.',
      cardinality(v_blocked_payment_ids)
      USING ERRCODE = 'P0409';
  END IF;

  v_exclusive_count := COALESCE(cardinality(v_exclusive_payment_ids), 0);

  IF v_exclusive_count > 0 AND NOT COALESCE(p_confirm_move_payments, false) THEN
    RAISE EXCEPTION 'This bill has % linked payment(s). Confirm moving both the bill and those payments. Covered CNs move with the bill.',
      v_exclusive_count
      USING ERRCODE = 'P0409';
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT trim(cn_no)
    FROM unnest(COALESCE(v_bill.covered_cn_nos, ARRAY[]::text[])) AS cn_no
    WHERE trim(cn_no) <> ''
  )
  INTO v_covered_cn_nos;

  IF COALESCE(cardinality(v_covered_cn_nos), 0) > 0 THEN
    UPDATE public.consignments
    SET billing_party_id = p_new_party_id
    WHERE trim(cn_no) = ANY (v_covered_cn_nos)
      AND cancel_cn = false
      AND deleted_at IS NULL;

    GET DIAGNOSTICS v_moved_cn_count = ROW_COUNT;
  END IF;

  UPDATE public.party_billing_records
  SET
    party_id = p_new_party_id,
    party_ledger_account_id = v_new_account_id
  WHERE id = p_bill_id;

  IF v_exclusive_count > 0 AND COALESCE(p_confirm_move_payments, false) THEN
    UPDATE public.party_payment_receipts
    SET
      party_id = p_new_party_id,
      party_ledger_account_id = v_new_account_id
    WHERE id = ANY (v_exclusive_payment_ids);

    v_moved_payment_ids := v_exclusive_payment_ids;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', p_bill_id,
    'bill_ref_no', v_bill.bill_ref_no,
    'old_party_id', p_old_party_id,
    'new_party_id', p_new_party_id,
    'new_party_name', v_new_party_name,
    'moved_payment_count', COALESCE(cardinality(v_moved_payment_ids), 0),
    'moved_cn_count', COALESCE(v_moved_cn_count, 0)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_reassign_billing_record_party(uuid, uuid, uuid, boolean) TO authenticated;

-- Block assigning a CN that is already on another party's active bill.
CREATE OR REPLACE FUNCTION public.fn_prevent_cross_party_cn_rebill()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  overlapping_bill_ref text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN NEW;
  END IF;

  IF NEW.covered_cn_nos IS NULL OR cardinality(NEW.covered_cn_nos) = 0 THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(pbr.bill_ref_no, pbr.id::text)
  INTO overlapping_bill_ref
  FROM public.party_billing_records pbr
  WHERE pbr.status = 'ACTIVE'
    AND pbr.id IS DISTINCT FROM NEW.id
    AND pbr.covered_cn_nos && NEW.covered_cn_nos
  LIMIT 1;

  IF overlapping_bill_ref IS NOT NULL THEN
    RAISE EXCEPTION 'Covered CNs are already billed on active bill %.', overlapping_bill_ref;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_cross_party_cn_rebill ON public.party_billing_records;
CREATE TRIGGER trg_prevent_cross_party_cn_rebill
  BEFORE INSERT OR UPDATE OF covered_cn_nos, status ON public.party_billing_records
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_cross_party_cn_rebill();

-- Repair leftover CNs still sitting on the old party after a bill was moved.
UPDATE public.consignments c
SET billing_party_id = latest.party_id
FROM (
  SELECT DISTINCT ON (trim(cn_no))
    trim(cn_no) AS cn_no,
    pbr.party_id
  FROM public.party_billing_records pbr
  CROSS JOIN LATERAL unnest(COALESCE(pbr.covered_cn_nos, ARRAY[]::text[])) AS cn_no
  WHERE pbr.status = 'ACTIVE'
    AND trim(cn_no) <> ''
  ORDER BY trim(cn_no), pbr.updated_at DESC NULLS LAST, pbr.created_at DESC
) latest
WHERE trim(c.cn_no) = latest.cn_no
  AND c.billing_party_id IS DISTINCT FROM latest.party_id
  AND c.cancel_cn = false
  AND c.deleted_at IS NULL;

NOTIFY pgrst, 'reload schema';


-- ===== 20260910120000_consignment_invoices_jsonb.sql =====
-- Multi-invoice support on consignments (same pattern as packages JSONB)
ALTER TABLE public.consignments
  ADD COLUMN IF NOT EXISTS invoices JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.consignments.invoices IS
  'Array of invoice rows: [{id, invoice_no, invoice_date, invoice_amount, eway_bill, eway_from_date, eway_to_date}]';


-- ===== 20260913120000_cn_range_block_exhausted_overlap.sql =====
-- Block overlapping CN ranges against history that still has live CNs.
-- Soft-deleted consignments free their CN numbers for reuse.
-- Exhausted ranges only block when live (non-deleted) CNs still exist
-- in the overlapping numbers. Active/pending always block.
-- Also improve "outside range" errors when the CN sits in a queued block.

-- 1. Soft-deleted CNs must not appear as "already used" in validation UI.
CREATE OR REPLACE FUNCTION public.get_existing_cns_in_range(
  p_range_start BIGINT,
  p_range_end   BIGINT
)
RETURNS TABLE(cn_num BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT c.cn_no::bigint AS cn_num
  FROM public.consignments c
  WHERE c.deleted_at IS NULL
    AND c.cn_no ~ '^\d+$'
    AND c.cn_no::bigint BETWEEN p_range_start AND p_range_end
  ORDER BY cn_num;
$$;

GRANT EXECUTE ON FUNCTION public.get_existing_cns_in_range(BIGINT, BIGINT) TO authenticated;

-- 2. Remove illegally overlapping pending/inactive ranges that conflict with
--    active/pending, or with exhausted ranges that still have live CNs.
DELETE FROM public.branch_cn_ranges AS candidate
WHERE candidate.status IN ('pending', 'inactive')
  AND EXISTS (
    SELECT 1
    FROM public.branch_cn_ranges AS other
    WHERE other.id <> candidate.id
      AND int8range(candidate.range_start, candidate.range_end + 1, '[)')
          && int8range(other.range_start, other.range_end + 1, '[)')
      AND (
        other.status IN ('active', 'pending')
        OR (
          other.status = 'exhausted'
          AND EXISTS (
            SELECT 1
            FROM public.consignments c
            WHERE c.deleted_at IS NULL
              AND c.cn_no ~ '^\d+$'
              AND c.cn_no::bigint BETWEEN
                GREATEST(candidate.range_start, other.range_start)
                AND LEAST(candidate.range_end, other.range_end)
          )
        )
      )
  );

-- 3. Exclusion covers active + pending only.
-- Exhausted overlaps are enforced in find_overlapping_cn_range with live-CN awareness
-- so soft-deleted numbers can be re-issued.
ALTER TABLE public.branch_cn_ranges
  DROP CONSTRAINT IF EXISTS branch_cn_ranges_no_overlap;

ALTER TABLE public.branch_cn_ranges
  ADD CONSTRAINT branch_cn_ranges_no_overlap
  EXCLUDE USING gist (
    int8range(range_start, range_end + 1, '[)') WITH &&
  ) WHERE (status IN ('active', 'pending'));

-- 4. Shared overlap lookup: active/pending always conflict;
--    exhausted only if live consignments remain in the overlap.
CREATE OR REPLACE FUNCTION public.find_overlapping_cn_range(
  p_range_start BIGINT,
  p_range_end BIGINT,
  p_exclude_range_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  branch_id UUID,
  branch_code TEXT,
  range_start BIGINT,
  range_end BIGINT,
  status TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    r.id,
    r.branch_id,
    b.code AS branch_code,
    r.range_start,
    r.range_end,
    r.status
  FROM public.branch_cn_ranges r
  JOIN public.branches b ON b.id = r.branch_id
  WHERE (p_exclude_range_id IS NULL OR r.id <> p_exclude_range_id)
    AND int8range(r.range_start, r.range_end + 1, '[)')
        && int8range(p_range_start, p_range_end + 1, '[)')
    AND (
      r.status IN ('active', 'pending')
      OR (
        r.status = 'exhausted'
        AND EXISTS (
          SELECT 1
          FROM public.consignments c
          WHERE c.deleted_at IS NULL
            AND c.cn_no ~ '^\d+$'
            AND c.cn_no::bigint BETWEEN
              GREATEST(r.range_start, p_range_start)
              AND LEAST(r.range_end, p_range_end)
        )
      )
    )
  ORDER BY r.created_at DESC
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.find_overlapping_cn_range(BIGINT, BIGINT, UUID) TO authenticated;

-- 4. Create: reject any overlap with active/pending/exhausted (any branch).
CREATE OR REPLACE FUNCTION public.create_branch_cn_range(
  p_branch_id   UUID,
  p_range_start BIGINT,
  p_range_end   BIGINT,
  p_note        TEXT DEFAULT NULL
)
RETURNS public.branch_cn_ranges
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_range public.branch_cn_ranges;
  v_candidate BIGINT;
  v_has_active BOOLEAN;
  v_initial_status TEXT;
  v_overlap RECORD;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only admins can manage branch CN ranges.';
  END IF;

  IF p_range_start > p_range_end THEN
    RAISE EXCEPTION 'Range start must be less than or equal to range end.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.branches
    WHERE id = p_branch_id
      AND COALESCE(is_active, true) = true
  ) THEN
    RAISE EXCEPTION 'Branch % not found or is inactive.', p_branch_id;
  END IF;

  SELECT *
  INTO v_overlap
  FROM public.find_overlapping_cn_range(p_range_start, p_range_end, NULL);

  IF FOUND THEN
    RAISE EXCEPTION
      'CN range % – % overlaps % range % – % on branch %. Choose a different block.',
      p_range_start,
      p_range_end,
      v_overlap.status,
      v_overlap.range_start,
      v_overlap.range_end,
      v_overlap.branch_code;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.branch_cn_ranges
    WHERE branch_id = p_branch_id
      AND status = 'active'
  ) INTO v_has_active;

  v_initial_status := CASE WHEN v_has_active THEN 'pending' ELSE 'active' END;

  v_candidate := p_range_start;
  LOOP
    EXIT WHEN v_candidate > p_range_end;
    EXIT WHEN NOT public.live_consignment_cn_exists(v_candidate);
    v_candidate := v_candidate + 1;
  END LOOP;

  IF v_candidate > p_range_end THEN
    RAISE EXCEPTION
      'All CN numbers in % – % are already used. Choose a different range.',
      p_range_start, p_range_end;
  END IF;

  INSERT INTO public.branch_cn_ranges (
    branch_id, range_start, range_end, next_cn_no, status, note, assigned_by
  )
  VALUES (
    p_branch_id,
    p_range_start,
    p_range_end,
    v_candidate,
    v_initial_status,
    NULLIF(BTRIM(p_note), ''),
    auth.uid()
  )
  RETURNING *
  INTO v_new_range;

  IF v_new_range.status = 'active' THEN
    UPDATE public.branches
    SET next_cn_no = v_new_range.next_cn_no
    WHERE id = p_branch_id;
  END IF;

  RETURN v_new_range;
EXCEPTION
  WHEN exclusion_violation THEN
    RAISE EXCEPTION
      'CN range % – % overlaps a range already assigned. Each CN block can only be issued once.',
      p_range_start, p_range_end;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_branch_cn_range(UUID, BIGINT, BIGINT, TEXT) TO authenticated;

-- 5. Update: same overlap rule (exclude self).
CREATE OR REPLACE FUNCTION public.update_branch_cn_range(
  p_range_id UUID,
  p_range_start BIGINT,
  p_range_end BIGINT,
  p_note TEXT DEFAULT NULL
)
RETURNS public.branch_cn_ranges
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_range public.branch_cn_ranges;
  v_candidate BIGINT;
  v_overlap RECORD;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only admins can manage branch CN ranges.';
  END IF;

  IF p_range_start > p_range_end THEN
    RAISE EXCEPTION 'Range start must be less than or equal to range end.';
  END IF;

  SELECT *
  INTO v_range
  FROM public.branch_cn_ranges
  WHERE id = p_range_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CN range % not found.', p_range_id;
  END IF;

  IF v_range.status = 'active' THEN
    RAISE EXCEPTION 'Active ranges cannot be edited. Issue a new queued range instead.';
  END IF;

  IF v_range.status NOT IN ('pending', 'inactive') THEN
    RAISE EXCEPTION 'Only pending or inactive ranges can be edited.';
  END IF;

  IF public.cn_range_has_consignments(v_range.range_start, v_range.range_end) THEN
    RAISE EXCEPTION 'Cannot edit this range because consignments already exist inside % – %.',
      v_range.range_start, v_range.range_end;
  END IF;

  SELECT *
  INTO v_overlap
  FROM public.find_overlapping_cn_range(p_range_start, p_range_end, p_range_id);

  IF FOUND THEN
    RAISE EXCEPTION
      'CN range % – % overlaps % range % – % on branch %. Choose a different block.',
      p_range_start,
      p_range_end,
      v_overlap.status,
      v_overlap.range_start,
      v_overlap.range_end,
      v_overlap.branch_code;
  END IF;

  v_candidate := p_range_start;
  LOOP
    EXIT WHEN v_candidate > p_range_end;
    EXIT WHEN NOT public.live_consignment_cn_exists(v_candidate);
    v_candidate := v_candidate + 1;
  END LOOP;

  IF v_candidate > p_range_end THEN
    RAISE EXCEPTION
      'All CN numbers in % – % are already used. Choose a different range.',
      p_range_start, p_range_end;
  END IF;

  UPDATE public.branch_cn_ranges
  SET range_start = p_range_start,
      range_end = p_range_end,
      next_cn_no = v_candidate,
      status = CASE
        WHEN v_range.status = 'pending' THEN 'pending'
        ELSE v_range.status
      END,
      note = COALESCE(NULLIF(BTRIM(p_note), ''), note)
  WHERE id = p_range_id
  RETURNING *
  INTO v_range;

  RETURN v_range;
EXCEPTION
  WHEN exclusion_violation THEN
    RAISE EXCEPTION
      'CN range % – % overlaps a range already assigned.',
      p_range_start, p_range_end;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_branch_cn_range(UUID, BIGINT, BIGINT, TEXT) TO authenticated;

-- 6. Clearer outside-range message when CN belongs to a queued block.
CREATE OR REPLACE FUNCTION public.advance_branch_cn_sequence(
  p_branch_code TEXT,
  p_cn_no BIGINT
)
RETURNS TABLE (
  consumed_cn_no BIGINT,
  next_cn_no BIGINT,
  range_start BIGINT,
  range_end BIGINT,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_range public.branch_cn_ranges;
  v_branch public.branches;
  v_current BIGINT;
  v_next BIGINT;
  v_queued public.branch_cn_ranges;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT b.*
  INTO v_branch
  FROM public.branches b
  WHERE UPPER(b.code) = UPPER(BTRIM(p_branch_code))
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch % not found.', UPPER(BTRIM(p_branch_code));
  END IF;

  v_active_range := public.ensure_active_cn_range(v_branch.id);

  IF v_active_range IS NULL THEN
    RAISE EXCEPTION 'No active CN range is configured for branch %.', v_branch.code;
  END IF;

  IF p_cn_no < v_active_range.range_start OR p_cn_no > v_active_range.range_end THEN
    SELECT *
    INTO v_queued
    FROM public.branch_cn_ranges
    WHERE branch_id = v_branch.id
      AND status = 'pending'
      AND p_cn_no BETWEEN range_start AND range_end
    ORDER BY created_at ASC
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION
        'CN % is outside the active range %-% for branch %. It belongs to queued range %-% which activates only after the current range is used up.',
        p_cn_no,
        v_active_range.range_start,
        v_active_range.range_end,
        v_branch.code,
        v_queued.range_start,
        v_queued.range_end;
    END IF;

    RAISE EXCEPTION 'CN % is outside the assigned range %-% for branch %.',
      p_cn_no,
      v_active_range.range_start,
      v_active_range.range_end,
      v_branch.code;
  END IF;

  IF public.live_consignment_cn_exists(p_cn_no) THEN
    RAISE EXCEPTION 'CN % is already used. Enter a different CN number.', p_cn_no;
  END IF;

  v_current := public.next_available_branch_cn(v_active_range.id, v_active_range.next_cn_no);

  IF p_cn_no = v_current THEN
    v_next := public.next_available_branch_cn(v_active_range.id, p_cn_no + 1);

    UPDATE public.branch_cn_ranges AS bcr
    SET next_cn_no = v_next,
        status = CASE
          WHEN v_next > bcr.range_end THEN 'exhausted'
          ELSE 'active'
        END
    WHERE bcr.id = v_active_range.id
    RETURNING bcr.*
    INTO v_active_range;

    IF v_active_range.status = 'exhausted' THEN
      v_active_range := public.promote_next_pending_cn_range(v_branch.id);
    ELSE
      UPDATE public.branches AS b
      SET next_cn_no = v_active_range.next_cn_no
      WHERE b.id = v_branch.id;
    END IF;
  ELSE
    v_next := v_current;
  END IF;

  consumed_cn_no := p_cn_no;
  next_cn_no := COALESCE(v_active_range.next_cn_no, v_next);
  range_start := COALESCE(v_active_range.range_start, 0);
  range_end := COALESCE(v_active_range.range_end, 0);
  status := COALESCE(v_active_range.status, 'exhausted');
  RETURN NEXT;
END;
$$;

GRANT EXECUTE ON FUNCTION public.advance_branch_cn_sequence(TEXT, BIGINT) TO authenticated;

-- 7. Soft-delete reuse: rewind active OR exhausted range pointer so the freed
--    CN can be issued again. If the range was exhausted and no other active
--    range exists, revive it to active.
CREATE OR REPLACE FUNCTION public.release_cn_number_after_soft_delete(
  p_cn_no TEXT,
  p_booking_branch TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cn BIGINT;
  v_branch public.branches;
  v_range public.branch_cn_ranges;
  v_has_other_active BOOLEAN;
BEGIN
  IF p_cn_no IS NULL OR p_cn_no !~ '^\d+$' THEN
    RETURN;
  END IF;

  v_cn := p_cn_no::bigint;

  SELECT *
  INTO v_branch
  FROM public.branches
  WHERE UPPER(code) = UPPER(BTRIM(p_booking_branch))
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Prefer the active range containing this CN; else an exhausted one.
  SELECT *
  INTO v_range
  FROM public.branch_cn_ranges
  WHERE branch_id = v_branch.id
    AND status IN ('active', 'exhausted')
    AND v_cn BETWEEN range_start AND range_end
  ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, created_at DESC
  FOR UPDATE
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.branch_cn_ranges
    WHERE branch_id = v_branch.id
      AND status = 'active'
      AND id <> v_range.id
  ) INTO v_has_other_active;

  IF v_cn < v_range.next_cn_no OR v_range.status = 'exhausted' THEN
    IF v_range.status = 'exhausted' AND v_has_other_active THEN
      -- Another range is already active: leave history alone.
      -- The number is still free via live_consignment_cn_exists / unique index.
      RETURN;
    END IF;

    UPDATE public.branch_cn_ranges
    SET next_cn_no = LEAST(v_cn, next_cn_no),
        status = 'active'
    WHERE id = v_range.id;

    UPDATE public.branches
    SET next_cn_no = LEAST(v_cn, next_cn_no)
    WHERE id = v_branch.id;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.release_cn_number_after_soft_delete(TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';


-- ===== 20260913140000_reconcile_cn_range_availability.sql =====
-- Reconcile CN range status from live consignments.
-- If even one CN in a range is free (e.g. after soft-delete), the range must
-- not stay Exhausted — it becomes Available (active) or Queued (pending).

CREATE OR REPLACE FUNCTION public.reconcile_branch_cn_ranges(
  p_branch_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_range public.branch_cn_ranges;
  v_next BIGINT;
  v_active_id UUID;
  v_picked_active BOOLEAN := false;
BEGIN
  IF p_branch_id IS NULL THEN
    RETURN;
  END IF;

  -- First pass: refresh next_cn_no from the first free live CN in each range.
  FOR v_range IN
    SELECT *
    FROM public.branch_cn_ranges
    WHERE branch_id = p_branch_id
      AND status IN ('active', 'pending', 'exhausted')
    ORDER BY created_at ASC, range_start ASC
    FOR UPDATE
  LOOP
    v_next := public.next_available_branch_cn(v_range.id, v_range.range_start);

    UPDATE public.branch_cn_ranges
    SET next_cn_no = v_next,
        status = CASE
          WHEN v_next > range_end THEN 'exhausted'
          ELSE status -- temporary; second pass assigns active/pending
        END
    WHERE id = v_range.id;
  END LOOP;

  -- Prefer keeping the current active range if it still has free numbers.
  SELECT id
  INTO v_active_id
  FROM public.branch_cn_ranges
  WHERE branch_id = p_branch_id
    AND status = 'active'
    AND next_cn_no <= range_end
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_active_id IS NOT NULL THEN
    v_picked_active := true;
  END IF;

  -- Second pass: one Available (active), remaining free ranges Queued (pending).
  FOR v_range IN
    SELECT *
    FROM public.branch_cn_ranges
    WHERE branch_id = p_branch_id
      AND status IN ('active', 'pending', 'exhausted')
    ORDER BY created_at ASC, range_start ASC
    FOR UPDATE
  LOOP
    IF v_range.next_cn_no > v_range.range_end THEN
      UPDATE public.branch_cn_ranges
      SET status = 'exhausted'
      WHERE id = v_range.id;
      CONTINUE;
    END IF;

    IF v_active_id IS NOT NULL AND v_range.id = v_active_id THEN
      UPDATE public.branch_cn_ranges
      SET status = 'active'
      WHERE id = v_range.id;
      CONTINUE;
    END IF;

    IF NOT v_picked_active THEN
      UPDATE public.branch_cn_ranges
      SET status = 'active'
      WHERE id = v_range.id;
      v_active_id := v_range.id;
      v_picked_active := true;

      UPDATE public.branches
      SET next_cn_no = v_range.next_cn_no
      WHERE id = p_branch_id;
    ELSE
      UPDATE public.branch_cn_ranges
      SET status = 'pending'
      WHERE id = v_range.id;
    END IF;
  END LOOP;

  -- Sync branch pointer from the active range (if any).
  IF v_active_id IS NOT NULL THEN
    UPDATE public.branches b
    SET next_cn_no = r.next_cn_no
    FROM public.branch_cn_ranges r
    WHERE r.id = v_active_id
      AND b.id = p_branch_id;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.reconcile_branch_cn_ranges(UUID) TO authenticated;

-- Soft-delete: always reconcile the branch so freed numbers reopen the range.
CREATE OR REPLACE FUNCTION public.release_cn_number_after_soft_delete(
  p_cn_no TEXT,
  p_booking_branch TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cn BIGINT;
  v_branch public.branches;
BEGIN
  IF p_cn_no IS NULL OR p_cn_no !~ '^\d+$' THEN
    RETURN;
  END IF;

  v_cn := p_cn_no::bigint;

  SELECT *
  INTO v_branch
  FROM public.branches
  WHERE UPPER(code) = UPPER(BTRIM(p_booking_branch))
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Rewind pointer on the matching range first (active or exhausted/pending).
  UPDATE public.branch_cn_ranges
  SET next_cn_no = LEAST(v_cn, next_cn_no)
  WHERE branch_id = v_branch.id
    AND status IN ('active', 'pending', 'exhausted')
    AND v_cn BETWEEN range_start AND range_end;

  PERFORM public.reconcile_branch_cn_ranges(v_branch.id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.release_cn_number_after_soft_delete(TEXT, TEXT) TO authenticated;

-- One-time repair for all branches with managed ranges.
DO $$
DECLARE
  v_branch_id UUID;
BEGIN
  FOR v_branch_id IN
    SELECT DISTINCT branch_id
    FROM public.branch_cn_ranges
  LOOP
    PERFORM public.reconcile_branch_cn_ranges(v_branch_id);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';


-- ===== 20260913150000_allow_cn_entry_any_free_range.sql =====
-- Allow CN entry in ANY assigned branch range that still has that number free,
-- even when a different range is currently Active.
-- Example: Active 6801–7000, but free CN 5950 in older 5901–6000 → entry allowed.
--
-- IMPORTANT: RETURNS TABLE exposes OUT params named status / range_start /
-- range_end / next_cn_no. Every table-column reference inside this function
-- MUST be table-qualified or Postgres raises:
--   "column reference status is ambiguous"

CREATE OR REPLACE FUNCTION public.advance_branch_cn_sequence(
  p_branch_code TEXT,
  p_cn_no BIGINT
)
RETURNS TABLE (
  consumed_cn_no BIGINT,
  next_cn_no BIGINT,
  range_start BIGINT,
  range_end BIGINT,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch public.branches;
  v_active_range public.branch_cn_ranges;
  v_target public.branch_cn_ranges;
  v_scan BIGINT;
  v_next BIGINT;
  v_was_active BOOLEAN;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT b.*
  INTO v_branch
  FROM public.branches b
  WHERE UPPER(b.code) = UPPER(BTRIM(p_branch_code))
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch % not found.', UPPER(BTRIM(p_branch_code));
  END IF;

  -- Keep an active range when possible (for default Next CN), but do not require
  -- the typed CN to belong only to that active range.
  v_active_range := public.ensure_active_cn_range(v_branch.id);

  SELECT bcr.*
  INTO v_target
  FROM public.branch_cn_ranges AS bcr
  WHERE bcr.branch_id = v_branch.id
    AND bcr.status IN ('active', 'pending', 'exhausted')
    AND p_cn_no BETWEEN bcr.range_start AND bcr.range_end
  ORDER BY
    CASE bcr.status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
    bcr.created_at DESC
  FOR UPDATE
  LIMIT 1;

  IF NOT FOUND THEN
    IF v_active_range IS NULL THEN
      RAISE EXCEPTION 'No CN range is configured for branch %.', v_branch.code;
    END IF;

    RAISE EXCEPTION
      'CN % is outside all assigned ranges for branch %. Active range is %-% .',
      p_cn_no,
      v_branch.code,
      v_active_range.range_start,
      v_active_range.range_end;
  END IF;

  IF public.live_consignment_cn_exists(p_cn_no) THEN
    RAISE EXCEPTION 'CN % is already used. Enter a different CN number.', p_cn_no;
  END IF;

  v_was_active := (v_target.status = 'active');

  -- Recompute Next CN for this owning range, treating p_cn_no as about-to-be-used.
  v_scan := v_target.range_start;
  LOOP
    EXIT WHEN v_scan > v_target.range_end;
    IF v_scan <> p_cn_no AND NOT public.live_consignment_cn_exists(v_scan) THEN
      EXIT;
    END IF;
    v_scan := v_scan + 1;
  END LOOP;

  v_next := v_scan;

  UPDATE public.branch_cn_ranges AS bcr
  SET next_cn_no = v_next,
      status = CASE
        WHEN v_next > bcr.range_end THEN 'exhausted'
        WHEN v_was_active THEN 'active'
        -- Older/queued ranges with remaining free numbers stay queued;
        -- they do not steal the active slot.
        ELSE 'pending'
      END
  WHERE bcr.id = v_target.id
  RETURNING bcr.*
  INTO v_target;

  IF v_was_active THEN
    IF v_target.status = 'exhausted' THEN
      v_active_range := public.promote_next_pending_cn_range(v_branch.id);
    ELSE
      UPDATE public.branches AS b
      SET next_cn_no = v_target.next_cn_no
      WHERE b.id = v_branch.id;
      v_active_range := v_target;
    END IF;
  ELSE
    -- Keep branch pointer on the current active range.
    IF v_active_range IS NOT NULL AND v_active_range.id IS DISTINCT FROM v_target.id THEN
      NULL;
    ELSIF v_active_range IS NULL AND v_target.status = 'pending' THEN
      -- No active range left; promote this free range.
      UPDATE public.branch_cn_ranges AS bcr
      SET status = 'active'
      WHERE bcr.id = v_target.id
      RETURNING bcr.*
      INTO v_target;

      UPDATE public.branches AS b
      SET next_cn_no = v_target.next_cn_no
      WHERE b.id = v_branch.id;

      v_active_range := v_target;
    END IF;
  END IF;

  consumed_cn_no := p_cn_no;
  next_cn_no := COALESCE(v_active_range.next_cn_no, v_target.next_cn_no, v_next);
  range_start := COALESCE(v_active_range.range_start, v_target.range_start);
  range_end := COALESCE(v_active_range.range_end, v_target.range_end);
  status := COALESCE(v_active_range.status, v_target.status);
  RETURN NEXT;
END;
$$;

GRANT EXECUTE ON FUNCTION public.advance_branch_cn_sequence(TEXT, BIGINT) TO authenticated;

NOTIFY pgrst, 'reload schema';


-- ===== 20260913160000_fix_advance_cn_status_ambiguous.sql =====
-- Fix: "column reference status is ambiguous" in advance_branch_cn_sequence.
-- The 20260913150000 rewrite returned OUT columns named status / range_start /
-- range_end / next_cn_no, then used those same names unqualified in SELECT/WHERE.
-- Postgres cannot tell OUT params from branch_cn_ranges columns — qualify them.

CREATE OR REPLACE FUNCTION public.advance_branch_cn_sequence(
  p_branch_code TEXT,
  p_cn_no BIGINT
)
RETURNS TABLE (
  consumed_cn_no BIGINT,
  next_cn_no BIGINT,
  range_start BIGINT,
  range_end BIGINT,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch public.branches;
  v_active_range public.branch_cn_ranges;
  v_target public.branch_cn_ranges;
  v_scan BIGINT;
  v_next BIGINT;
  v_was_active BOOLEAN;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT b.*
  INTO v_branch
  FROM public.branches b
  WHERE UPPER(b.code) = UPPER(BTRIM(p_branch_code))
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch % not found.', UPPER(BTRIM(p_branch_code));
  END IF;

  v_active_range := public.ensure_active_cn_range(v_branch.id);

  SELECT bcr.*
  INTO v_target
  FROM public.branch_cn_ranges AS bcr
  WHERE bcr.branch_id = v_branch.id
    AND bcr.status IN ('active', 'pending', 'exhausted')
    AND p_cn_no BETWEEN bcr.range_start AND bcr.range_end
  ORDER BY
    CASE bcr.status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
    bcr.created_at DESC
  FOR UPDATE
  LIMIT 1;

  IF NOT FOUND THEN
    IF v_active_range IS NULL THEN
      RAISE EXCEPTION 'No CN range is configured for branch %.', v_branch.code;
    END IF;

    RAISE EXCEPTION
      'CN % is outside all assigned ranges for branch %. Active range is %-% .',
      p_cn_no,
      v_branch.code,
      v_active_range.range_start,
      v_active_range.range_end;
  END IF;

  IF public.live_consignment_cn_exists(p_cn_no) THEN
    RAISE EXCEPTION 'CN % is already used. Enter a different CN number.', p_cn_no;
  END IF;

  v_was_active := (v_target.status = 'active');

  v_scan := v_target.range_start;
  LOOP
    EXIT WHEN v_scan > v_target.range_end;
    IF v_scan <> p_cn_no AND NOT public.live_consignment_cn_exists(v_scan) THEN
      EXIT;
    END IF;
    v_scan := v_scan + 1;
  END LOOP;

  v_next := v_scan;

  UPDATE public.branch_cn_ranges AS bcr
  SET next_cn_no = v_next,
      status = CASE
        WHEN v_next > bcr.range_end THEN 'exhausted'
        WHEN v_was_active THEN 'active'
        ELSE 'pending'
      END
  WHERE bcr.id = v_target.id
  RETURNING bcr.*
  INTO v_target;

  IF v_was_active THEN
    IF v_target.status = 'exhausted' THEN
      v_active_range := public.promote_next_pending_cn_range(v_branch.id);
    ELSE
      UPDATE public.branches AS b
      SET next_cn_no = v_target.next_cn_no
      WHERE b.id = v_branch.id;
      v_active_range := v_target;
    END IF;
  ELSE
    IF v_active_range IS NOT NULL AND v_active_range.id IS DISTINCT FROM v_target.id THEN
      NULL;
    ELSIF v_active_range IS NULL AND v_target.status = 'pending' THEN
      UPDATE public.branch_cn_ranges AS bcr
      SET status = 'active'
      WHERE bcr.id = v_target.id
      RETURNING bcr.*
      INTO v_target;

      UPDATE public.branches AS b
      SET next_cn_no = v_target.next_cn_no
      WHERE b.id = v_branch.id;

      v_active_range := v_target;
    END IF;
  END IF;

  consumed_cn_no := p_cn_no;
  next_cn_no := COALESCE(v_active_range.next_cn_no, v_target.next_cn_no, v_next);
  range_start := COALESCE(v_active_range.range_start, v_target.range_start);
  range_end := COALESCE(v_active_range.range_end, v_target.range_end);
  status := COALESCE(v_active_range.status, v_target.status);
  RETURN NEXT;
END;
$$;

GRANT EXECUTE ON FUNCTION public.advance_branch_cn_sequence(TEXT, BIGINT) TO authenticated;

NOTIFY pgrst, 'reload schema';


-- ===== 20260916140000_global_cn_uniqueness_and_bill_coverage.sql =====
-- ============================================================
-- Global CN uniqueness + bill coverage (bypass branch RLS)
--
-- Branch-scoped RLS hid other branches' consignments/bills from
-- INVOKER triggers and app SELECT overlap checks, so the same CN
-- could be created/billed again from another branch.
-- ============================================================

-- 1) Numeric live uniqueness (text unique alone allows "100" vs "0100")
DO $$
DECLARE
  dup_groups integer := 0;
BEGIN
  SELECT COUNT(*)
  INTO dup_groups
  FROM (
    SELECT c.cn_no::bigint AS cn_num
    FROM public.consignments c
    WHERE c.deleted_at IS NULL
      AND c.cn_no ~ '^\d+$'
    GROUP BY c.cn_no::bigint
    HAVING COUNT(*) > 1
  ) duplicates;

  IF dup_groups > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce numeric CN uniqueness: % live CN number group(s) already have duplicates (e.g. 100 vs 0100). Resolve them first.',
      dup_groups;
  END IF;
END $$;

DROP INDEX IF EXISTS public.consignments_cn_no_live_numeric_uidx;
CREATE UNIQUE INDEX consignments_cn_no_live_numeric_uidx
  ON public.consignments ((cn_no::bigint))
  WHERE deleted_at IS NULL
    AND cn_no ~ '^\d+$';

-- 2) Billing integrity: SECURITY DEFINER + GLOBAL active-bill overlap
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
BEGIN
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
    SELECT COUNT(*) INTO distinct_cn_count
    FROM (
      SELECT DISTINCT cn_no
      FROM unnest(NEW.covered_cn_nos) AS cn_no
    ) unique_cns;

    IF distinct_cn_count <> cardinality(NEW.covered_cn_nos) THEN
      RAISE EXCEPTION 'covered_cn_nos must not contain duplicates.';
    END IF;

    IF NOT is_party_only_reassign THEN
      SELECT COUNT(*) INTO matched_cn_count
      FROM (
        SELECT DISTINCT c.cn_no
        FROM public.consignments c
        WHERE c.billing_party_id = NEW.party_id
          AND c.cancel_cn = false
          AND c.deleted_at IS NULL
          AND c.cn_no = ANY(NEW.covered_cn_nos)
      ) matched_cns;

      IF matched_cn_count <> distinct_cn_count THEN
        RAISE EXCEPTION 'Every covered CN must belong to the same billing party and remain active.';
      END IF;
    END IF;

    IF jsonb_array_length(NEW.consignment_snapshot) <> cardinality(NEW.covered_cn_nos) THEN
      RAISE EXCEPTION 'consignment_snapshot must include one row per covered CN.';
    END IF;

    -- GLOBAL across parties and branches (must bypass RLS)
    IF NEW.status = 'ACTIVE' THEN
      SELECT COALESCE(pbr.bill_ref_no, pbr.id::text)
      INTO overlapping_bill_ref
      FROM public.party_billing_records pbr
      WHERE pbr.status = 'ACTIVE'
        AND pbr.id IS DISTINCT FROM NEW.id
        AND pbr.covered_cn_nos && NEW.covered_cn_nos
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

-- 3) Cross-party/branch rebill guard also SECURITY DEFINER
CREATE OR REPLACE FUNCTION public.fn_prevent_cross_party_cn_rebill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  overlapping_bill_ref text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN NEW;
  END IF;

  IF NEW.covered_cn_nos IS NULL OR cardinality(NEW.covered_cn_nos) = 0 THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(pbr.bill_ref_no, pbr.id::text)
  INTO overlapping_bill_ref
  FROM public.party_billing_records pbr
  WHERE pbr.status = 'ACTIVE'
    AND pbr.id IS DISTINCT FROM NEW.id
    AND pbr.covered_cn_nos && NEW.covered_cn_nos
  LIMIT 1;

  IF overlapping_bill_ref IS NOT NULL THEN
    RAISE EXCEPTION 'Covered CNs are already billed on active bill %.', overlapping_bill_ref;
  END IF;

  RETURN NEW;
END;
$$;

-- 4) App-layer RPC: find active bills covering CNs globally (bypasses RLS)
CREATE OR REPLACE FUNCTION public.find_active_bills_covering_cns(
  p_cn_nos text[],
  p_exclude_billing_record_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  bill_ref_no text,
  party_id uuid,
  covered_cn_nos text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    pbr.id,
    pbr.bill_ref_no,
    pbr.party_id,
    pbr.covered_cn_nos
  FROM public.party_billing_records pbr
  WHERE pbr.status = 'ACTIVE'
    AND (
      p_exclude_billing_record_id IS NULL
      OR pbr.id IS DISTINCT FROM p_exclude_billing_record_id
    )
    AND p_cn_nos IS NOT NULL
    AND cardinality(p_cn_nos) > 0
    AND pbr.covered_cn_nos && p_cn_nos;
$$;

GRANT EXECUTE ON FUNCTION public.find_active_bills_covering_cns(text[], uuid) TO authenticated;


-- ===== 20260917130000_bill_ref_no_db_uniqueness.sql =====
-- ============================================================
-- DB-level UNIQUE constraint for bill_ref_no
--
-- Before this migration the application checked uniqueness via
-- findDuplicateGlobalBillRefNo (app layer only). A race between
-- two concurrent admin requests could bypass that check. This
-- migration:
--   1) auto-renames existing duplicates (keeps one canonical row)
--   2) adds UNIQUE indexes per billing table
--   3) adds a SECURITY DEFINER trigger for cross-table collisions
--
-- Canonical row per duplicate group (kept as-is):
--   ACTIVE first, then earliest created_at, then id.
-- Extra rows become:  {original}-D{6 hex from id}
-- e.g. VZM/26-27/1892  →  VZM/26-27/1892-Da1b2c3
-- ============================================================

-- Preview duplicates (optional; for operators):
-- SELECT UPPER(TRIM(bill_ref_no)) AS ref_key, COUNT(*) AS n,
--        array_agg(bill_ref_no ORDER BY created_at) AS refs
-- FROM public.party_billing_records
-- WHERE bill_ref_no IS NOT NULL
-- GROUP BY UPPER(TRIM(bill_ref_no))
-- HAVING COUNT(*) > 1;

-- 1) Auto-resolve duplicates inside party_billing_records
DO $$
DECLARE
  renamed_count integer := 0;
BEGIN
  -- Integrity trigger blocks bill_ref_no edits when payments are linked
  ALTER TABLE public.party_billing_records
    DISABLE TRIGGER trg_validate_billing_record_integrity;
  ALTER TABLE public.party_billing_records
    DISABLE TRIGGER trg_protect_billing_record;

  WITH ranked AS (
    SELECT
      id,
      bill_ref_no,
      ROW_NUMBER() OVER (
        PARTITION BY UPPER(TRIM(bill_ref_no))
        ORDER BY
          CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
          created_at ASC NULLS LAST,
          id ASC
      ) AS rn
    FROM public.party_billing_records
    WHERE bill_ref_no IS NOT NULL
      AND TRIM(bill_ref_no) <> ''
  ),
  to_rename AS (
    SELECT
      id,
      TRIM(bill_ref_no) || '-D' || SUBSTRING(REPLACE(id::text, '-', ''), 1, 6) AS new_ref
    FROM ranked
    WHERE rn > 1
  )
  UPDATE public.party_billing_records pbr
  SET bill_ref_no = tr.new_ref
  FROM to_rename tr
  WHERE pbr.id = tr.id;

  GET DIAGNOSTICS renamed_count = ROW_COUNT;

  ALTER TABLE public.party_billing_records
    ENABLE TRIGGER trg_protect_billing_record;
  ALTER TABLE public.party_billing_records
    ENABLE TRIGGER trg_validate_billing_record_integrity;

  IF renamed_count > 0 THEN
    RAISE NOTICE
      'Renamed % duplicate party_billing_records.bill_ref_no value(s) with -Dxxxxxx suffix.',
      renamed_count;
  END IF;
END $$;

-- 2) Auto-resolve duplicates inside broker_challan_billing_records
DO $$
DECLARE
  renamed_count integer := 0;
  has_integrity_trg boolean := false;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.broker_challan_billing_records'::regclass
      AND tgname = 'trg_validate_broker_challan_billing_record_integrity'
      AND NOT tgisinternal
  ) INTO has_integrity_trg;

  IF has_integrity_trg THEN
    ALTER TABLE public.broker_challan_billing_records
      DISABLE TRIGGER trg_validate_broker_challan_billing_record_integrity;
  END IF;

  WITH ranked AS (
    SELECT
      id,
      bill_ref_no,
      ROW_NUMBER() OVER (
        PARTITION BY UPPER(TRIM(bill_ref_no))
        ORDER BY
          CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
          created_at ASC NULLS LAST,
          id ASC
      ) AS rn
    FROM public.broker_challan_billing_records
    WHERE bill_ref_no IS NOT NULL
      AND TRIM(bill_ref_no) <> ''
  ),
  to_rename AS (
    SELECT
      id,
      TRIM(bill_ref_no) || '-D' || SUBSTRING(REPLACE(id::text, '-', ''), 1, 6) AS new_ref
    FROM ranked
    WHERE rn > 1
  )
  UPDATE public.broker_challan_billing_records bcbr
  SET bill_ref_no = tr.new_ref
  FROM to_rename tr
  WHERE bcbr.id = tr.id;

  GET DIAGNOSTICS renamed_count = ROW_COUNT;

  IF has_integrity_trg THEN
    ALTER TABLE public.broker_challan_billing_records
      ENABLE TRIGGER trg_validate_broker_challan_billing_record_integrity;
  END IF;

  IF renamed_count > 0 THEN
    RAISE NOTICE
      'Renamed % duplicate broker_challan_billing_records.bill_ref_no value(s) with -Dxxxxxx suffix.',
      renamed_count;
  END IF;
END $$;

-- 3) Cross-table clash: rename broker side when it collides with a party bill
DO $$
DECLARE
  renamed_count integer := 0;
BEGIN
  WITH clashes AS (
    SELECT
      bcbr.id,
      TRIM(bcbr.bill_ref_no) || '-D' || SUBSTRING(REPLACE(bcbr.id::text, '-', ''), 1, 6) AS new_ref
    FROM public.broker_challan_billing_records bcbr
    JOIN public.party_billing_records pbr
      ON UPPER(TRIM(pbr.bill_ref_no)) = UPPER(TRIM(bcbr.bill_ref_no))
    WHERE bcbr.bill_ref_no IS NOT NULL
      AND pbr.bill_ref_no IS NOT NULL
  )
  UPDATE public.broker_challan_billing_records bcbr
  SET bill_ref_no = c.new_ref
  FROM clashes c
  WHERE bcbr.id = c.id;

  GET DIAGNOSTICS renamed_count = ROW_COUNT;

  IF renamed_count > 0 THEN
    RAISE NOTICE
      'Renamed % broker bill_ref_no value(s) that collided with party bills.',
      renamed_count;
  END IF;
END $$;

-- 4) Unique index: within party_billing_records (case-insensitive)
DROP INDEX IF EXISTS public.uix_pbr_bill_ref_no_upper;
CREATE UNIQUE INDEX uix_pbr_bill_ref_no_upper
  ON public.party_billing_records (UPPER(TRIM(bill_ref_no)))
  WHERE bill_ref_no IS NOT NULL;

-- 5) Unique index: within broker_challan_billing_records (case-insensitive)
DROP INDEX IF EXISTS public.uix_bcbr_bill_ref_no_upper;
CREATE UNIQUE INDEX uix_bcbr_bill_ref_no_upper
  ON public.broker_challan_billing_records (UPPER(TRIM(bill_ref_no)))
  WHERE bill_ref_no IS NOT NULL;

-- 6) Cross-table uniqueness trigger
CREATE OR REPLACE FUNCTION public.fn_validate_bill_ref_no_cross_table()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  normalized_ref text;
  cross_existing_id uuid;
BEGIN
  IF NEW.bill_ref_no IS NULL THEN
    RETURN NEW;
  END IF;

  normalized_ref := UPPER(TRIM(NEW.bill_ref_no));

  IF TG_TABLE_NAME = 'party_billing_records' THEN
    SELECT id INTO cross_existing_id
    FROM public.broker_challan_billing_records
    WHERE UPPER(TRIM(bill_ref_no)) = normalized_ref
    LIMIT 1;
  ELSE
    SELECT id INTO cross_existing_id
    FROM public.party_billing_records
    WHERE UPPER(TRIM(bill_ref_no)) = normalized_ref
    LIMIT 1;
  END IF;

  IF cross_existing_id IS NOT NULL THEN
    RAISE EXCEPTION
      'Bill reference number % already exists in a different billing table.',
      NEW.bill_ref_no
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_validate_bill_ref_no_cross_table() TO authenticated;

DROP TRIGGER IF EXISTS trg_pbr_bill_ref_no_cross_table ON public.party_billing_records;
CREATE TRIGGER trg_pbr_bill_ref_no_cross_table
  BEFORE INSERT OR UPDATE OF bill_ref_no
  ON public.party_billing_records
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_bill_ref_no_cross_table();

DROP TRIGGER IF EXISTS trg_bcbr_bill_ref_no_cross_table ON public.broker_challan_billing_records;
CREATE TRIGGER trg_bcbr_bill_ref_no_cross_table
  BEFORE INSERT OR UPDATE OF bill_ref_no
  ON public.broker_challan_billing_records
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_bill_ref_no_cross_table();

NOTIFY pgrst, 'reload schema';


-- ===== 20260923130000_canonical_cn_bill_coverage.sql =====
-- ============================================================
-- Canonical, race-safe active bill coverage
--
-- text[] overlap treats numeric aliases as different strings
-- ("100" <> "0100"). Use one canonical key for comparisons and
-- serialize concurrent bill writes by canonical CN key.
-- ============================================================

CREATE OR REPLACE FUNCTION public.canonical_cn_key(p_cn_no text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN btrim(p_cn_no) ~ '^\d+$' THEN
      COALESCE(NULLIF(ltrim(btrim(p_cn_no), '0'), ''), '0')
    ELSE upper(btrim(p_cn_no))
  END;
$$;

CREATE OR REPLACE FUNCTION public.fn_prevent_cross_party_cn_rebill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  overlapping_bill_ref text;
  input_count integer;
  canonical_count integer;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN NEW;
  END IF;

  IF NEW.covered_cn_nos IS NULL OR cardinality(NEW.covered_cn_nos) = 0 THEN
    RETURN NEW;
  END IF;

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

  -- Prevent two concurrent transactions from both passing the overlap check.
  -- Sorted acquisition avoids deadlocks for multi-CN bills.
  PERFORM pg_advisory_xact_lock(hashtextextended(keys.cn_key, 0))
  FROM (
    SELECT DISTINCT public.canonical_cn_key(cn_no) AS cn_key
    FROM unnest(NEW.covered_cn_nos) AS cn_no
    WHERE btrim(cn_no) <> ''
    ORDER BY 1
  ) AS keys;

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

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.find_active_bills_covering_cns(
  p_cn_nos text[],
  p_exclude_billing_record_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  bill_ref_no text,
  party_id uuid,
  covered_cn_nos text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    pbr.id,
    pbr.bill_ref_no,
    pbr.party_id,
    pbr.covered_cn_nos
  FROM public.party_billing_records pbr
  WHERE pbr.status = 'ACTIVE'
    AND (
      p_exclude_billing_record_id IS NULL
      OR pbr.id IS DISTINCT FROM p_exclude_billing_record_id
    )
    AND p_cn_nos IS NOT NULL
    AND cardinality(p_cn_nos) > 0
    AND EXISTS (
      SELECT 1
      FROM unnest(pbr.covered_cn_nos) AS existing_cn(cn_no)
      JOIN unnest(p_cn_nos) AS requested_cn(cn_no)
        ON public.canonical_cn_key(existing_cn.cn_no)
         = public.canonical_cn_key(requested_cn.cn_no)
    );
$$;

GRANT EXECUTE ON FUNCTION public.find_active_bills_covering_cns(text[], uuid) TO authenticated;

-- Keep integrity trigger aligned with the same GLOBAL canonical overlap check.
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

NOTIFY pgrst, 'reload schema';


-- ===== 20260926140000_ensure_payment_receipt_amount_edits.sql =====
-- Ensure active payment receipts can be edited (amount, allocations, links).
-- Idempotent: recreates the protect trigger function in the edit-allowing form.
-- Reversed receipts stay locked; branch_code stays frozen.

CREATE OR REPLACE FUNCTION public.fn_protect_receipt_record()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.amount IS NULL OR NEW.amount <= 0 THEN
    RAISE EXCEPTION 'Receipt amount must be greater than zero.';
  END IF;

  IF OLD.branch_code IS DISTINCT FROM NEW.branch_code THEN
    RAISE EXCEPTION 'Branch cannot be changed on a payment receipt.';
  END IF;

  IF OLD.status = 'REVERSED' AND NEW.status IS DISTINCT FROM 'REVERSED' THEN
    RAISE EXCEPTION 'Reversed payment receipts cannot be reactivated.';
  END IF;

  RETURN NEW;
END;
$$;


-- ===== 20260926150000_harden_and_extend_audit_logs.sql =====
-- Harden ledger_audit_logs (append-only) and extend coverage to master data:
-- parties, brokers, vehicles, users. Improve actor attribution when auth.uid()
-- is null (service role) by falling back to row attribution columns.
-- Also add auth_login_attempts for failed/successful login proof.

-- ---------------------------------------------------------------------------
-- 1) Actor helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_set_audit_actor(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM set_config('app.actor_id', COALESCE(p_actor_id::text, ''), true);
END;
$$;

COMMENT ON FUNCTION public.fn_set_audit_actor(uuid) IS
  'Sets transaction-local app.actor_id for audit triggers when auth.uid() is null (e.g. service role). Must run in the same DB transaction as the mutation.';

GRANT EXECUTE ON FUNCTION public.fn_set_audit_actor(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_resolve_audit_actor(p_old jsonb, p_new jsonb)
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    auth.uid(),
    NULLIF(current_setting('app.actor_id', true), '')::uuid,
    NULLIF(COALESCE(p_new, '{}'::jsonb)->>'updated_by', '')::uuid,
    NULLIF(COALESCE(p_new, '{}'::jsonb)->>'cancelled_by', '')::uuid,
    NULLIF(COALESCE(p_new, '{}'::jsonb)->>'reversed_by', '')::uuid,
    NULLIF(COALESCE(p_new, '{}'::jsonb)->>'deleted_by', '')::uuid,
    NULLIF(COALESCE(p_new, '{}'::jsonb)->>'assigned_by', '')::uuid,
    NULLIF(COALESCE(p_new, '{}'::jsonb)->>'created_by', '')::uuid,
    NULLIF(COALESCE(p_old, '{}'::jsonb)->>'updated_by', '')::uuid,
    NULLIF(COALESCE(p_old, '{}'::jsonb)->>'cancelled_by', '')::uuid,
    NULLIF(COALESCE(p_old, '{}'::jsonb)->>'reversed_by', '')::uuid,
    NULLIF(COALESCE(p_old, '{}'::jsonb)->>'deleted_by', '')::uuid,
    NULLIF(COALESCE(p_old, '{}'::jsonb)->>'created_by', '')::uuid
  );
$$;

-- ---------------------------------------------------------------------------
-- 2) Widen entity_type CHECK
-- ---------------------------------------------------------------------------

ALTER TABLE public.ledger_audit_logs
  DROP CONSTRAINT IF EXISTS ledger_audit_logs_entity_type_check;

ALTER TABLE public.ledger_audit_logs
  ADD CONSTRAINT ledger_audit_logs_entity_type_check
  CHECK (entity_type IN (
    'bill',
    'payment',
    'consignment',
    'challan',
    'challan_bill',
    'challan_payment',
    'party',
    'broker',
    'vehicle',
    'user'
  ));

COMMENT ON TABLE public.ledger_audit_logs IS
  'Append-only history of financial and master-data changes. Rows from the same database transaction share txid.';

-- ---------------------------------------------------------------------------
-- 3) Replace audit trigger function (actor + master entity refs)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_ledger_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entity_type text := TG_ARGV[0];
  v_omit text[] := ARRAY['updated_at'];
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
  v_action text;
  v_entity_id uuid;
  v_entity_ref text;
  v_old_party uuid;
  v_new_party uuid;
  v_old_broker uuid;
  v_new_broker uuid;
  v_actor uuid;
BEGIN
  IF v_entity_type = 'consignment' THEN
    v_omit := v_omit || ARRAY['packages'];
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_new := public.fn_jsonb_omit_keys(to_jsonb(NEW), v_omit);
    v_changed := public.fn_jsonb_changed_keys(NULL, v_new);
    v_action := 'insert';
    v_entity_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_old := public.fn_jsonb_omit_keys(to_jsonb(OLD), v_omit);
    v_changed := public.fn_jsonb_changed_keys(v_old, NULL);
    v_action := 'delete';
    v_entity_id := OLD.id;
  ELSE
    v_old := public.fn_jsonb_omit_keys(to_jsonb(OLD), v_omit);
    v_new := public.fn_jsonb_omit_keys(to_jsonb(NEW), v_omit);
    v_changed := public.fn_jsonb_changed_keys(v_old, v_new);

    IF COALESCE(cardinality(v_changed), 0) = 0 THEN
      RETURN NULL;
    END IF;

    v_action := 'update';

    IF COALESCE(v_old->>'status', '') IS DISTINCT FROM COALESCE(v_new->>'status', '') THEN
      IF v_new->>'status' = 'CANCELLED' THEN
        v_action := 'cancel';
      ELSIF v_new->>'status' = 'REVERSED' THEN
        v_action := 'reverse';
      END IF;
    END IF;

    IF (v_old->>'party_id') IS DISTINCT FROM (v_new->>'party_id')
       OR (v_old->>'billing_party_id') IS DISTINCT FROM (v_new->>'billing_party_id')
       OR (v_old->>'broker_id') IS DISTINCT FROM (v_new->>'broker_id')
       OR (v_old->>'party_ledger_account_id') IS DISTINCT FROM (v_new->>'party_ledger_account_id')
       OR (v_old->>'broker_ledger_account_id') IS DISTINCT FROM (v_new->>'broker_ledger_account_id') THEN
      v_action := 'reassign';
    END IF;

    v_entity_id := NEW.id;
  END IF;

  v_entity_ref := COALESCE(
    v_new->>'bill_ref_no',
    v_old->>'bill_ref_no',
    v_new->>'cn_no',
    v_old->>'cn_no',
    v_new->>'challan_no',
    v_old->>'challan_no',
    v_new->>'reference_no',
    v_old->>'reference_no',
    v_new->>'vehicle_no',
    v_old->>'vehicle_no',
    v_new->>'employee_code',
    v_old->>'employee_code',
    v_new->>'code',
    v_old->>'code',
    v_new->>'full_name',
    v_old->>'full_name',
    v_new->>'name',
    v_old->>'name',
    v_entity_id::text
  );

  v_old_party := COALESCE((v_old->>'party_id')::uuid, (v_old->>'billing_party_id')::uuid);
  v_new_party := COALESCE((v_new->>'party_id')::uuid, (v_new->>'billing_party_id')::uuid);
  v_old_broker := (v_old->>'broker_id')::uuid;
  v_new_broker := (v_new->>'broker_id')::uuid;

  -- For party entity itself, index by party id for admin filters
  IF v_entity_type = 'party' THEN
    v_old_party := COALESCE(v_old_party, (v_old->>'id')::uuid);
    v_new_party := COALESCE(v_new_party, (v_new->>'id')::uuid, v_entity_id);
  END IF;

  IF v_entity_type = 'broker' THEN
    v_old_broker := COALESCE(v_old_broker, (v_old->>'id')::uuid);
    v_new_broker := COALESCE(v_new_broker, (v_new->>'id')::uuid, v_entity_id);
  END IF;

  v_actor := public.fn_resolve_audit_actor(v_old, v_new);

  INSERT INTO public.ledger_audit_logs (
    actor_id,
    entity_type,
    entity_id,
    entity_ref,
    action,
    old_party_id,
    new_party_id,
    old_broker_id,
    new_broker_id,
    changed_fields,
    old_data,
    new_data
  ) VALUES (
    v_actor,
    v_entity_type,
    v_entity_id,
    v_entity_ref,
    v_action,
    v_old_party,
    v_new_party,
    v_old_broker,
    v_new_broker,
    COALESCE(v_changed, ARRAY[]::text[]),
    v_old,
    v_new
  );

  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4) Master-data triggers
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS trg_ledger_audit_parties ON public.parties;
CREATE TRIGGER trg_ledger_audit_parties
  AFTER INSERT OR UPDATE OR DELETE ON public.parties
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('party');

DROP TRIGGER IF EXISTS trg_ledger_audit_brokers ON public.brokers;
CREATE TRIGGER trg_ledger_audit_brokers
  AFTER INSERT OR UPDATE OR DELETE ON public.brokers
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('broker');

DROP TRIGGER IF EXISTS trg_ledger_audit_vehicles ON public.vehicles;
CREATE TRIGGER trg_ledger_audit_vehicles
  AFTER INSERT OR UPDATE OR DELETE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('vehicle');

DROP TRIGGER IF EXISTS trg_ledger_audit_users ON public.users;
CREATE TRIGGER trg_ledger_audit_users
  AFTER INSERT OR UPDATE OR DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('user');

-- ---------------------------------------------------------------------------
-- 5) Append-only enforcement
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_ledger_audit_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Intentional retention/purge jobs may set app.allow_audit_purge=true for this txn.
  IF TG_OP = 'DELETE'
     AND lower(COALESCE(current_setting('app.allow_audit_purge', true), '')) = 'true' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'ledger_audit_logs is append-only (no % allowed)', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_audit_immutable ON public.ledger_audit_logs;
CREATE TRIGGER trg_ledger_audit_immutable
  BEFORE UPDATE OR DELETE ON public.ledger_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_immutable();

REVOKE INSERT, UPDATE, DELETE ON public.ledger_audit_logs FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.ledger_audit_logs FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.ledger_audit_logs FROM authenticated;
-- service_role may still delete when app.allow_audit_purge is set (scripts only).
GRANT SELECT ON public.ledger_audit_logs TO authenticated;
GRANT SELECT ON public.ledger_audit_logs TO service_role;

CREATE OR REPLACE FUNCTION public.fn_allow_audit_purge()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM set_config('app.allow_audit_purge', 'true', true);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_allow_audit_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_allow_audit_purge() TO service_role;

-- Single-transaction purge so append-only trigger sees app.allow_audit_purge.
CREATE OR REPLACE FUNCTION public.fn_purge_audit_log_ids(p_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN 0;
  END IF;

  PERFORM set_config('app.allow_audit_purge', 'true', true);
  DELETE FROM public.ledger_audit_logs WHERE id = ANY (p_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_purge_audit_log_ids(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_purge_audit_log_ids(uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 6) Auth login attempts (failed + successful proof)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.auth_login_attempts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  employee_code   text,
  role            text,
  success         boolean NOT NULL DEFAULT false,
  failure_reason  text,
  user_id         uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ip_address      inet,
  user_agent      text
);

CREATE INDEX IF NOT EXISTS idx_auth_login_attempts_occurred_at
  ON public.auth_login_attempts (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_auth_login_attempts_employee_code
  ON public.auth_login_attempts (employee_code, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_auth_login_attempts_user_id
  ON public.auth_login_attempts (user_id, occurred_at DESC)
  WHERE user_id IS NOT NULL;

COMMENT ON TABLE public.auth_login_attempts IS
  'Append-only login attempt log (success and failure) for client proof of access.';

ALTER TABLE public.auth_login_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS auth_login_attempts_select_admin ON public.auth_login_attempts;
CREATE POLICY auth_login_attempts_select_admin
  ON public.auth_login_attempts
  FOR SELECT
  TO authenticated
  USING (public.is_admin(auth.uid()));

-- Inserts come from service role / SECURITY DEFINER during login; no client INSERT.
REVOKE INSERT, UPDATE, DELETE ON public.auth_login_attempts FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.auth_login_attempts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.auth_login_attempts FROM authenticated;
GRANT SELECT ON public.auth_login_attempts TO authenticated;
GRANT SELECT, INSERT ON public.auth_login_attempts TO service_role;

CREATE OR REPLACE FUNCTION public.fn_auth_login_attempts_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'auth_login_attempts is append-only (no % allowed)', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_auth_login_attempts_immutable ON public.auth_login_attempts;
CREATE TRIGGER trg_auth_login_attempts_immutable
  BEFORE UPDATE OR DELETE ON public.auth_login_attempts
  FOR EACH ROW EXECUTE FUNCTION public.fn_auth_login_attempts_immutable();

NOTIFY pgrst, 'reload schema';


-- ===== 20260926160000_audit_phase_c_config_entities.sql =====
-- Phase C: audit coverage for branches, CN ranges, party_branches.
-- Omit next_cn_no from CN-range diffs so routine CN allocation does not flood logs.

-- ---------------------------------------------------------------------------
-- 1) party_branches: add surrogate uuid for audit entity_id
-- ---------------------------------------------------------------------------

ALTER TABLE public.party_branches
  ADD COLUMN IF NOT EXISTS id uuid;

UPDATE public.party_branches
SET id = gen_random_uuid()
WHERE id IS NULL;

ALTER TABLE public.party_branches
  ALTER COLUMN id SET DEFAULT gen_random_uuid();

ALTER TABLE public.party_branches
  ALTER COLUMN id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_party_branches_id
  ON public.party_branches (id);

-- ---------------------------------------------------------------------------
-- 2) Widen entity_type CHECK
-- ---------------------------------------------------------------------------

ALTER TABLE public.ledger_audit_logs
  DROP CONSTRAINT IF EXISTS ledger_audit_logs_entity_type_check;

ALTER TABLE public.ledger_audit_logs
  ADD CONSTRAINT ledger_audit_logs_entity_type_check
  CHECK (entity_type IN (
    'bill',
    'payment',
    'consignment',
    'challan',
    'challan_bill',
    'challan_payment',
    'party',
    'broker',
    'vehicle',
    'user',
    'branch',
    'cn_range',
    'party_branch'
  ));

COMMENT ON TABLE public.ledger_audit_logs IS
  'Append-only history of financial, master-data, and config changes. Rows from the same database transaction share txid.';

-- ---------------------------------------------------------------------------
-- 3) Replace audit trigger function
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_ledger_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entity_type text := TG_ARGV[0];
  v_omit text[] := ARRAY['updated_at'];
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
  v_action text;
  v_entity_id uuid;
  v_entity_ref text;
  v_old_party uuid;
  v_new_party uuid;
  v_old_broker uuid;
  v_new_broker uuid;
  v_actor uuid;
BEGIN
  IF v_entity_type = 'consignment' THEN
    v_omit := v_omit || ARRAY['packages'];
  END IF;

  -- CN allocation advances next_cn_no frequently; keep proof of range
  -- assign / status / bound / note edits without flooding the log.
  IF v_entity_type = 'cn_range' THEN
    v_omit := v_omit || ARRAY['next_cn_no'];
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_new := public.fn_jsonb_omit_keys(to_jsonb(NEW), v_omit);
    v_changed := public.fn_jsonb_changed_keys(NULL, v_new);
    v_action := 'insert';
    v_entity_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_old := public.fn_jsonb_omit_keys(to_jsonb(OLD), v_omit);
    v_changed := public.fn_jsonb_changed_keys(v_old, NULL);
    v_action := 'delete';
    v_entity_id := OLD.id;
  ELSE
    v_old := public.fn_jsonb_omit_keys(to_jsonb(OLD), v_omit);
    v_new := public.fn_jsonb_omit_keys(to_jsonb(NEW), v_omit);
    v_changed := public.fn_jsonb_changed_keys(v_old, v_new);

    IF COALESCE(cardinality(v_changed), 0) = 0 THEN
      RETURN NULL;
    END IF;

    v_action := 'update';

    IF COALESCE(v_old->>'status', '') IS DISTINCT FROM COALESCE(v_new->>'status', '') THEN
      IF v_new->>'status' = 'CANCELLED' THEN
        v_action := 'cancel';
      ELSIF v_new->>'status' = 'REVERSED' THEN
        v_action := 'reverse';
      END IF;
    END IF;

    IF (v_old->>'party_id') IS DISTINCT FROM (v_new->>'party_id')
       OR (v_old->>'billing_party_id') IS DISTINCT FROM (v_new->>'billing_party_id')
       OR (v_old->>'broker_id') IS DISTINCT FROM (v_new->>'broker_id')
       OR (v_old->>'party_ledger_account_id') IS DISTINCT FROM (v_new->>'party_ledger_account_id')
       OR (v_old->>'broker_ledger_account_id') IS DISTINCT FROM (v_new->>'broker_ledger_account_id') THEN
      v_action := 'reassign';
    END IF;

    v_entity_id := NEW.id;
  END IF;

  v_entity_ref := COALESCE(
    v_new->>'bill_ref_no',
    v_old->>'bill_ref_no',
    v_new->>'cn_no',
    v_old->>'cn_no',
    v_new->>'challan_no',
    v_old->>'challan_no',
    v_new->>'reference_no',
    v_old->>'reference_no',
    v_new->>'vehicle_no',
    v_old->>'vehicle_no',
    v_new->>'employee_code',
    v_old->>'employee_code',
    v_new->>'code',
    v_old->>'code',
    v_new->>'full_name',
    v_old->>'full_name',
    v_new->>'name',
    v_old->>'name',
    CASE
      WHEN v_entity_type = 'cn_range' THEN
        format(
          '%s-%s',
          COALESCE(v_new->>'range_start', v_old->>'range_start', '?'),
          COALESCE(v_new->>'range_end', v_old->>'range_end', '?')
        )
      WHEN v_entity_type = 'party_branch' THEN
        format(
          '%s@%s',
          left(COALESCE(v_new->>'party_id', v_old->>'party_id', '?'), 8),
          COALESCE(v_new->>'branch_code', v_old->>'branch_code', '?')
        )
      ELSE NULL
    END,
    v_entity_id::text
  );

  v_old_party := COALESCE((v_old->>'party_id')::uuid, (v_old->>'billing_party_id')::uuid);
  v_new_party := COALESCE((v_new->>'party_id')::uuid, (v_new->>'billing_party_id')::uuid);
  v_old_broker := (v_old->>'broker_id')::uuid;
  v_new_broker := (v_new->>'broker_id')::uuid;

  IF v_entity_type = 'party' THEN
    v_old_party := COALESCE(v_old_party, (v_old->>'id')::uuid);
    v_new_party := COALESCE(v_new_party, (v_new->>'id')::uuid, v_entity_id);
  END IF;

  IF v_entity_type = 'party_branch' THEN
    v_old_party := COALESCE(v_old_party, (v_old->>'party_id')::uuid);
    v_new_party := COALESCE(v_new_party, (v_new->>'party_id')::uuid);
  END IF;

  IF v_entity_type = 'broker' THEN
    v_old_broker := COALESCE(v_old_broker, (v_old->>'id')::uuid);
    v_new_broker := COALESCE(v_new_broker, (v_new->>'id')::uuid, v_entity_id);
  END IF;

  v_actor := public.fn_resolve_audit_actor(v_old, v_new);

  INSERT INTO public.ledger_audit_logs (
    actor_id,
    entity_type,
    entity_id,
    entity_ref,
    action,
    old_party_id,
    new_party_id,
    old_broker_id,
    new_broker_id,
    changed_fields,
    old_data,
    new_data
  ) VALUES (
    v_actor,
    v_entity_type,
    v_entity_id,
    v_entity_ref,
    v_action,
    v_old_party,
    v_new_party,
    v_old_broker,
    v_new_broker,
    COALESCE(v_changed, ARRAY[]::text[]),
    v_old,
    v_new
  );

  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4) Triggers
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS trg_ledger_audit_branches ON public.branches;
CREATE TRIGGER trg_ledger_audit_branches
  AFTER INSERT OR UPDATE OR DELETE ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('branch');

DROP TRIGGER IF EXISTS trg_ledger_audit_cn_ranges ON public.branch_cn_ranges;
CREATE TRIGGER trg_ledger_audit_cn_ranges
  AFTER INSERT OR UPDATE OR DELETE ON public.branch_cn_ranges
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('cn_range');

DROP TRIGGER IF EXISTS trg_ledger_audit_party_branches ON public.party_branches;
CREATE TRIGGER trg_ledger_audit_party_branches
  AFTER INSERT OR UPDATE OR DELETE ON public.party_branches
  FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_audit_row('party_branch');

NOTIFY pgrst, 'reload schema';


-- ===== 20260926170000_audit_reason_and_movement.sql =====
-- Store explicit reason + movement summary on every audit event.
-- Add change_reason on financial/config rows so edits carry a required reason
-- into the append-only audit trail (before/after snapshots already exist).

-- ---------------------------------------------------------------------------
-- 1) Audit columns
-- ---------------------------------------------------------------------------

ALTER TABLE public.ledger_audit_logs
  ADD COLUMN IF NOT EXISTS reason text,
  ADD COLUMN IF NOT EXISTS movement_summary text;

COMMENT ON COLUMN public.ledger_audit_logs.reason IS
  'Human reason for the change (cancel/reverse/delete/edit/reassign).';
COMMENT ON COLUMN public.ledger_audit_logs.movement_summary IS
  'Readable movement detail (party/broker/CN coverage changes).';

CREATE INDEX IF NOT EXISTS idx_ledger_audit_reason
  ON public.ledger_audit_logs (occurred_at DESC)
  WHERE reason IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2) change_reason on mutable financial tables
-- ---------------------------------------------------------------------------

ALTER TABLE public.party_billing_records
  ADD COLUMN IF NOT EXISTS change_reason text;

ALTER TABLE public.party_payment_receipts
  ADD COLUMN IF NOT EXISTS change_reason text;

ALTER TABLE public.broker_challan_billing_records
  ADD COLUMN IF NOT EXISTS change_reason text;

ALTER TABLE public.broker_challan_payment_receipts
  ADD COLUMN IF NOT EXISTS change_reason text;

ALTER TABLE public.challans
  ADD COLUMN IF NOT EXISTS change_reason text;

ALTER TABLE public.consignments
  ADD COLUMN IF NOT EXISTS change_reason text;

-- ---------------------------------------------------------------------------
-- 3) Trigger: extract reason + movement into audit row
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_ledger_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entity_type text := TG_ARGV[0];
  v_omit text[] := ARRAY['updated_at'];
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
  v_action text;
  v_entity_id uuid;
  v_entity_ref text;
  v_old_party uuid;
  v_new_party uuid;
  v_old_broker uuid;
  v_new_broker uuid;
  v_actor uuid;
  v_reason text;
  v_movement text;
  v_parts text[] := ARRAY[]::text[];
BEGIN
  IF v_entity_type = 'consignment' THEN
    v_omit := v_omit || ARRAY['packages'];
  END IF;

  IF v_entity_type = 'cn_range' THEN
    v_omit := v_omit || ARRAY['next_cn_no'];
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_new := public.fn_jsonb_omit_keys(to_jsonb(NEW), v_omit);
    v_changed := public.fn_jsonb_changed_keys(NULL, v_new);
    v_action := 'insert';
    v_entity_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_old := public.fn_jsonb_omit_keys(to_jsonb(OLD), v_omit);
    v_changed := public.fn_jsonb_changed_keys(v_old, NULL);
    v_action := 'delete';
    v_entity_id := OLD.id;
  ELSE
    v_old := public.fn_jsonb_omit_keys(to_jsonb(OLD), v_omit);
    v_new := public.fn_jsonb_omit_keys(to_jsonb(NEW), v_omit);
    v_changed := public.fn_jsonb_changed_keys(v_old, v_new);

    IF COALESCE(cardinality(v_changed), 0) = 0 THEN
      RETURN NULL;
    END IF;

    v_action := 'update';

    IF COALESCE(v_old->>'status', '') IS DISTINCT FROM COALESCE(v_new->>'status', '') THEN
      IF v_new->>'status' = 'CANCELLED' THEN
        v_action := 'cancel';
      ELSIF v_new->>'status' = 'REVERSED' THEN
        v_action := 'reverse';
      END IF;
    END IF;

    IF (v_old->>'party_id') IS DISTINCT FROM (v_new->>'party_id')
       OR (v_old->>'billing_party_id') IS DISTINCT FROM (v_new->>'billing_party_id')
       OR (v_old->>'broker_id') IS DISTINCT FROM (v_new->>'broker_id')
       OR (v_old->>'party_ledger_account_id') IS DISTINCT FROM (v_new->>'party_ledger_account_id')
       OR (v_old->>'broker_ledger_account_id') IS DISTINCT FROM (v_new->>'broker_ledger_account_id') THEN
      v_action := 'reassign';
    END IF;

    v_entity_id := NEW.id;
  END IF;

  v_entity_ref := COALESCE(
    v_new->>'bill_ref_no',
    v_old->>'bill_ref_no',
    v_new->>'cn_no',
    v_old->>'cn_no',
    v_new->>'challan_no',
    v_old->>'challan_no',
    v_new->>'reference_no',
    v_old->>'reference_no',
    v_new->>'vehicle_no',
    v_old->>'vehicle_no',
    v_new->>'employee_code',
    v_old->>'employee_code',
    v_new->>'code',
    v_old->>'code',
    v_new->>'full_name',
    v_old->>'full_name',
    v_new->>'name',
    v_old->>'name',
    CASE
      WHEN v_entity_type = 'cn_range' THEN
        format(
          '%s-%s',
          COALESCE(v_new->>'range_start', v_old->>'range_start', '?'),
          COALESCE(v_new->>'range_end', v_old->>'range_end', '?')
        )
      WHEN v_entity_type = 'party_branch' THEN
        format(
          '%s@%s',
          left(COALESCE(v_new->>'party_id', v_old->>'party_id', '?'), 8),
          COALESCE(v_new->>'branch_code', v_old->>'branch_code', '?')
        )
      ELSE NULL
    END,
    v_entity_id::text
  );

  v_old_party := COALESCE((v_old->>'party_id')::uuid, (v_old->>'billing_party_id')::uuid);
  v_new_party := COALESCE((v_new->>'party_id')::uuid, (v_new->>'billing_party_id')::uuid);
  v_old_broker := (v_old->>'broker_id')::uuid;
  v_new_broker := (v_new->>'broker_id')::uuid;

  IF v_entity_type = 'party' THEN
    v_old_party := COALESCE(v_old_party, (v_old->>'id')::uuid);
    v_new_party := COALESCE(v_new_party, (v_new->>'id')::uuid, v_entity_id);
  END IF;

  IF v_entity_type = 'party_branch' THEN
    v_old_party := COALESCE(v_old_party, (v_old->>'party_id')::uuid);
    v_new_party := COALESCE(v_new_party, (v_new->>'party_id')::uuid);
  END IF;

  IF v_entity_type = 'broker' THEN
    v_old_broker := COALESCE(v_old_broker, (v_old->>'id')::uuid);
    v_new_broker := COALESCE(v_new_broker, (v_new->>'id')::uuid, v_entity_id);
  END IF;

  v_actor := public.fn_resolve_audit_actor(v_old, v_new);

  -- Prefer explicit business reasons; fall back to change_reason on edits.
  v_reason := NULLIF(trim(COALESCE(
    v_new->>'cancel_reason',
    v_old->>'cancel_reason',
    v_new->>'reversal_reason',
    v_old->>'reversal_reason',
    v_new->>'delete_reason',
    v_old->>'delete_reason',
    v_new->>'change_reason',
    v_old->>'change_reason',
    ''
  )), '');

  IF v_old_party IS DISTINCT FROM v_new_party AND (v_old_party IS NOT NULL OR v_new_party IS NOT NULL) THEN
    v_parts := array_append(
      v_parts,
      format('party %s → %s', COALESCE(v_old_party::text, '—'), COALESCE(v_new_party::text, '—'))
    );
  END IF;

  IF v_old_broker IS DISTINCT FROM v_new_broker AND (v_old_broker IS NOT NULL OR v_new_broker IS NOT NULL) THEN
    v_parts := array_append(
      v_parts,
      format('broker %s → %s', COALESCE(v_old_broker::text, '—'), COALESCE(v_new_broker::text, '—'))
    );
  END IF;

  IF (v_old->>'covered_cn_nos') IS DISTINCT FROM (v_new->>'covered_cn_nos') THEN
    v_parts := array_append(v_parts, 'covered CNs changed');
  END IF;

  IF (v_old->>'linked_cn_nos') IS DISTINCT FROM (v_new->>'linked_cn_nos') THEN
    v_parts := array_append(v_parts, 'linked CNs changed');
  END IF;

  IF (v_old->>'related_billing_record_ids') IS DISTINCT FROM (v_new->>'related_billing_record_ids')
     OR (v_old->>'bill_allocations') IS DISTINCT FROM (v_new->>'bill_allocations') THEN
    v_parts := array_append(v_parts, 'bill allocation / settlement changed');
  END IF;

  IF (v_old->>'amount') IS DISTINCT FROM (v_new->>'amount') THEN
    v_parts := array_append(
      v_parts,
      format('amount %s → %s', COALESCE(v_old->>'amount', '—'), COALESCE(v_new->>'amount', '—'))
    );
  END IF;

  IF (v_old->>'status') IS DISTINCT FROM (v_new->>'status') THEN
    v_parts := array_append(
      v_parts,
      format('status %s → %s', COALESCE(v_old->>'status', '—'), COALESCE(v_new->>'status', '—'))
    );
  END IF;

  IF (v_old->>'branch_code') IS DISTINCT FROM (v_new->>'branch_code') THEN
    v_parts := array_append(
      v_parts,
      format('branch %s → %s', COALESCE(v_old->>'branch_code', '—'), COALESCE(v_new->>'branch_code', '—'))
    );
  END IF;

  IF cardinality(v_parts) > 0 THEN
    v_movement := array_to_string(v_parts, '; ');
  ELSE
    v_movement := NULL;
  END IF;

  INSERT INTO public.ledger_audit_logs (
    actor_id,
    entity_type,
    entity_id,
    entity_ref,
    action,
    old_party_id,
    new_party_id,
    old_broker_id,
    new_broker_id,
    changed_fields,
    old_data,
    new_data,
    reason,
    movement_summary
  ) VALUES (
    v_actor,
    v_entity_type,
    v_entity_id,
    v_entity_ref,
    v_action,
    v_old_party,
    v_new_party,
    v_old_broker,
    v_new_broker,
    COALESCE(v_changed, ARRAY[]::text[]),
    v_old,
    v_new,
    v_reason,
    v_movement
  );

  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4) Reassign RPCs accept / store reason
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.fn_reassign_billing_record_party(uuid, uuid, uuid, boolean);

CREATE OR REPLACE FUNCTION public.fn_reassign_billing_record_party(
  p_bill_id uuid,
  p_old_party_id uuid,
  p_new_party_id uuid,
  p_confirm_move_payments boolean DEFAULT false,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bill public.party_billing_records;
  v_new_account_id uuid;
  v_new_party_name text;
  v_payment public.party_payment_receipts;
  v_bill_ids uuid[];
  v_exclusive_payment_ids uuid[] := ARRAY[]::uuid[];
  v_blocked_payment_ids uuid[] := ARRAY[]::uuid[];
  v_moved_payment_ids uuid[] := ARRAY[]::uuid[];
  v_exclusive_count integer := 0;
  v_moved_cn_count integer := 0;
  v_covered_cn_nos text[];
  v_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Reassign reason is required.';
  END IF;

  IF p_new_party_id IS NULL OR p_old_party_id IS NULL OR p_bill_id IS NULL THEN
    RAISE EXCEPTION 'Bill and party ids are required.';
  END IF;

  IF p_new_party_id = p_old_party_id THEN
    RAISE EXCEPTION 'New party is the same as the current party';
  END IF;

  SELECT *
  INTO v_bill
  FROM public.party_billing_records
  WHERE id = p_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Billing record not found';
  END IF;

  IF v_bill.party_id IS DISTINCT FROM p_old_party_id THEN
    RAISE EXCEPTION 'Billing record not found';
  END IF;

  IF v_bill.status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Only active billing records can be reassigned';
  END IF;

  SELECT p.name, a.id
  INTO v_new_party_name, v_new_account_id
  FROM public.parties p
  JOIN public.party_ledger_accounts a ON a.party_id = p.id
  WHERE p.id = p_new_party_id
    AND p.is_active = true;

  IF v_new_account_id IS NULL THEN
    RAISE EXCEPTION 'New party not found, is inactive, or does not have a ledger account';
  END IF;

  FOR v_payment IN
    SELECT *
    FROM public.party_payment_receipts
    WHERE status = 'ACTIVE'
      AND (
        related_billing_record_ids @> ARRAY[p_bill_id]::uuid[]
        OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(bill_allocations, '[]'::jsonb)) alloc
          WHERE (alloc->>'billing_record_id')::uuid = p_bill_id
        )
      )
  LOOP
    SELECT ARRAY(
      SELECT DISTINCT x
      FROM (
        SELECT unnest(COALESCE(v_payment.related_billing_record_ids, ARRAY[]::uuid[])) AS x
        UNION ALL
        SELECT (alloc->>'billing_record_id')::uuid
        FROM jsonb_array_elements(COALESCE(v_payment.bill_allocations, '[]'::jsonb)) alloc
        WHERE NULLIF(alloc->>'billing_record_id', '') IS NOT NULL
      ) ids
      WHERE x IS NOT NULL
    )
    INTO v_bill_ids;

    IF (
      SELECT COUNT(DISTINCT bill_id)
      FROM unnest(v_bill_ids) AS bill_id
      WHERE bill_id IS NOT NULL
    ) > 1 THEN
      v_blocked_payment_ids := array_append(v_blocked_payment_ids, v_payment.id);
    ELSE
      v_exclusive_payment_ids := array_append(v_exclusive_payment_ids, v_payment.id);
    END IF;
  END LOOP;

  IF cardinality(v_blocked_payment_ids) > 0 THEN
    RAISE EXCEPTION '% payment receipt(s) linked to this bill also cover other bills. Reverse those payments first, then reassign the bill.',
      cardinality(v_blocked_payment_ids)
      USING ERRCODE = 'P0409';
  END IF;

  v_exclusive_count := COALESCE(cardinality(v_exclusive_payment_ids), 0);

  IF v_exclusive_count > 0 AND NOT COALESCE(p_confirm_move_payments, false) THEN
    RAISE EXCEPTION 'This bill has % linked payment(s). Confirm moving both the bill and those payments. Covered CNs move with the bill.',
      v_exclusive_count
      USING ERRCODE = 'P0409';
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT trim(cn_no)
    FROM unnest(COALESCE(v_bill.covered_cn_nos, ARRAY[]::text[])) AS cn_no
    WHERE trim(cn_no) <> ''
  )
  INTO v_covered_cn_nos;

  IF COALESCE(cardinality(v_covered_cn_nos), 0) > 0 THEN
    UPDATE public.consignments
    SET
      billing_party_id = p_new_party_id,
      change_reason = v_reason
    WHERE trim(cn_no) = ANY (v_covered_cn_nos)
      AND cancel_cn = false
      AND deleted_at IS NULL;

    GET DIAGNOSTICS v_moved_cn_count = ROW_COUNT;
  END IF;

  UPDATE public.party_billing_records
  SET
    party_id = p_new_party_id,
    party_ledger_account_id = v_new_account_id,
    change_reason = v_reason
  WHERE id = p_bill_id;

  IF v_exclusive_count > 0 AND COALESCE(p_confirm_move_payments, false) THEN
    UPDATE public.party_payment_receipts
    SET
      party_id = p_new_party_id,
      party_ledger_account_id = v_new_account_id,
      change_reason = v_reason
    WHERE id = ANY (v_exclusive_payment_ids);

    v_moved_payment_ids := v_exclusive_payment_ids;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', p_bill_id,
    'bill_ref_no', v_bill.bill_ref_no,
    'old_party_id', p_old_party_id,
    'new_party_id', p_new_party_id,
    'new_party_name', v_new_party_name,
    'moved_payment_count', COALESCE(cardinality(v_moved_payment_ids), 0),
    'moved_cn_count', COALESCE(v_moved_cn_count, 0),
    'reason', v_reason
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_reassign_billing_record_party(uuid, uuid, uuid, boolean, text) TO authenticated;

DROP FUNCTION IF EXISTS public.fn_reassign_payment_receipt_party(uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.fn_reassign_payment_receipt_party(
  p_receipt_id uuid,
  p_old_party_id uuid,
  p_new_party_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt public.party_payment_receipts;
  v_new_account_id uuid;
  v_new_party_name text;
  v_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Reassign reason is required.';
  END IF;

  IF p_receipt_id IS NULL OR p_old_party_id IS NULL OR p_new_party_id IS NULL THEN
    RAISE EXCEPTION 'Receipt and party ids are required.';
  END IF;

  IF p_new_party_id = p_old_party_id THEN
    RAISE EXCEPTION 'New party is the same as the current party';
  END IF;

  SELECT *
  INTO v_receipt
  FROM public.party_payment_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment receipt not found';
  END IF;

  IF v_receipt.party_id IS DISTINCT FROM p_old_party_id THEN
    RAISE EXCEPTION 'Payment receipt not found';
  END IF;

  IF v_receipt.status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Only active payment receipts can be reassigned';
  END IF;

  SELECT p.name, a.id
  INTO v_new_party_name, v_new_account_id
  FROM public.parties p
  JOIN public.party_ledger_accounts a ON a.party_id = p.id
  WHERE p.id = p_new_party_id
    AND p.is_active = true;

  IF v_new_account_id IS NULL THEN
    RAISE EXCEPTION 'New party not found, is inactive, or does not have a ledger account';
  END IF;

  UPDATE public.party_payment_receipts
  SET
    party_id = p_new_party_id,
    party_ledger_account_id = v_new_account_id,
    change_reason = v_reason
  WHERE id = p_receipt_id;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', p_receipt_id,
    'old_party_id', p_old_party_id,
    'new_party_id', p_new_party_id,
    'new_party_name', v_new_party_name,
    'reason', v_reason
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_reassign_payment_receipt_party(uuid, uuid, uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';


-- ===== 20261001120000_app_sessions.sql =====
-- App-owned login sessions (replaces Supabase refresh-token sessions for the web app).
-- The browser holds an opaque random token in an httpOnly cookie; only its SHA-256
-- hash is stored here. Sessions slide forward on use and never rotate, so
-- concurrent requests cannot invalidate each other.

CREATE TABLE IF NOT EXISTS public.app_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  remember_me boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip_address inet,
  user_agent text
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_user_active
  ON public.app_sessions (user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_app_sessions_expires_at
  ON public.app_sessions (expires_at);

-- Service role only: no policies for anon/authenticated.
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_sessions FROM anon, authenticated;


-- ===== 20261025123000_ledger_extra_amount_fix_ob.sql =====
-- Party ledger: expose bill extra charges and only flag OB when
-- Billed > CNS Amount + Extra Amount.
--
-- Bill amount = cn_total_amount + added_other_charges_amount + vehicle_cancel_charges_total
-- So Extra = added_other_charges + vehicle_cancel.
--
-- Unbilled  = GREATEST(CNS + Extra − Billed, 0)   -- CN freight still not covered
-- Overbilled = GREATEST(Billed − CNS − Extra, 0)  -- true anomaly only

DROP VIEW IF EXISTS public.vw_party_ledger_summary;

CREATE VIEW public.vw_party_ledger_summary AS
SELECT
  p.id                                    AS party_id,
  p.name                                  AS party_name,
  p.code                                  AS party_code,
  p.phone,
  p.branch_code,
  p.is_active                             AS party_active,
  pla.id                                  AS ledger_account_id,
  pla.opening_balance,
  pla.credit_limit,
  pla.credit_days,
  pla.is_active                           AS ledger_active,
  COALESCE(cns_agg.total_freight, 0)      AS total_cns_amount,
  COALESCE(cns_agg.cns_count, 0)          AS total_cns_count,
  COALESCE(bill_agg.total_extra_amount, 0) AS total_extra_amount,
  COALESCE(bill_agg.total_billed, 0)      AS total_billed,
  COALESCE(pay_agg.total_paid, 0)         AS total_paid,
  GREATEST(
    COALESCE(cns_agg.total_freight, 0)
      + COALESCE(bill_agg.total_extra_amount, 0)
      - COALESCE(bill_agg.total_billed, 0),
    0
  )                                       AS unbilled_amount,
  GREATEST(
    COALESCE(bill_agg.total_billed, 0)
      - COALESCE(cns_agg.total_freight, 0)
      - COALESCE(bill_agg.total_extra_amount, 0),
    0
  )                                       AS overbilled_amount,
  pla.opening_balance
    + COALESCE(bill_agg.total_billed, 0)
    - COALESCE(pay_agg.total_paid, 0)     AS outstanding
FROM public.parties p
JOIN public.party_ledger_accounts pla ON pla.party_id = p.id
LEFT JOIN LATERAL (
  SELECT
    SUM(c.total_freight) AS total_freight,
    COUNT(c.id)          AS cns_count
  FROM public.consignments c
  WHERE c.billing_party_id = p.id
    AND c.cancel_cn = false
    AND c.deleted_at IS NULL
) cns_agg ON true
LEFT JOIN LATERAL (
  SELECT
    SUM(pbr.amount) AS total_billed,
    SUM(
      COALESCE(pbr.added_other_charges_amount, 0)
      + COALESCE(pbr.vehicle_cancel_charges_total, 0)
    ) AS total_extra_amount
  FROM public.party_billing_records pbr
  WHERE pbr.party_id = p.id
    AND pbr.status = 'ACTIVE'
) bill_agg ON true
LEFT JOIN LATERAL (
  SELECT SUM(ppr.amount) AS total_paid
  FROM public.party_payment_receipts ppr
  WHERE ppr.party_id = p.id
    AND ppr.status = 'ACTIVE'
) pay_agg ON true
WHERE
  p.is_active = true
  OR pla.opening_balance <> 0
  OR COALESCE(cns_agg.total_freight, 0) <> 0
  OR COALESCE(bill_agg.total_billed, 0) <> 0
  OR COALESCE(pay_agg.total_paid, 0) <> 0;

DO $$
BEGIN
  EXECUTE 'ALTER VIEW public.vw_party_ledger_summary SET (security_invoker = true)';
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Could not set security_invoker on vw_party_ledger_summary: %', SQLERRM;
END $$;


-- ===== 20261031150000_round_ledger_summary_amounts.sql =====
-- Round party ledger summary amounts to whole rupees (half-down style via FLOOR(x+0.5)
-- is NOT used here; we match app rule: ≤.50 down, >.50 up via:
--   CASE WHEN (x*100)::bigint % 100 > 50 THEN ceil ELSE floor END
-- Simpler and consistent with stored money: ROUND to 0 after half-down in app.
-- DB uses: FLOOR(ABS(x) + 0.5) * SIGN for standard half-up is wrong for .50.
-- App rule: rem paise > 50 → up, else down.
-- Equivalent SQL for non-negative amounts: ROUND(x - 0.0000001) almost, but
-- clearest is: FLOOR(x + 0.499999999) which sends .50 down and .51 up.

DROP VIEW IF EXISTS public.vw_party_ledger_summary;

CREATE VIEW public.vw_party_ledger_summary AS
SELECT
  p.id                                    AS party_id,
  p.name                                  AS party_name,
  p.code                                  AS party_code,
  p.phone,
  p.branch_code,
  p.is_active                             AS party_active,
  pla.id                                  AS ledger_account_id,
  ROUND(pla.opening_balance - 1e-9)::numeric AS opening_balance,
  pla.credit_limit,
  pla.credit_days,
  pla.is_active                           AS ledger_active,
  ROUND(COALESCE(cns_agg.total_freight, 0) - 1e-9)::numeric AS total_cns_amount,
  COALESCE(cns_agg.cns_count, 0)          AS total_cns_count,
  ROUND(COALESCE(bill_agg.total_extra_amount, 0) - 1e-9)::numeric AS total_extra_amount,
  ROUND(COALESCE(bill_agg.total_billed, 0) - 1e-9)::numeric AS total_billed,
  ROUND(COALESCE(pay_agg.total_paid, 0) - 1e-9)::numeric AS total_paid,
  GREATEST(
    ROUND(
      COALESCE(cns_agg.total_freight, 0)
        + COALESCE(bill_agg.total_extra_amount, 0)
        - COALESCE(bill_agg.total_billed, 0)
      - 1e-9
    )::numeric,
    0
  )                                       AS unbilled_amount,
  GREATEST(
    ROUND(
      COALESCE(bill_agg.total_billed, 0)
        - COALESCE(cns_agg.total_freight, 0)
        - COALESCE(bill_agg.total_extra_amount, 0)
      - 1e-9
    )::numeric,
    0
  )                                       AS overbilled_amount,
  ROUND(
    pla.opening_balance
      + COALESCE(bill_agg.total_billed, 0)
      - COALESCE(pay_agg.total_paid, 0)
    - 1e-9
  )::numeric                              AS outstanding
FROM public.parties p
JOIN public.party_ledger_accounts pla ON pla.party_id = p.id
LEFT JOIN LATERAL (
  SELECT
    SUM(c.total_freight) AS total_freight,
    COUNT(c.id)          AS cns_count
  FROM public.consignments c
  WHERE c.billing_party_id = p.id
    AND c.cancel_cn = false
    AND c.deleted_at IS NULL
) cns_agg ON true
LEFT JOIN LATERAL (
  SELECT
    SUM(pbr.amount) AS total_billed,
    SUM(
      COALESCE(pbr.added_other_charges_amount, 0)
      + COALESCE(pbr.vehicle_cancel_charges_total, 0)
    ) AS total_extra_amount
  FROM public.party_billing_records pbr
  WHERE pbr.party_id = p.id
    AND pbr.status = 'ACTIVE'
) bill_agg ON true
LEFT JOIN LATERAL (
  SELECT SUM(ppr.amount) AS total_paid
  FROM public.party_payment_receipts ppr
  WHERE ppr.party_id = p.id
    AND ppr.status = 'ACTIVE'
) pay_agg ON true
WHERE
  p.is_active = true
  OR pla.opening_balance <> 0
  OR COALESCE(cns_agg.total_freight, 0) <> 0
  OR COALESCE(bill_agg.total_billed, 0) <> 0
  OR COALESCE(pay_agg.total_paid, 0) <> 0;

DO $$
BEGIN
  EXECUTE 'ALTER VIEW public.vw_party_ledger_summary SET (security_invoker = true)';
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Could not set security_invoker on vw_party_ledger_summary: %', SQLERRM;
END $$;


-- ===== 20261111000100_lorry_hire_cbs.sql =====
-- CBS payments retain their own voucher and atomically post broker payments to
-- the existing ledger. Legacy challan advances are already paid, not paid again.
CREATE TABLE public.lorry_hire_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challan_id uuid NOT NULL REFERENCES public.challans(id) ON DELETE RESTRICT,
  branch_code text NOT NULL,
  payment_type text NOT NULL CHECK (payment_type IN ('ADVANCE','BALANCE')),
  payment_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  payment_mode text NOT NULL CHECK (payment_mode IN ('CASH','CHEQUE','NEFT','RTGS','UPI')),
  paid_to text NOT NULL CHECK (btrim(paid_to) <> ''),
  reference_no text NOT NULL DEFAULT '',
  bank_name text NOT NULL DEFAULT '',
  narration text NOT NULL CHECK (btrim(narration) <> ''),
  deduction_items jsonb NOT NULL DEFAULT '[]',
  addition_items jsonb NOT NULL DEFAULT '[]',
  deduction_total numeric(14,2) NOT NULL DEFAULT 0,
  addition_total numeric(14,2) NOT NULL DEFAULT 0,
  net_paid_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (net_paid_amount >= 0),
  broker_receipt_id uuid UNIQUE REFERENCES public.broker_challan_payment_receipts(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (payment_mode = 'CASH' OR (btrim(reference_no) <> '' AND btrim(bank_name) <> ''))
);
CREATE INDEX ON public.lorry_hire_payments(challan_id);
ALTER TABLE public.lorry_hire_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY lhp_read ON public.lorry_hire_payments FOR SELECT TO authenticated
  USING (public.can_access_branch(branch_code));
CREATE POLICY lhp_insert ON public.lorry_hire_payments FOR INSERT TO authenticated
  WITH CHECK (public.is_admin(auth.uid()) AND created_by = auth.uid() AND public.can_access_branch(branch_code));
GRANT SELECT, INSERT ON public.lorry_hire_payments TO authenticated;

-- Serialize all broker challan payments, including those made outside CBS.
CREATE FUNCTION public.fn_guard_challan_payment_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ch public.challans%ROWTYPE; allocation jsonb; paid numeric; requested numeric;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF EXISTS (SELECT 1 FROM public.lorry_hire_payments WHERE broker_receipt_id = OLD.id)
      AND (NEW.amount IS DISTINCT FROM OLD.amount OR NEW.challan_allocations IS DISTINCT FROM OLD.challan_allocations
        OR NEW.receipt_date IS DISTINCT FROM OLD.receipt_date OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
        OR NEW.reference_no IS DISTINCT FROM OLD.reference_no OR NEW.bank_name IS DISTINCT FROM OLD.bank_name
        OR NEW.narration IS DISTINCT FROM OLD.narration OR NEW.payer_name IS DISTINCT FROM OLD.payer_name) THEN
      RAISE EXCEPTION 'CBS payment details are immutable. Reverse the receipt and record a new payment.';
    END IF;
  END IF;
  IF NEW.status <> 'ACTIVE' THEN RETURN NEW; END IF;
  IF jsonb_array_length(NEW.challan_allocations) <> (
    SELECT count(DISTINCT a->>'challan_no') FROM jsonb_array_elements(NEW.challan_allocations) a
  ) THEN RAISE EXCEPTION 'Duplicate challan allocations are not allowed'; END IF;
  -- A stable lock order also supports multi-challan receipts.
  PERFORM 1 FROM public.challans c
    WHERE c.challan_no IN (SELECT a->>'challan_no' FROM jsonb_array_elements(NEW.challan_allocations) a)
    ORDER BY c.id FOR UPDATE;
  FOR allocation IN SELECT value FROM jsonb_array_elements(NEW.challan_allocations) LOOP
    SELECT * INTO ch FROM public.challans WHERE challan_no = allocation->>'challan_no';
    IF NOT FOUND OR ch.status <> 'ACTIVE' OR ch.broker_id IS DISTINCT FROM NEW.broker_id THEN
      RAISE EXCEPTION 'Invalid or inactive challan for this broker';
    END IF;
    SELECT COALESCE(sum((a->>'settled_amount')::numeric),0) INTO paid
      FROM public.broker_challan_payment_receipts r CROSS JOIN LATERAL jsonb_array_elements(r.challan_allocations) a
      WHERE r.status = 'ACTIVE' AND r.id <> NEW.id AND a->>'challan_no' = ch.challan_no;
    requested := (allocation->>'settled_amount')::numeric;
    IF requested IS NULL OR requested <= 0 OR paid + requested >
      greatest(COALESCE(ch.total_hire_amount,0)+COALESCE(ch.extra_hire_amount,0)-COALESCE(ch.advance_amount,0)-COALESCE(ch.less_tds,0),0) THEN
      RAISE EXCEPTION 'Payment exceeds remaining balance for challan %', ch.challan_no;
    END IF;
  END LOOP;
  RETURN NEW;
END; $$;
CREATE TRIGGER trg_guard_challan_payment_balance BEFORE INSERT OR UPDATE ON public.broker_challan_payment_receipts
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_challan_payment_balance();

CREATE FUNCTION public.fn_record_lorry_hire_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ch public.challans%ROWTYPE; paid numeric; remaining numeric; line jsonb; account_id uuid;
BEGIN
  SELECT * INTO ch FROM public.challans WHERE id = NEW.challan_id FOR UPDATE;
  IF NOT FOUND OR ch.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Select an active challan'; END IF;
  NEW.branch_code := ch.origin_branch_code;
  NEW.broker_receipt_id := NULL;
  NEW.deduction_total := 0; NEW.addition_total := 0;
  IF jsonb_typeof(NEW.deduction_items) <> 'array' OR jsonb_typeof(NEW.addition_items) <> 'array' THEN
    RAISE EXCEPTION 'Adjustments must be arrays';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(NEW.deduction_items || NEW.addition_items) LOOP
    IF NULLIF(btrim(line->>'label'),'') IS NULL OR COALESCE((line->>'amount')::numeric,0) <= 0 THEN
      RAISE EXCEPTION 'Each adjustment requires a description and a positive amount';
    END IF;
  END LOOP;
  SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO NEW.deduction_total FROM jsonb_array_elements(NEW.deduction_items) v;
  SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO NEW.addition_total FROM jsonb_array_elements(NEW.addition_items) v;
  IF NEW.payment_type = 'ADVANCE' AND (NEW.amount <= 0 OR NEW.deduction_total > 0 OR NEW.addition_total > 0) THEN
    RAISE EXCEPTION 'Adjustments are available on balance payments only';
  END IF;
  IF ch.broker_id IS NOT NULL THEN
    SELECT COALESCE(sum((a->>'settled_amount')::numeric),0) INTO paid
      FROM public.broker_challan_payment_receipts r CROSS JOIN LATERAL jsonb_array_elements(r.challan_allocations) a
      WHERE r.status = 'ACTIVE' AND a->>'challan_no' = ch.challan_no;
  ELSE
    SELECT COALESCE(sum(p.amount),0) INTO paid FROM public.lorry_hire_payments p WHERE p.challan_id = ch.id;
  END IF;
  remaining := greatest(COALESCE(ch.total_hire_amount,0)+COALESCE(ch.extra_hire_amount,0)-COALESCE(ch.advance_amount,0)-COALESCE(ch.less_tds,0)-paid,0);
  IF NEW.amount > remaining THEN RAISE EXCEPTION 'Payment exceeds remaining balance of %', remaining; END IF;
  NEW.net_paid_amount := NEW.amount + NEW.addition_total - NEW.deduction_total;
  IF NEW.net_paid_amount < 0 THEN RAISE EXCEPTION 'Deductions cannot exceed payment plus additions'; END IF;
  IF NEW.amount = 0 AND NEW.net_paid_amount <= 0 THEN RAISE EXCEPTION 'An additional payment must have a positive final amount'; END IF;
  IF ch.broker_id IS NOT NULL AND NEW.amount > 0 THEN
    SELECT id INTO account_id FROM public.broker_ledger_accounts WHERE broker_id = ch.broker_id;
    INSERT INTO public.broker_challan_payment_receipts
      (broker_ledger_account_id, broker_id, receipt_date, amount, actual_received_amount, payment_mode,
       reference_no, bank_name, narration, payer_name, branch_code, created_by, challan_allocations)
    VALUES (account_id, ch.broker_id, NEW.payment_date, NEW.amount, NEW.amount, NEW.payment_mode,
      NEW.reference_no, NEW.bank_name, NEW.narration, NEW.paid_to, NEW.branch_code, NEW.created_by,
      jsonb_build_array(jsonb_build_object('challan_no',ch.challan_no,'settled_amount',NEW.amount,
      'deduction_items',NEW.deduction_items,'addition_items',NEW.addition_items,
      'deduction_total',NEW.deduction_total,'addition_total',NEW.addition_total,'net_paid_amount',NEW.net_paid_amount)))
    RETURNING id INTO NEW.broker_receipt_id;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER trg_record_lorry_hire_payment BEFORE INSERT ON public.lorry_hire_payments
FOR EACH ROW EXECUTE FUNCTION public.fn_record_lorry_hire_payment();

-- Vouchers are immutable; broker reversals continue through the existing ledger.
CREATE FUNCTION public.fn_protect_lorry_hire_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CBS vouchers cannot be edited or deleted'; END; $$;
CREATE TRIGGER trg_protect_lorry_hire_payment BEFORE UPDATE OR DELETE ON public.lorry_hire_payments
FOR EACH ROW EXECUTE FUNCTION public.fn_protect_lorry_hire_payment();
-- Individual reasons and amounts are independently queryable for reporting.
-- The JSON arrays above are immutable voucher snapshots for ledger compatibility.
CREATE TABLE public.lorry_hire_payment_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.lorry_hire_payments(id) ON DELETE RESTRICT,
  adjustment_type text NOT NULL CHECK (adjustment_type IN ('ADDITION','DEDUCTION')),
  description text NOT NULL CHECK (btrim(description) <> ''),
  amount numeric(14,2) NOT NULL CHECK (amount > 0)
);
CREATE INDEX ON public.lorry_hire_payment_adjustments(payment_id);
ALTER TABLE public.lorry_hire_payment_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY lhpa_read ON public.lorry_hire_payment_adjustments FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.lorry_hire_payments p WHERE p.id = payment_id AND public.can_access_branch(p.branch_code)));
GRANT SELECT ON public.lorry_hire_payment_adjustments TO authenticated;
CREATE FUNCTION public.fn_record_lorry_hire_adjustments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.lorry_hire_payment_adjustments(payment_id, adjustment_type, description, amount)
    SELECT NEW.id, 'ADDITION', v->>'label', (v->>'amount')::numeric FROM jsonb_array_elements(NEW.addition_items) v
    UNION ALL
    SELECT NEW.id, 'DEDUCTION', v->>'label', (v->>'amount')::numeric FROM jsonb_array_elements(NEW.deduction_items) v;
  RETURN NEW;
END; $$;
CREATE TRIGGER trg_record_lorry_hire_adjustments AFTER INSERT ON public.lorry_hire_payments
FOR EACH ROW EXECUTE FUNCTION public.fn_record_lorry_hire_adjustments();
CREATE TRIGGER trg_protect_lorry_hire_adjustments BEFORE UPDATE OR DELETE ON public.lorry_hire_payment_adjustments
FOR EACH ROW EXECUTE FUNCTION public.fn_protect_lorry_hire_payment();
NOTIFY pgrst, 'reload schema';


-- ===== 20261111000200_cbs_advance_syncs_challan.sql =====
-- CBS Advance writes the same challan.advance_amount used on the challan form.
-- It must not also settle hire through a broker receipt, or remaining would drop twice.
CREATE OR REPLACE FUNCTION public.fn_record_lorry_hire_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ch public.challans%ROWTYPE; paid numeric; remaining numeric; line jsonb; account_id uuid;
BEGIN
  SELECT * INTO ch FROM public.challans WHERE id = NEW.challan_id FOR UPDATE;
  IF NOT FOUND OR ch.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Select an active challan'; END IF;
  NEW.branch_code := ch.origin_branch_code;
  NEW.broker_receipt_id := NULL;
  NEW.deduction_total := 0; NEW.addition_total := 0;
  IF jsonb_typeof(NEW.deduction_items) <> 'array' OR jsonb_typeof(NEW.addition_items) <> 'array' THEN
    RAISE EXCEPTION 'Adjustments must be arrays';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(NEW.deduction_items || NEW.addition_items) LOOP
    IF NULLIF(btrim(line->>'label'),'') IS NULL OR COALESCE((line->>'amount')::numeric,0) <= 0 THEN
      RAISE EXCEPTION 'Each adjustment requires a description and a positive amount';
    END IF;
  END LOOP;
  SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO NEW.deduction_total FROM jsonb_array_elements(NEW.deduction_items) v;
  SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO NEW.addition_total FROM jsonb_array_elements(NEW.addition_items) v;
  IF NEW.payment_type = 'ADVANCE' AND (NEW.amount <= 0 OR NEW.deduction_total > 0 OR NEW.addition_total > 0) THEN
    RAISE EXCEPTION 'Adjustments are available on balance payments only';
  END IF;
  IF ch.broker_id IS NOT NULL THEN
    SELECT COALESCE(sum((a->>'settled_amount')::numeric),0) INTO paid
      FROM public.broker_challan_payment_receipts r CROSS JOIN LATERAL jsonb_array_elements(r.challan_allocations) a
      WHERE r.status = 'ACTIVE' AND a->>'challan_no' = ch.challan_no;
  ELSE
    SELECT COALESCE(sum(p.amount),0) INTO paid
      FROM public.lorry_hire_payments p
      WHERE p.challan_id = ch.id AND p.payment_type = 'BALANCE';
  END IF;
  remaining := greatest(COALESCE(ch.total_hire_amount,0)+COALESCE(ch.extra_hire_amount,0)-COALESCE(ch.advance_amount,0)-COALESCE(ch.less_tds,0)-paid,0);
  IF NEW.amount > remaining THEN RAISE EXCEPTION 'Payment exceeds remaining balance of %', remaining; END IF;
  NEW.net_paid_amount := NEW.amount + NEW.addition_total - NEW.deduction_total;
  IF NEW.net_paid_amount < 0 THEN RAISE EXCEPTION 'Deductions cannot exceed payment plus additions'; END IF;
  IF NEW.amount = 0 AND NEW.net_paid_amount <= 0 THEN RAISE EXCEPTION 'An additional payment must have a positive final amount'; END IF;
  IF NEW.payment_type = 'ADVANCE' THEN
    UPDATE public.challans
      SET advance_amount = ROUND(COALESCE(advance_amount, 0) + NEW.amount, 2)
      WHERE id = ch.id;
    RETURN NEW;
  END IF;
  IF ch.broker_id IS NOT NULL AND NEW.amount > 0 THEN
    SELECT id INTO account_id FROM public.broker_ledger_accounts WHERE broker_id = ch.broker_id;
    INSERT INTO public.broker_challan_payment_receipts
      (broker_ledger_account_id, broker_id, receipt_date, amount, actual_received_amount, payment_mode,
       reference_no, bank_name, narration, payer_name, branch_code, created_by, challan_allocations)
    VALUES (account_id, ch.broker_id, NEW.payment_date, NEW.amount, NEW.amount, NEW.payment_mode,
      NEW.reference_no, NEW.bank_name, NEW.narration, NEW.paid_to, NEW.branch_code, NEW.created_by,
      jsonb_build_array(jsonb_build_object('challan_no',ch.challan_no,'settled_amount',NEW.amount,
      'deduction_items',NEW.deduction_items,'addition_items',NEW.addition_items,
      'deduction_total',NEW.deduction_total,'addition_total',NEW.addition_total,'net_paid_amount',NEW.net_paid_amount)))
    RETURNING id INTO NEW.broker_receipt_id;
  END IF;
  RETURN NEW;
END; $$;
NOTIFY pgrst, 'reload schema';


-- ===== 20261211000100_branch_cbs.sql =====
-- Branch cash/bank statement. A source document is a reference; only an actual
-- receipt or payment belongs in the statement.
CREATE FUNCTION public.can_post_cbs() RETURNS boolean LANGUAGE sql STABLE
SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid()
    AND u.role IN ('admin','employee') AND coalesce(u.is_active,true) = true)
$$;
GRANT EXECUTE ON FUNCTION public.can_post_cbs() TO authenticated;

CREATE TABLE public.cbs_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_code text NOT NULL REFERENCES public.branches(code),
  statement_date date NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no > 0),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opening_cash numeric(14,2) NOT NULL CHECK (opening_cash >= 0),
  opening_bank numeric(14,2) NOT NULL,
  closing_cash numeric(14,2),
  closing_bank numeric(14,2),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid REFERENCES auth.users(id),
  closed_at timestamptz,
  UNIQUE (branch_code, statement_date),
  UNIQUE (branch_code, sequence_no),
  CHECK ((status = 'OPEN' AND closed_at IS NULL AND closed_by IS NULL AND closing_cash IS NULL AND closing_bank IS NULL)
      OR (status = 'CLOSED' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND closing_cash IS NOT NULL AND closing_bank IS NOT NULL))
);
CREATE UNIQUE INDEX cbs_one_open_per_branch ON public.cbs_statements(branch_code) WHERE status = 'OPEN';
CREATE INDEX cbs_statements_branch_date ON public.cbs_statements(branch_code, statement_date DESC);
ALTER TABLE public.cbs_statements ENABLE ROW LEVEL SECURITY;
CREATE POLICY cbs_statements_read ON public.cbs_statements FOR SELECT TO authenticated
  USING (public.can_access_branch(branch_code));
GRANT SELECT ON public.cbs_statements TO authenticated;

CREATE TABLE public.cbs_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_id uuid NOT NULL REFERENCES public.cbs_statements(id) ON DELETE RESTRICT,
  entry_date date NOT NULL,
  direction text NOT NULL CHECK (direction IN ('RECEIPT','PAYMENT')),
  channel text NOT NULL CHECK (channel IN ('CASH','BANK','NON_CASH')),
  category text NOT NULL CHECK (category IN ('FREIGHT','LORRY_HIRE','OFFICE_EXPENSE','TRANSFER','OTHER')),
  particulars text NOT NULL CHECK (length(btrim(particulars)) > 0),
  doc_ref text NOT NULL DEFAULT '',
  account_code text NOT NULL DEFAULT '',
  cost_code text NOT NULL DEFAULT '',
  source_type text CHECK (source_type IN ('CN','BILL','BROKER_BILL','CHALLAN','PARTY_RECEIPT','LORRY_PAYMENT','BROKER_PAYMENT')),
  source_id uuid,
  base_amount numeric(14,2) NOT NULL CHECK (base_amount >= 0),
  addition_items jsonb NOT NULL DEFAULT '[]',
  deduction_items jsonb NOT NULL DEFAULT '[]',
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  bank_name text NOT NULL DEFAULT '',
  bank_reference text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((source_type IS NULL) = (source_id IS NULL)),
  CHECK (jsonb_typeof(addition_items) = 'array' AND jsonb_typeof(deduction_items) = 'array'),
  CHECK (channel <> 'BANK' OR (btrim(bank_name) <> '' AND btrim(bank_reference) <> ''))
);
-- A real receipt/payment voucher may be posted only once. Bills, CNs and
-- challans may have several partial movements and are deliberately exempt.
CREATE UNIQUE INDEX cbs_unique_payment_source ON public.cbs_entries(source_type, source_id)
  WHERE source_type IN ('PARTY_RECEIPT','LORRY_PAYMENT','BROKER_PAYMENT');
CREATE INDEX cbs_entries_statement_date ON public.cbs_entries(statement_id, entry_date, created_at);
ALTER TABLE public.cbs_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY cbs_entries_read ON public.cbs_entries FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.cbs_statements s WHERE s.id = statement_id AND public.can_access_branch(s.branch_code)));
CREATE POLICY cbs_entries_insert ON public.cbs_entries FOR INSERT TO authenticated
  WITH CHECK (public.can_post_cbs() AND created_by = auth.uid() AND EXISTS
    (SELECT 1 FROM public.cbs_statements s WHERE s.id = statement_id AND public.can_access_branch(s.branch_code)));
CREATE POLICY cbs_entries_update ON public.cbs_entries FOR UPDATE TO authenticated
  USING (public.can_post_cbs() AND EXISTS
    (SELECT 1 FROM public.cbs_statements s WHERE s.id = statement_id AND public.can_access_branch(s.branch_code)))
  WITH CHECK (public.can_post_cbs() AND EXISTS
    (SELECT 1 FROM public.cbs_statements s WHERE s.id = statement_id AND public.can_access_branch(s.branch_code)));
CREATE POLICY cbs_entries_delete ON public.cbs_entries FOR DELETE TO authenticated
  USING (public.can_post_cbs() AND EXISTS
    (SELECT 1 FROM public.cbs_statements s WHERE s.id = statement_id AND public.can_access_branch(s.branch_code)));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cbs_entries TO authenticated;

CREATE FUNCTION public.fn_guard_cbs_entry() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.cbs_statements%ROWTYPE; item jsonb; additions numeric; deductions numeric;
        voucher_amount numeric; voucher_mode text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT * INTO s FROM public.cbs_statements WHERE id = OLD.statement_id FOR UPDATE;
  ELSE
    SELECT * INTO s FROM public.cbs_statements WHERE id = NEW.statement_id FOR UPDATE;
  END IF;
  IF s.id IS NULL OR s.status <> 'OPEN' THEN RAISE EXCEPTION 'CBS is closed; entries cannot be changed'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.statement_id <> OLD.statement_id OR NEW.created_by <> OLD.created_by) THEN
    RAISE EXCEPTION 'CBS entry ownership cannot be changed';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.entry_date <> s.statement_date THEN RAISE EXCEPTION 'Entry date must match the CBS date'; END IF;
    IF NEW.source_type IN ('CN','BILL') AND NEW.direction <> 'RECEIPT' THEN
      RAISE EXCEPTION 'CN and party bill references must be incoming';
    END IF;
    IF NEW.source_type IN ('CHALLAN','BROKER_BILL') AND NEW.direction <> 'PAYMENT' THEN
      RAISE EXCEPTION 'Challan and broker bill references must be outgoing';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(NEW.addition_items || NEW.deduction_items) LOOP
      IF nullif(btrim(item->>'label'),'') IS NULL OR coalesce((item->>'amount')::numeric,0) <= 0 THEN
        RAISE EXCEPTION 'Each addition and deduction needs a description and positive amount';
      END IF;
    END LOOP;
    SELECT coalesce(sum((value->>'amount')::numeric),0) INTO additions FROM jsonb_array_elements(NEW.addition_items);
    SELECT coalesce(sum((value->>'amount')::numeric),0) INTO deductions FROM jsonb_array_elements(NEW.deduction_items);
    NEW.amount := round(NEW.base_amount + additions - deductions, 2);
    IF NEW.amount <= 0 THEN RAISE EXCEPTION 'Final CBS amount must be positive'; END IF;
    IF NEW.source_type = 'CN' AND NOT EXISTS
      (SELECT 1 FROM public.consignments p WHERE p.id = NEW.source_id AND p.booking_branch = s.branch_code AND p.status <> 'CANCELLED') THEN
      RAISE EXCEPTION 'Select an active CN from this branch';
    END IF;
    IF NEW.source_type = 'BILL' AND NOT EXISTS
      (SELECT 1 FROM public.party_billing_records p WHERE p.id = NEW.source_id AND p.branch_code = s.branch_code AND p.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'Select an active bill from this branch';
    END IF;
    IF NEW.source_type = 'BROKER_BILL' AND NOT EXISTS
      (SELECT 1 FROM public.broker_challan_billing_records p WHERE p.id = NEW.source_id AND p.branch_code = s.branch_code AND p.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'Select an active broker bill from this branch';
    END IF;
    IF NEW.source_type = 'CHALLAN' AND NOT EXISTS
      (SELECT 1 FROM public.challans p WHERE p.id = NEW.source_id AND p.origin_branch_code = s.branch_code AND p.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'Select an active challan from this branch';
    END IF;
    IF NEW.source_type = 'PARTY_RECEIPT' THEN
      SELECT p.actual_received_amount,p.payment_mode INTO voucher_amount,voucher_mode
      FROM public.party_payment_receipts p WHERE p.id = NEW.source_id AND p.status = 'ACTIVE' AND p.branch_code = s.branch_code;
      IF NOT FOUND THEN RAISE EXCEPTION 'Select an active receipt from this branch'; END IF;
      IF NEW.direction <> 'RECEIPT' THEN RAISE EXCEPTION 'Party receipt must be incoming'; END IF;
    END IF;
    IF NEW.source_type = 'LORRY_PAYMENT' THEN
      SELECT p.net_paid_amount,p.payment_mode INTO voucher_amount,voucher_mode
      FROM public.lorry_hire_payments p WHERE p.id = NEW.source_id AND p.branch_code = s.branch_code;
      IF NOT FOUND THEN RAISE EXCEPTION 'Select a lorry payment from this branch'; END IF;
      IF NEW.direction <> 'PAYMENT' THEN RAISE EXCEPTION 'Lorry payment must be outgoing'; END IF;
    END IF;
    IF NEW.source_type = 'BROKER_PAYMENT' THEN
      IF EXISTS (SELECT 1 FROM public.lorry_hire_payments lp WHERE lp.broker_receipt_id = NEW.source_id) THEN
        RAISE EXCEPTION 'Use the linked lorry hire voucher for this broker payment';
      END IF;
      SELECT p.actual_received_amount,p.payment_mode INTO voucher_amount,voucher_mode
      FROM public.broker_challan_payment_receipts p WHERE p.id = NEW.source_id AND p.status = 'ACTIVE' AND p.branch_code = s.branch_code;
      IF NOT FOUND THEN RAISE EXCEPTION 'Select an active broker payment from this branch'; END IF;
      IF NEW.direction <> 'PAYMENT' THEN RAISE EXCEPTION 'Broker payment must be outgoing'; END IF;
    END IF;
    IF NEW.source_type IN ('PARTY_RECEIPT','LORRY_PAYMENT','BROKER_PAYMENT') THEN
      IF voucher_amount <= 0 OR NEW.amount <> voucher_amount OR NEW.base_amount <> voucher_amount
        OR jsonb_array_length(NEW.addition_items) <> 0 OR jsonb_array_length(NEW.deduction_items) <> 0 THEN
        RAISE EXCEPTION 'CBS amount must match the linked voucher actual amount';
      END IF;
      IF NEW.channel <> (CASE WHEN voucher_mode='CASH' THEN 'CASH' WHEN voucher_mode='ADJUSTMENT' THEN 'NON_CASH' ELSE 'BANK' END) THEN
        RAISE EXCEPTION 'CBS mode must match the linked voucher';
      END IF;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  RETURN OLD;
END; $$;
CREATE TRIGGER trg_guard_cbs_entry BEFORE INSERT OR UPDATE OR DELETE ON public.cbs_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_cbs_entry();

CREATE FUNCTION public.cbs_open_statement(p_branch text, p_date date,
  p_initial_cash numeric DEFAULT NULL, p_initial_bank numeric DEFAULT NULL)
RETURNS public.cbs_statements LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE previous public.cbs_statements%ROWTYPE; result public.cbs_statements%ROWTYPE; normalized_branch text := upper(btrim(p_branch));
BEGIN
  IF NOT public.can_post_cbs() OR NOT public.can_access_branch(normalized_branch) THEN RAISE EXCEPTION 'Not allowed to open CBS for this branch'; END IF;
  IF p_date IS NULL THEN RAISE EXCEPTION 'CBS date is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('cbs:' || normalized_branch));
  IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.code = normalized_branch AND b.is_active) THEN RAISE EXCEPTION 'Select an active branch'; END IF;
  SELECT * INTO previous FROM public.cbs_statements WHERE branch_code = normalized_branch ORDER BY statement_date DESC LIMIT 1 FOR UPDATE;
  IF previous.id IS NOT NULL AND previous.status <> 'CLOSED' THEN RAISE EXCEPTION 'Close the existing CBS first'; END IF;
  IF previous.id IS NOT NULL AND p_date <= previous.statement_date THEN RAISE EXCEPTION 'Next CBS date must follow the last closed CBS'; END IF;
  IF previous.id IS NULL AND (p_initial_cash IS NULL OR p_initial_bank IS NULL) THEN
    RAISE EXCEPTION 'Enter opening cash and bank balances for the first CBS';
  END IF;
  INSERT INTO public.cbs_statements(branch_code,statement_date,sequence_no,opening_cash,opening_bank,created_by)
  VALUES(normalized_branch,p_date,coalesce(previous.sequence_no,0)+1,
    coalesce(previous.closing_cash,p_initial_cash),coalesce(previous.closing_bank,p_initial_bank),auth.uid())
  RETURNING * INTO result;
  RETURN result;
END; $$;
GRANT EXECUTE ON FUNCTION public.cbs_open_statement(text,date,numeric,numeric) TO authenticated;

CREATE FUNCTION public.cbs_close_statement(p_id uuid) RETURNS public.cbs_statements
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.cbs_statements%ROWTYPE; cash_in numeric; cash_out numeric; bank_in numeric; bank_out numeric;
BEGIN
  SELECT * INTO s FROM public.cbs_statements WHERE id = p_id FOR UPDATE;
  IF s.id IS NULL OR NOT public.can_post_cbs() OR NOT public.can_access_branch(s.branch_code) THEN
    RAISE EXCEPTION 'CBS not found or access denied';
  END IF;
  IF s.status <> 'OPEN' THEN RAISE EXCEPTION 'CBS is already closed'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.cbs_entries e LEFT JOIN public.party_payment_receipts p ON p.id=e.source_id
    WHERE e.statement_id=p_id AND e.source_type='PARTY_RECEIPT'
      AND (p.id IS NULL OR p.status <> 'ACTIVE' OR p.actual_received_amount <> e.amount)
  ) THEN RAISE EXCEPTION 'A linked party receipt changed or was reversed; review CBS entries'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.cbs_entries e LEFT JOIN public.lorry_hire_payments p ON p.id=e.source_id
    LEFT JOIN public.broker_challan_payment_receipts r ON r.id=p.broker_receipt_id
    WHERE e.statement_id=p_id AND e.source_type='LORRY_PAYMENT'
      AND (p.id IS NULL OR p.net_paid_amount <> e.amount OR (p.broker_receipt_id IS NOT NULL AND r.status IS DISTINCT FROM 'ACTIVE'))
  ) THEN RAISE EXCEPTION 'A linked lorry payment changed or was reversed; review CBS entries'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.cbs_entries e LEFT JOIN public.broker_challan_payment_receipts p ON p.id=e.source_id
    WHERE e.statement_id=p_id AND e.source_type='BROKER_PAYMENT'
      AND (p.id IS NULL OR p.status <> 'ACTIVE' OR p.actual_received_amount <> e.amount)
  ) THEN RAISE EXCEPTION 'A linked broker payment changed or was reversed; review CBS entries'; END IF;
  SELECT coalesce(sum(amount) FILTER (WHERE channel='CASH' AND direction='RECEIPT'),0),
         coalesce(sum(amount) FILTER (WHERE channel='CASH' AND direction='PAYMENT'),0),
         coalesce(sum(amount) FILTER (WHERE channel='BANK' AND direction='RECEIPT'),0),
         coalesce(sum(amount) FILTER (WHERE channel='BANK' AND direction='PAYMENT'),0)
    INTO cash_in,cash_out,bank_in,bank_out FROM public.cbs_entries WHERE statement_id = p_id;
  IF s.opening_cash + cash_in - cash_out < 0 THEN RAISE EXCEPTION 'Cash closing balance cannot be negative'; END IF;
  UPDATE public.cbs_statements SET status='CLOSED',
    closing_cash=s.opening_cash + cash_in - cash_out,
    closing_bank=s.opening_bank + bank_in - bank_out,
    closed_by=auth.uid(),closed_at=now() WHERE id=p_id RETURNING * INTO s;
  RETURN s;
END; $$;
GRANT EXECUTE ON FUNCTION public.cbs_close_statement(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';


-- Record only the migrations applied by this transaction. Earlier manual
-- migrations remain unrecorded; do not use db push until they are baselined.
INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES
  ('20260908120000','reassign_cns_follow_bill'),
  ('20260910120000','consignment_invoices_jsonb'),
  ('20260913120000','cn_range_block_exhausted_overlap'),
  ('20260913140000','reconcile_cn_range_availability'),
  ('20260913150000','allow_cn_entry_any_free_range'),
  ('20260913160000','fix_advance_cn_status_ambiguous'),
  ('20260916140000','global_cn_uniqueness_and_bill_coverage'),
  ('20260917130000','bill_ref_no_db_uniqueness'),
  ('20260923130000','canonical_cn_bill_coverage'),
  ('20260926140000','ensure_payment_receipt_amount_edits'),
  ('20260926150000','harden_and_extend_audit_logs'),
  ('20260926160000','audit_phase_c_config_entities'),
  ('20260926170000','audit_reason_and_movement'),
  ('20261001120000','app_sessions'),
  ('20261025123000','ledger_extra_amount_fix_ob'),
  ('20261031150000','round_ledger_summary_amounts'),
  ('20261111000100','lorry_hire_cbs'),
  ('20261111000200','cbs_advance_syncs_challan'),
  ('20261211000100','branch_cbs');

DO $postflight$
BEGIN
  IF to_regclass('public.cbs_statements') IS NULL
     OR to_regclass('public.cbs_entries') IS NULL
     OR to_regclass('public.lorry_hire_payments') IS NULL
     OR to_regclass('public.app_sessions') IS NULL
     OR to_regclass('public.auth_login_attempts') IS NULL
     OR to_regprocedure('public.canonical_cn_key(text)') IS NULL
     OR to_regprocedure('public.cbs_open_statement(text,date,numeric,numeric)') IS NULL
     OR to_regprocedure('public.cbs_close_statement(uuid)') IS NULL
  THEN RAISE EXCEPTION 'Catch-up postflight failed'; END IF;
END;
$postflight$;
COMMIT;
