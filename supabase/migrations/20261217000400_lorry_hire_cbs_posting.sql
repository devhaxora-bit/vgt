-- Save the hire voucher and its cash/bank movement in one transaction.
create function public.cbs_pay_lorry(p jsonb,p_statement uuid,p_bank uuid default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare s cbs_statements%rowtype; ch challans%rowtype; v lorry_hire_payments%rowtype;
begin
 select * into strict s from cbs_statements where id=p_statement for update;
 if is_admin(auth.uid()) is not true or can_post_cbs() is not true or can_access_branch(s.branch_code) is not true or s.status<>'OPEN' then
   raise exception 'Select an open CBS for this branch';
 end if;
 select * into strict ch from challans where id=(p->>'challan_id')::uuid for update;
 if ch.origin_branch_code is distinct from s.branch_code or ch.status<>'ACTIVE' then
   raise exception 'Select an active challan from the CBS branch';
 end if;
 if (p->>'payment_date')::date is distinct from s.statement_date then
   raise exception 'Payment date must match the open CBS date';
 end if;
 if (p->>'payment_mode'='CASH' and p_bank is not null) or
    (p->>'payment_mode'<>'CASH' and (p_bank is null or not exists(
      select from cbs_bank_accounts where id=p_bank and branch_code=s.branch_code and bank_name=p->>'bank_name'))) then
   raise exception 'Select the correct branch bank account';
 end if;
 insert into lorry_hire_payments(challan_id,branch_code,payment_type,payment_date,amount,payment_mode,
   paid_to,reference_no,bank_name,narration,deduction_items,addition_items,created_by)
 values(ch.id,s.branch_code,p->>'payment_type',s.statement_date,(p->>'amount')::numeric,
   p->>'payment_mode',p->>'paid_to',p->>'reference_no',p->>'bank_name',p->>'narration',
   p->'deduction_items',p->'addition_items',auth.uid()) returning * into v;
 if v.net_paid_amount<=0 then raise exception 'Actual cash or bank payment must be positive'; end if;
 insert into cbs_entries(statement_id,entry_date,direction,channel,category,particulars,doc_ref,
   account_code,source_type,source_id,base_amount,amount,bank_account_id,bank_reference,created_by)
 values(s.id,s.statement_date,'PAYMENT',case when v.payment_mode='CASH' then 'CASH' else 'BANK' end,
   'LORRY_HIRE',concat('Lorry hire ',lower(v.payment_type),' · ',ch.challan_no,' · ',v.paid_to),
   ch.challan_no,'5101','LORRY_PAYMENT',v.id,v.net_paid_amount,v.net_paid_amount,p_bank,
   case when p_bank is null then '' else v.reference_no end,auth.uid());
 return v.id;
end $$;
revoke all on function public.cbs_pay_lorry(jsonb,uuid,uuid) from public,anon;
grant execute on function public.cbs_pay_lorry(jsonb,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
