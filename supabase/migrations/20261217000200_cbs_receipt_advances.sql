-- Existing advance receipts already increased the cash or bank balance.
alter table public.cbs_money_receipts add column on_account boolean not null default false;
alter table public.cbs_adjustments add column mr_id uuid references public.cbs_money_receipts;
create unique index cbs_mr_advance on public.cbs_adjustments(mr_id,advance_id) where mr_id is not null;

create function public.cbs_eligible_advances(p_statement uuid,p_party text)
returns setof public.cbs_entries language sql stable security invoker set search_path=public as $$
 select e.* from cbs_statements s join cbs_statements b on b.branch_code=s.branch_code
 join cbs_entries e on e.statement_id=b.id
 where s.id=p_statement and s.status='OPEN' and can_access_branch(s.branch_code)
 and e.entry_date<=s.statement_date and e.direction='RECEIPT' and e.category='OTHER'
 and e.channel in ('CASH','BANK') and e.source_type is null and e.doc_ref=p_party
 and trim(e.doc_ref)<>'' and starts_with(e.particulars,'On account · '||e.doc_ref||' · ')
$$;

create function public.cbs_advance_balance(p_statement uuid,p_party text)
returns numeric language sql stable security invoker set search_path=public as $$
 select coalesce(sum(greatest(0,floor(e.amount-coalesce(
   (select sum(net) from cbs_adjustments where advance_id=e.id),0)))),0)
 from cbs_eligible_advances(p_statement,p_party) e
$$;
revoke all on function public.cbs_eligible_advances(uuid,text),public.cbs_advance_balance(uuid,text) from public,anon;
grant execute on function public.cbs_eligible_advances(uuid,text),public.cbs_advance_balance(uuid,text) to authenticated;

drop function public.cbs_receive(uuid,uuid,text,jsonb,uuid,text);
create or replace function public.cbs_mr_guard() returns trigger language plpgsql set search_path=public as $$
declare doc jsonb; branch text;
begin
 if tg_op<>'INSERT' and old.mr_id is not null then raise exception 'Cannot change an individual money receipt line'; end if;
 if tg_op='DELETE' then return old; end if;
 if new.source_type in ('CN','BILL') and new.mr_id is null then
   select branch_code into strict branch from cbs_statements where id=new.statement_id for update;
   doc:=cbs_mr_document(branch,new.source_type,new.source_id,new.id);
   if doc->>'billed' is not null then raise exception 'Collect against bill %',doc->>'billed'; end if;
   if new.amount>(doc->>'due')::numeric then raise exception 'Amount exceeds outstanding for %',doc->>'ref'; end if;
 end if;
 if new.mr_id is not null and not exists (
   select from cbs_money_receipts m cross join lateral jsonb_array_elements(m.documents) line
   where m.id=new.mr_id and m.statement_id=new.statement_id and m.kind=new.source_type
     and new.direction='RECEIPT' and new.bank_account_id is not distinct from m.bank_account_id
     and new.channel=case when m.on_account then 'NON_CASH' when m.bank_account_id is null then 'CASH' else 'BANK' end
     and line->>'id'=new.source_id::text and (line->>'received')::numeric=new.amount
 ) then raise exception 'Invalid money receipt line'; end if;
 return new;
end $$;
create or replace function public.cbs_receive(p_id uuid,p_statement uuid,p_kind text,p_lines jsonb,p_bank uuid,p_reference text,p_on_account boolean default false)
returns bigint language plpgsql security definer set search_path=public as $$
declare s cbs_statements%rowtype; line jsonb; doc jsonb; docs jsonb:='[]'; paid numeric; expected numeric; total numeric:=0;
 a cbs_entries%rowtype; remaining numeric; available numeric; portion numeric;
 offset_paid numeric; allocated numeric; take_amount numeric; voucher_docs jsonb;
 payer text; identity_key text; serial_no bigint;
