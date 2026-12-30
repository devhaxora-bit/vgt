-- Keep advance funding separate from newly received cash and allow unapplied collections.
CREATE OR REPLACE FUNCTION public.fn_validate_payment_bill_links()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  invalid_count integer;
  allocation jsonb;
  deduction_items jsonb;
  deduction_item jsonb;
  allocation_bill_id uuid;
  allocation_settled_amount numeric(14,2);
  allocation_received_amount numeric(14,2);
  deduction_total numeric(14,2);
  advance_applied numeric(14,2);
  derived_bill_ids uuid[] := ARRAY[]::uuid[];
  allocations_total numeric(14,2) := 0;
  allocations_received_total numeric(14,2) := 0;
BEGIN
  IF NEW.bill_allocations IS NULL THEN
    NEW.bill_allocations := '[]'::jsonb;
  END IF;

  IF jsonb_typeof(NEW.bill_allocations) <> 'array' THEN
    RAISE EXCEPTION 'bill_allocations must be a JSON array.';
  END IF;

  IF NEW.actual_received_amount IS NULL THEN
    NEW.actual_received_amount := NEW.amount;
  END IF;

  IF NEW.actual_received_amount < 0 THEN
    RAISE EXCEPTION 'actual_received_amount cannot be negative.';
  END IF;

  IF NEW.actual_received_amount > NEW.amount THEN
    RAISE EXCEPTION 'actual_received_amount cannot exceed the settled receipt amount.';
  END IF;

  IF jsonb_array_length(NEW.bill_allocations) > 0 THEN
    FOR allocation IN
      SELECT value
      FROM jsonb_array_elements(NEW.bill_allocations)
    LOOP
      IF jsonb_typeof(allocation) <> 'object' THEN
        RAISE EXCEPTION 'Each bill allocation must be a JSON object.';
      END IF;

      IF NULLIF(trim(allocation->>'billing_record_id'), '') IS NULL THEN
        RAISE EXCEPTION 'Each bill allocation requires billing_record_id.';
      END IF;

      allocation_bill_id := (allocation->>'billing_record_id')::uuid;
      allocation_settled_amount := ROUND(COALESCE((allocation->>'settled_amount')::numeric, 0), 2);
      allocation_received_amount := ROUND(COALESCE((allocation->>'received_amount')::numeric, 0), 2);

      IF allocation_settled_amount <= 0 THEN
        RAISE EXCEPTION 'Each bill allocation must have a positive settled_amount.';
      END IF;

      advance_applied:=round(coalesce((allocation->>'advance_amount')::numeric,0),2);
      IF advance_applied<0 OR (advance_applied>0 AND
         (NEW.cbs_statement_id IS NULL OR NEW.payment_mode<>'ADJUSTMENT')) THEN
        RAISE EXCEPTION 'Advance allocations require a linked CBS adjustment';
      END IF;
      IF allocation_received_amount < 0 THEN
        RAISE EXCEPTION 'received_amount cannot be negative inside bill allocations.';
      END IF;

      deduction_items := COALESCE(allocation->'deduction_items', '[]'::jsonb);
      IF jsonb_typeof(deduction_items) <> 'array' THEN
        RAISE EXCEPTION 'deduction_items must be an array for each bill allocation.';
      END IF;

      deduction_total := 0;
      FOR deduction_item IN
        SELECT value
        FROM jsonb_array_elements(deduction_items)
      LOOP
        IF jsonb_typeof(deduction_item) <> 'object' THEN
          RAISE EXCEPTION 'Each deduction item must be a JSON object.';
        END IF;

        IF NULLIF(trim(deduction_item->>'label'), '') IS NULL THEN
          RAISE EXCEPTION 'Each deduction item requires a label.';
        END IF;

        IF ROUND(COALESCE((deduction_item->>'amount')::numeric, 0), 2) <= 0 THEN
          RAISE EXCEPTION 'Each deduction item must have a positive amount.';
        END IF;

        deduction_total := deduction_total + ROUND(COALESCE((deduction_item->>'amount')::numeric, 0), 2);
      END LOOP;

      IF ROUND(allocation_received_amount + deduction_total + advance_applied, 2) <> allocation_settled_amount THEN
        RAISE EXCEPTION 'For each bill allocation, settled_amount must equal received_amount plus advance applied plus deduction totals.';
      END IF;

      derived_bill_ids := array_append(derived_bill_ids, allocation_bill_id);
      allocations_total := allocations_total + allocation_settled_amount;
      allocations_received_total := allocations_received_total + allocation_received_amount;
    END LOOP;

    IF cardinality(derived_bill_ids) <> (
      SELECT COUNT(DISTINCT bill_id)
      FROM unnest(derived_bill_ids) AS bill_id
    ) THEN
      RAISE EXCEPTION 'The same bill cannot be allocated more than once inside a single payment receipt.';
    END IF;

    IF (NEW.cbs_statement_id IS NULL AND ROUND(allocations_total,2)<>ROUND(NEW.amount,2))
      OR ROUND(allocations_total,2)>ROUND(NEW.amount,2) THEN
      RAISE EXCEPTION 'The receipt amount must equal the total settled amount across bill allocations.';
    END IF;

    IF (NEW.cbs_statement_id IS NULL AND ROUND(allocations_received_total,2)<>ROUND(NEW.actual_received_amount,2))
      OR ROUND(allocations_received_total,2)>ROUND(NEW.actual_received_amount,2) THEN
      RAISE EXCEPTION 'actual_received_amount must equal the total received amount across bill allocations.';
    END IF;

    NEW.related_billing_record_ids := derived_bill_ids;
  END IF;

  IF NEW.related_billing_record_ids IS NULL OR cardinality(NEW.related_billing_record_ids) = 0 THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*)
  INTO invalid_count
  FROM unnest(NEW.related_billing_record_ids) AS bill_id
  LEFT JOIN public.party_billing_records pbr
    ON pbr.id = bill_id
  WHERE pbr.id IS NULL
    OR pbr.party_id IS DISTINCT FROM NEW.party_id;

  IF invalid_count > 0 THEN
    RAISE EXCEPTION 'All related billing records must belong to the same party as the payment receipt.';
  END IF;

  RETURN NEW;
