-- One shared high-water mark per financial year for both kinds of bill.
CREATE TABLE public.bill_number_counters (
    prefix text PRIMARY KEY,
    last_number numeric NOT NULL
);
ALTER TABLE public.bill_number_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bill_number_counters FROM PUBLIC, anon, authenticated;

LOCK TABLE public.party_billing_records, public.broker_challan_billing_records
    IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.bill_number_counters (prefix, last_number)
SELECT parts[1], max(parts[2]::numeric)
FROM (
    SELECT regexp_match(upper(trim(bill_ref_no)), '^(VZM/[0-9]{2}-[0-9]{2}/)([0-9]+)$') AS parts
    FROM public.party_billing_records
    UNION ALL
    SELECT regexp_match(upper(trim(bill_ref_no)), '^(VZM/[0-9]{2}-[0-9]{2}/)([0-9]+)$')
    FROM public.broker_challan_billing_records
) refs WHERE parts IS NOT NULL GROUP BY parts[1];

CREATE FUNCTION public.preview_bill_suffix(p_prefix text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT (coalesce((SELECT last_number FROM public.bill_number_counters WHERE prefix = p_prefix), 0) + 1)::text
$$;
REVOKE ALL ON FUNCTION public.preview_bill_suffix(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_bill_suffix(text) TO authenticated, service_role;

ALTER TABLE public.party_billing_records ADD COLUMN assign_bill_number boolean NOT NULL DEFAULT false;
ALTER TABLE public.broker_challan_billing_records ADD COLUMN assign_bill_number boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.assign_billing_reference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    parts text[];
    allocated numeric;
BEGIN
    IF TG_OP = 'INSERT' AND NEW.assign_bill_number THEN
        -- The server supplies the financial-year prefix in bill_ref_no.
        IF NEW.bill_ref_no IS NULL OR NEW.bill_ref_no !~ '^VZM/[0-9]{2}-[0-9]{2}/$' THEN
            RAISE EXCEPTION 'Invalid automatic bill prefix';
        END IF;
        INSERT INTO public.bill_number_counters AS c VALUES (NEW.bill_ref_no, 1)
        ON CONFLICT (prefix) DO UPDATE SET last_number = c.last_number + 1
        RETURNING last_number INTO allocated;
        NEW.bill_ref_no := NEW.bill_ref_no || allocated::text;
        NEW.assign_bill_number := false;
        NEW.narration := coalesce(NEW.narration, CASE TG_TABLE_NAME
            WHEN 'party_billing_records' THEN 'Freight bill ' ELSE 'Challan bill ' END || NEW.bill_ref_no);
    ELSE
        parts := regexp_match(upper(trim(NEW.bill_ref_no)), '^(VZM/[0-9]{2}-[0-9]{2}/)([0-9]+)$');
        IF parts IS NOT NULL THEN
            INSERT INTO public.bill_number_counters AS c VALUES (parts[1], parts[2]::numeric)
            ON CONFLICT (prefix) DO UPDATE SET last_number = greatest(c.last_number, excluded.last_number);
        ELSIF nullif(trim(NEW.bill_ref_no), '') IS NOT NULL THEN
            -- Serialize custom references too before the existing cross-table check.
            PERFORM pg_advisory_xact_lock(728917, hashtext(upper(trim(NEW.bill_ref_no))));
        END IF;
    END IF;
    RETURN NEW;
END $$;

-- Run before the existing uniqueness and snapshot validation triggers.
CREATE TRIGGER assign_billing_reference BEFORE INSERT OR UPDATE OF bill_ref_no ON public.party_billing_records
FOR EACH ROW EXECUTE FUNCTION public.assign_billing_reference();
CREATE TRIGGER assign_billing_reference BEFORE INSERT OR UPDATE OF bill_ref_no ON public.broker_challan_billing_records
FOR EACH ROW EXECUTE FUNCTION public.assign_billing_reference();

-- Return only the first free number, including when two branch ranges overlap.
CREATE FUNCTION public.available_challan_number(p_start bigint) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    candidate bigint := coalesce(p_start, 300066955);
BEGIN
    WHILE EXISTS (SELECT FROM public.challans WHERE challan_no = candidate::text) LOOP
        candidate := candidate + 1;
    END LOOP;
    RETURN candidate;
END $$;
REVOKE ALL ON FUNCTION public.available_challan_number(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.available_challan_number(bigint) TO authenticated, service_role;

CREATE FUNCTION public.assign_challan_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    candidate bigint;
BEGIN
    IF NEW.origin_branch_code IS NULL AND NEW.challan_no IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(728916, 1);
        RETURN NEW;
    END IF;
    -- Challan numbers have a global unique constraint, even when branch ranges overlap.
    PERFORM pg_advisory_xact_lock(728916, 1);
    SELECT coalesce(next_challan_no, 300066955) INTO STRICT candidate
    FROM public.branches WHERE code = upper(NEW.origin_branch_code) FOR UPDATE;
    candidate := public.available_challan_number(candidate);
    NEW.challan_no := coalesce(NEW.challan_no, candidate::text);
    IF NEW.challan_no = candidate::text THEN
        candidate := candidate + 1;
    END IF;
    candidate := public.available_challan_number(candidate);
    UPDATE public.branches SET next_challan_no = candidate WHERE code = upper(NEW.origin_branch_code);
    RETURN NEW;
END $$;
CREATE TRIGGER assign_challan_number BEFORE INSERT ON public.challans
FOR EACH ROW EXECUTE FUNCTION public.assign_challan_number();

NOTIFY pgrst, 'reload schema';