begin
 select * into strict s from cbs_statements where id=p_statement for update;
 if can_post_cbs() is not true or can_access_branch(s.branch_code) is not true or s.status<>'OPEN' then
   raise exception 'Select an open CBS for your branch'; end if;
 if coalesce(jsonb_array_length(p_lines),0) not between 1 and 50 then raise exception 'Select 1 to 50 documents'; end if;
 if length(p_reference)>100 then raise exception 'Transaction number is too long'; end if;
 if p_bank is not null and (nullif(trim(p_reference),'') is null or not exists
   (select from cbs_bank_accounts where id=p_bank and branch_code=s.branch_code)) then
   raise exception 'Select a branch bank and enter transaction number'; end if;
 for line in select * from jsonb_array_elements(p_lines) loop
   doc:=cbs_mr_document(s.branch_code,p_kind,(line->>'id')::uuid);
   -- Keep older clients on their original limits. Explicit MR amounts can differ from the freight.
   if line ? 'expected' then
     expected:=(line->>'expected')::numeric;
     if expected is null or expected<>round(expected) or expected not between 1 and 99999999 then
       raise exception 'Enter the expected amount for %',doc->>'ref';
     end if;
     if (line->>'due')::numeric is distinct from (doc->>'due')::numeric then
       raise exception 'Balance changed for %. Remove and add the document again.',doc->>'ref';
     end if;
   else
     expected:=(doc->>'due')::numeric;
     if doc->>'billed' is not null or (line->>'received')::numeric>expected then
       raise exception 'Reload the receipt form for %',doc->>'ref';
     end if;
   end if;
   if exists(select from jsonb_array_elements(docs) d where d->>'id'=doc->>'id') then
     raise exception 'Remove duplicate documents'; end if;
   identity_key:=upper(coalesce(nullif(trim(doc->>'code'),''),nullif(trim(doc->>'gst'),''),nullif(trim(doc->>'party'),'')));
   if identity_key is null or (payer is not null and payer<>identity_key) then raise exception 'Select documents for the same party'; end if;
   if p_on_account and (nullif(trim(doc->>'code'),'') is null or
      (total>0 and doc->>'code' is distinct from docs->0->>'code')) then
     raise exception 'Select documents with the same party code';
   end if;
   payer:=identity_key;
   paid:=(line->>'received')::numeric;
   if paid is null or paid<>round(paid) or paid not between 1 and 99999999 then
     raise exception 'Check amount outstanding for %',doc->>'ref'; end if;
   docs:=docs||jsonb_build_array(doc||jsonb_build_object('expected',expected,'received',paid));
   total:=total+paid;
   if total>99999999 then raise exception 'Receipt total exceeds the CBS limit'; end if;
 end loop;
 if p_on_account and (p_bank is not null or coalesce(trim(p_reference),'')<>'') then
   raise exception 'Choose either on-account or bank payment';
 end if;
 insert into cbs_money_receipts(id,statement_id,branch_code,receipt_date,kind,documents,amount,bank_account_id,bank_reference,created_by,on_account)
 values(p_id,s.id,s.branch_code,s.statement_date,p_kind,docs,total,p_bank,case when p_bank is null then '' else trim(p_reference) end,auth.uid(),p_on_account)
 returning mr_no into serial_no;
 if p_on_account then
   remaining:=total;
   -- Lock the same advance rows as cbs_adjust, then read the latest allocations.
   for a in select e.* from cbs_entries e
     join cbs_eligible_advances(s.id,doc->>'code') eligible on eligible.id=e.id
     order by e.entry_date,e.created_at,e.id for update of e
   loop
     select floor(a.amount-coalesce(sum(net),0)) into available from cbs_adjustments where advance_id=a.id;
     if available<=0 then continue; end if;
     portion:=least(remaining,available);
     -- Split the receipt's document amounts across advances in order.
     offset_paid:=total-remaining;
     allocated:=0;
     voucher_docs:='[]';
     for line in select value from jsonb_array_elements(docs) loop
       paid:=(line->>'received')::numeric;
       take_amount:=least(portion-allocated,paid-offset_paid);
       offset_paid:=greatest(0,offset_paid-paid);
       if take_amount>0 then
         voucher_docs:=voucher_docs||jsonb_build_array(line||jsonb_build_object('amount',take_amount));
         allocated:=allocated+take_amount;
       end if;
       exit when allocated=portion;
     end loop;
     insert into cbs_adjustments(id,branch_code,statement_id,adjustment_date,advance_id,party_code,party_name,
       through,kind,documents,deductions,remarks,gross,net,created_by,mr_id)
     values(gen_random_uuid(),s.branch_code,s.id,s.statement_date,a.id,a.doc_ref,
       substr(a.particulars,length('On account · '||a.doc_ref||' · ')+1),
       'MR',p_kind,voucher_docs,'{}',concat('MR-',serial_no),portion,portion,auth.uid(),p_id);
     remaining:=remaining-portion;
     exit when remaining=0;
   end loop;
   if remaining=total then raise exception 'This party has no on-account balance.'; end if;
   if remaining>0 then raise exception 'Insufficient on-account balance. Available ₹%',total-remaining; end if;
 end if;
 -- One non-cash settlement per document, even when multiple advances funded it.
 insert into cbs_entries(statement_id,entry_date,direction,channel,category,particulars,doc_ref,source_type,source_id,
   base_amount,amount,bank_account_id,bank_reference,created_by,mr_id)
 select s.id,s.statement_date,'RECEIPT',case when p_on_account then 'NON_CASH' when p_bank is null then 'CASH' else 'BANK' end,'FREIGHT',
   concat('MR-',serial_no,' · ',item->>'party'),item->>'ref',p_kind,(item->>'id')::uuid,(item->>'received')::numeric,
   (item->>'received')::numeric,p_bank,coalesce(trim(p_reference),''),auth.uid(),p_id from jsonb_array_elements(docs) item;
 return serial_no;
end $$;
revoke all on function public.cbs_receive(uuid,uuid,text,jsonb,uuid,text,boolean) from public, anon;
grant execute on function public.cbs_receive(uuid,uuid,text,jsonb,uuid,text,boolean) to authenticated;
