-- Keys are branch bank account UUIDs. NULL means the old combined opening
-- has not yet been allocated. The original branch total remains authoritative.
ALTER TABLE public.cbs_statements ADD COLUMN bank_openings jsonb;

CREATE FUNCTION public.cbs_allocate_bank_opening(p_id uuid, p_amounts jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s public.cbs_statements%ROWTYPE;
  item record;
  total numeric := 0;
BEGIN
  SELECT * INTO s FROM public.cbs_statements WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.can_post_cbs() OR NOT public.can_access_branch(s.branch_code) THEN
    RAISE EXCEPTION 'CBS not found or access denied';
  END IF;
  IF s.status <> 'OPEN' OR s.bank_openings IS NOT NULL THEN
    RAISE EXCEPTION 'Bank opening balances are locked';
  END IF;
  IF jsonb_typeof(p_amounts) IS DISTINCT FROM 'object' OR p_amounts = '{}'::jsonb THEN
    RAISE EXCEPTION 'Enter the opening bank balances';
  END IF;
  FOR item IN SELECT * FROM jsonb_each(p_amounts) LOOP
    IF jsonb_typeof(item.value) <> 'number' OR round(item.value::numeric,2) <> item.value::numeric
       OR NOT EXISTS (SELECT 1 FROM public.cbs_bank_accounts a
                      WHERE a.id::text = item.key AND a.branch_code = s.branch_code) THEN
      RAISE EXCEPTION 'Check the bank account and amount';
    END IF;
    total := total + item.value::numeric;
  END LOOP;
  IF total <> s.opening_bank THEN RAISE EXCEPTION 'Amounts must match the opening bank total'; END IF;
  UPDATE public.cbs_statements SET bank_openings = p_amounts WHERE id = p_id;
END; $$;
REVOKE ALL ON FUNCTION public.cbs_allocate_bank_opening(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cbs_allocate_bank_opening(uuid,jsonb) TO authenticated;

CREATE FUNCTION public.cbs_carry_bank_openings() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE prev public.cbs_statements%ROWTYPE;
BEGIN
  SELECT * INTO prev FROM public.cbs_statements WHERE branch_code = NEW.branch_code
    AND sequence_no = NEW.sequence_no - 1 AND status = 'CLOSED';
  IF FOUND AND (prev.bank_openings IS NOT NULL OR prev.opening_bank = 0)
     AND NOT EXISTS (SELECT 1 FROM public.cbs_entries WHERE statement_id = prev.id
                     AND channel = 'BANK' AND bank_account_id IS NULL) THEN
    SELECT coalesce(jsonb_object_agg(a.id, coalesce((prev.bank_openings ->> a.id::text)::numeric,0)
      + coalesce(m.net,0)), '{}'::jsonb) INTO NEW.bank_openings
    FROM public.cbs_bank_accounts a LEFT JOIN (
      SELECT bank_account_id, sum(CASE WHEN direction='RECEIPT' THEN amount ELSE -amount END) AS net
      FROM public.cbs_entries WHERE statement_id = prev.id AND channel = 'BANK' GROUP BY bank_account_id
    ) m ON m.bank_account_id = a.id WHERE a.branch_code = NEW.branch_code;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER cbs_carry_bank_openings BEFORE INSERT ON public.cbs_statements
FOR EACH ROW EXECUTE FUNCTION public.cbs_carry_bank_openings();
