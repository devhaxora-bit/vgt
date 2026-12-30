CREATE TABLE public.cbs_bank_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    branch_code text NOT NULL REFERENCES public.branches(code),
    bank_name text NOT NULL CHECK (length(btrim(bank_name)) BETWEEN 1 AND 80),
    bank_branch text NOT NULL CHECK (length(btrim(bank_branch)) BETWEEN 1 AND 80),
    account_number text NOT NULL CHECK (account_number ~ '^[0-9]{6,24}$'),
    last_four text GENERATED ALWAYS AS (right(account_number,4)) STORED,
    ifsc text NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
    created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (branch_code, ifsc, account_number)
);
ALTER TABLE public.cbs_bank_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cbs_bank_accounts FROM anon, authenticated, PUBLIC;
GRANT SELECT (id,branch_code,bank_name,bank_branch,last_four,ifsc),
      INSERT (branch_code,bank_name,bank_branch,account_number,ifsc)
    ON public.cbs_bank_accounts TO authenticated;
CREATE POLICY cbs_bank_read ON public.cbs_bank_accounts FOR SELECT TO authenticated
    USING (public.can_access_branch(branch_code));
CREATE POLICY cbs_bank_add ON public.cbs_bank_accounts FOR INSERT TO authenticated
    WITH CHECK (public.can_post_cbs() AND public.can_access_branch(branch_code)
        AND EXISTS (SELECT 1 FROM public.branches b WHERE b.code = cbs_bank_accounts.branch_code AND b.is_active));

ALTER TABLE public.cbs_entries ADD COLUMN bank_account_id uuid REFERENCES public.cbs_bank_accounts(id);
CREATE FUNCTION public.cbs_link_bank() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.channel = 'BANK' THEN
        SELECT a.bank_name INTO NEW.bank_name
        FROM public.cbs_bank_accounts a JOIN public.cbs_statements s ON s.branch_code = a.branch_code
        WHERE a.id = NEW.bank_account_id AND s.id = NEW.statement_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Select a bank account from this CBS branch'; END IF;
    ELSE
        NEW.bank_account_id := NULL;
        NEW.bank_name := '';
        NEW.bank_reference := '';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER trg_cbs_link_bank BEFORE INSERT OR UPDATE ON public.cbs_entries
    FOR EACH ROW EXECUTE FUNCTION public.cbs_link_bank();

-- Preserve the actual branch key for legacy codes with trailing spaces.
CREATE OR REPLACE FUNCTION public.cbs_open_statement(p_branch text, p_date date,
  p_initial_cash numeric DEFAULT NULL, p_initial_bank numeric DEFAULT NULL)
RETURNS public.cbs_statements LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE previous public.cbs_statements%ROWTYPE; result public.cbs_statements%ROWTYPE; normalized_branch text := upper(btrim(p_branch));
BEGIN
  IF NOT public.can_post_cbs() OR NOT public.can_access_branch(normalized_branch) THEN RAISE EXCEPTION 'Not allowed to open CBS for this branch'; END IF;
  IF p_date IS NULL THEN RAISE EXCEPTION 'CBS date is required'; END IF;
  SELECT b.code INTO STRICT normalized_branch FROM public.branches b
    WHERE upper(btrim(b.code)) = normalized_branch AND b.is_active;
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
