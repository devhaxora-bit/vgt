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