END;
$$;

create or replace function public.cbs_sync_party_receipt(p_mr uuid,p_adjustment uuid)
returns void language plpgsql security definer set search_path=public as $$
declare
 m cbs_money_receipts%rowtype; a cbs_adjustments%rowtype; r party_payment_receipts%rowtype;
 party parties%rowtype; acct uuid; docs jsonb; d jsonb; allocations jsonb:='[]';
 ids uuid[]:='{}'; bid uuid; available numeric; applied numeric; value numeric; total numeric;
 dt date; branch text; st uuid; actor uuid; ref text; mode text; bank text; note text;
 ded_remaining numeric:=0; deduction_applied numeric; receipt uuid; noncash boolean;
begin
 if (p_mr is null)=(p_adjustment is null) then raise exception 'Choose one CBS source'; end if;
 if p_mr is not null then
   select * into strict m from cbs_money_receipts where id=p_mr;
   docs:=m.documents; total:=m.amount; dt:=m.receipt_date; branch:=m.branch_code; st:=m.statement_id;
   actor:=m.created_by; ref:=concat('MR-',m.mr_no); noncash:=m.on_account;
   mode:=case when noncash then 'ADJUSTMENT' when m.bank_account_id is null then 'CASH' else 'NEFT' end;
   select bank_name into bank from cbs_bank_accounts where id=m.bank_account_id;
   note:=m.bank_reference;
   select * into r from party_payment_receipts where cbs_mr_id=p_mr;
 else
   select * into strict a from cbs_adjustments where id=p_adjustment;
   -- MR-funded allocation rows belong to the single MR ledger record.
   if a.mr_id is not null then return; end if;
   docs:=a.documents; total:=a.gross; ded_remaining:=a.gross-a.net; dt:=a.adjustment_date; branch:=a.branch_code; st:=a.statement_id;
   actor:=a.created_by; ref:=concat('CV-',a.voucher_no); mode:='ADJUSTMENT'; noncash:=true; note:=a.remarks;
   select * into r from party_payment_receipts where cbs_adjustment_id=p_adjustment;
 end if;
 select * into strict party from parties where code=coalesce(nullif(docs->0->>'code',''),a.party_code);
 insert into party_ledger_accounts(party_id) values(party.id) on conflict(party_id) do nothing;
 select id into strict acct from party_ledger_accounts where party_id=party.id for update;
 receipt:=coalesce(r.id,gen_random_uuid());
 for d in select x from jsonb_array_elements(docs) x loop
   value:=coalesce((d->>'received')::numeric,(d->>'amount')::numeric);
   if noncash and d ? 'due' and value>(d->>'due')::numeric then
     raise exception 'Advance allocation exceeds the document outstanding';
   end if;
   if coalesce(d->>'kind',m.kind,a.kind)='BILL' then
     select id into bid from party_billing_records where id=(d->>'id')::uuid and party_id=party.id and status='ACTIVE';
   elsif coalesce(d->>'kind',m.kind,a.kind)='CN' then
     select id into bid from party_billing_records where party_id=party.id and status='ACTIVE'
       and d->>'ref'=any(covered_cn_nos) order by billing_date,id limit 1;
   else bid:=null;
   end if;
   if bid is null then continue; end if;
   perform 1 from party_billing_records where id=bid for update;
   select greatest(0,b.amount-cbs_bill_settled(bid,receipt)-coalesce(
     (select sum((x->>'settled_amount')::numeric) from jsonb_array_elements(allocations) x
       where x->>'billing_record_id'=bid::text),0)) into available from party_billing_records b where b.id=bid;
   if noncash and value>available then
     raise exception 'Bill balance changed. Reload before applying the advance.';
   end if;
   applied:=least(value,available);
   -- Any extra collection remains party credit rather than overstating bill settlement.
   if applied<=0 then continue; end if;
   deduction_applied:=least(applied,ded_remaining);
   ded_remaining:=ded_remaining-deduction_applied;
   allocations:=allocations||jsonb_build_array(jsonb_build_object('billing_record_id',bid,
     'settled_amount',applied,'received_amount',case when noncash then 0 else applied end,
     'advance_amount',case when noncash then applied-deduction_applied else 0 end,
     'deduction_total',deduction_applied));
   if not bid=any(ids) then ids:=array_append(ids,bid); end if;
 end loop;
 -- Combine multiple CN allocations to the same bill.
 select coalesce(jsonb_agg(jsonb_build_object('billing_record_id',b,'settled_amount',settled,
   'received_amount',received,'advance_amount',advance,
   'deduction_items',case when ded>0 then jsonb_build_array(jsonb_build_object('label','Adjustment deductions','amount',ded)) else '[]'::jsonb end)),'[]') into allocations from (
   select x->>'billing_record_id' b,sum((x->>'settled_amount')::numeric) settled,
     sum((x->>'received_amount')::numeric) received,sum((x->>'advance_amount')::numeric) advance,
     sum((x->>'deduction_total')::numeric) ded from jsonb_array_elements(allocations) x group by 1
 ) combined;
 if r.id is not null then
   update party_payment_receipts set bill_allocations=allocations,related_billing_record_ids=ids where id=r.id;
 else
   insert into party_payment_receipts(id,party_ledger_account_id,party_id,receipt_date,amount,actual_received_amount,
     payment_mode,reference_no,bank_name,narration,related_billing_record_ids,bill_allocations,branch_code,created_by,
     cbs_mr_id,cbs_adjustment_id,cbs_statement_id,cbs_voucher_no,cbs_documents)
   values(receipt,acct,party.id,dt,total,case when noncash then 0 else total end,mode,ref,coalesce(bank,''),
     concat(ref,' · ',case when noncash then 'Advance applied' else 'Collection' end,' · ',note),
     ids,allocations,branch,actor,p_mr,p_adjustment,st,ref,docs);
 end if;
end $$;
create or replace function public.cbs_protect_linked_receipt() returns trigger language plpgsql set search_path=public as $$
begin
 if tg_op='INSERT' then
   if (new.cbs_statement_id is not null or new.cbs_mr_id is not null or new.cbs_adjustment_id is not null) and pg_trigger_depth()<2 then
     raise exception 'CBS ledger receipts can only be created by their source voucher';
   end if;
 elsif old.cbs_statement_id is not null or exists(select from cbs_entries
   where source_type='PARTY_RECEIPT' and source_id=old.id) then
   -- Only internal bill-link maintenance may update derived allocations.
   if tg_op='DELETE' or pg_trigger_depth()<2 then
     raise exception 'This receipt is linked to CBS. Correct its source voucher instead.';
   end if;
   if (to_jsonb(new)-'bill_allocations'-'related_billing_record_ids'-'updated_at') is distinct from
      (to_jsonb(old)-'bill_allocations'-'related_billing_record_ids'-'updated_at') then
     raise exception 'CBS receipt details cannot be changed';
   end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;

notify pgrst,'reload schema';
