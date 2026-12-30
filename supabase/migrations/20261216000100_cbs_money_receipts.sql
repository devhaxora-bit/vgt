-- One receipt can collect several documents. Only its CBS lines affect balances.
create table public.cbs_money_receipts (
 id uuid primary key,
 mr_no bigint generated always as identity unique,
 statement_id uuid not null references public.cbs_statements,
 branch_code text not null,
 receipt_date date not null,
 kind text not null check(kind in ('CN','BILL')),
 documents jsonb not null,
 amount numeric not null check(amount > 0),
 bank_account_id uuid references public.cbs_bank_accounts,
 bank_reference text not null default '',
 created_by uuid not null references auth.users,
 created_at timestamptz not null default now()
);
alter table public.cbs_money_receipts enable row level security;
revoke all on public.cbs_money_receipts from public, anon, authenticated;
grant select on public.cbs_money_receipts to authenticated;
create policy mr_branch on public.cbs_money_receipts for select to authenticated
 using (public.can_access_branch(branch_code));
create index cbs_mr_history on public.cbs_money_receipts(branch_code,mr_no desc);
create unique index cbs_mr_reference on public.cbs_money_receipts(bank_account_id,lower(trim(bank_reference)))
 where bank_account_id is not null;
alter table public.cbs_entries add column mr_id uuid references public.cbs_money_receipts;
create unique index cbs_mr_line on public.cbs_entries(mr_id,source_id) where mr_id is not null;
create index cbs_source_totals on public.cbs_entries(source_id,source_type) where source_id is not null;

-- Match lib/money.ts. Exactly 50 paise rounds down.
create or replace function public.cbs_mr_document(p_branch text,p_kind text,p_id uuid,p_skip uuid default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
 c consignments%rowtype; b party_billing_records%rowtype; party parties%rowtype;
 numbers text[]; total numeric; settled numeric := 0; collected numeric; charges jsonb;
 ref text; d date; payer text; code text; phone text; gst text; billed text;
begin
 if can_access_branch(p_branch) is not true then raise exception 'Branch unavailable'; end if;
 if p_kind='CN' then
   select * into strict c from consignments where id=p_id and booking_branch=p_branch and deleted_at is null and status<>'CANCELLED';
   numbers:=array[c.cn_no]; ref:=c.cn_no; d:=c.bkg_date; total:=c.total_freight;
   select coalesce(nullif(bill_ref_no,''),'existing bill') into billed from party_billing_records
     where branch_code=p_branch and status='ACTIVE' and c.cn_no=any(covered_cn_nos) limit 1;
   payer:=coalesce(nullif(c.billing_party,''),case when c.bkg_basis='TOPAY' then c.consignee_name else c.consignor_name end);
   code:=coalesce(nullif(c.billing_party_code,''),case when c.bkg_basis='TOPAY' then c.consignee_code else c.consignor_code end);
   gst:=coalesce(nullif(c.billing_party_gst,''),case when c.bkg_basis='TOPAY' then c.consignee_gst else c.consignor_gst end);
   phone:=case when payer=c.consignee_name then c.consignee_mobile when payer=c.consignor_name then c.consignor_mobile end;
   select * into party from parties where id=c.billing_party_id;
 elsif p_kind='BILL' then
   select * into strict b from party_billing_records where id=p_id and branch_code=p_branch and status='ACTIVE';
   numbers:=b.covered_cn_nos; ref:=coalesce(nullif(b.bill_ref_no,''),left(b.id::text,8)); d:=b.billing_date; total:=b.amount;
   select * into party from parties where id=b.party_id;
   select coalesce(sum((a->>'settled_amount')::numeric),0) into settled
     from party_payment_receipts r cross join lateral jsonb_array_elements(r.bill_allocations) a
     where r.status='ACTIVE' and r.party_id=b.party_id and a->>'billing_record_id'=b.id::text;
 else raise exception 'Choose CN or bill'; end if;
 select jsonb_build_object('basic',sum(basic_freight),'loading',sum(mhc_charges),'unloading',sum(unload_charges),
   'retention',sum(retention_charges),'extraKm',sum(extra_km_charges),'collection',sum(door_coll_charges),
   'delivery',sum(door_del_charges),'traffic',sum(traffic_challan_charges),'other',sum(other_charges),
   'advance',sum(advance_amount)) into charges
 from consignments where booking_branch=p_branch and cn_no=any(numbers) and deleted_at is null and status<>'CANCELLED';
 select coalesce(sum(e.amount),0) into collected from cbs_entries e join cbs_statements s on s.id=e.statement_id
 where s.branch_code=p_branch and e.id is distinct from p_skip and e.direction='RECEIPT' and
 ((e.source_type=p_kind and e.source_id=p_id) or
  (p_kind='BILL' and e.source_type='CN' and e.source_id in
    (select id from consignments where booking_branch=p_branch and cn_no=any(numbers))));
 if p_kind='CN' then settled:=coalesce(c.advance_amount,0); end if;
 return jsonb_build_object('id',p_id,'ref',ref,'date',d,'party',coalesce(party.name,payer),'code',coalesce(party.code,code),
   'phone',coalesce(party.phone,phone),'gst',coalesce(party.gstin,gst),'charges',charges,'total',ceil(round(total,2)-0.50),
   'covered',numbers,'billed',billed,'due',greatest(0,ceil(round(total-settled-collected,2)-0.50)));
end $$;

-- Existing CBS guard locks the open statement before this check. Recheck on write.
create function public.cbs_mr_guard() returns trigger language plpgsql set search_path=public as $$
declare doc jsonb; branch text;
begin
 if tg_op<>'INSERT' and old.mr_id is not null then raise exception 'Cannot change an individual money receipt line'; end if;
 if tg_op='DELETE' then return old; end if;
 if new.source_type in ('CN','BILL') then
   select branch_code into strict branch from cbs_statements where id=new.statement_id for update;
   doc:=cbs_mr_document(branch,new.source_type,new.source_id,new.id);
   if doc->>'billed' is not null then raise exception 'Collect against bill %',doc->>'billed'; end if;
   if new.amount>(doc->>'due')::numeric then raise exception 'Amount exceeds outstanding for %',doc->>'ref'; end if;
 end if;
 if new.mr_id is not null and not exists (
   select from cbs_money_receipts m cross join lateral jsonb_array_elements(m.documents) line
   where m.id=new.mr_id and m.statement_id=new.statement_id and m.kind=new.source_type
     and line->>'id'=new.source_id::text and (line->>'received')::numeric=new.amount
 ) then raise exception 'Invalid money receipt line'; end if;
 return new;
end $$;
create trigger trg_mr_guard before insert or update or delete on public.cbs_entries
 for each row execute function public.cbs_mr_guard();

create function public.cbs_receive(p_id uuid,p_statement uuid,p_kind text,p_lines jsonb,p_bank uuid,p_reference text)
returns bigint language plpgsql security definer set search_path=public as $$
declare s cbs_statements%rowtype; line jsonb; doc jsonb; docs jsonb:='[]'; paid numeric; total numeric:=0;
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
   if doc->>'billed' is not null then raise exception 'Collect against bill %',doc->>'billed'; end if;
   if exists(select from jsonb_array_elements(docs) d where d->>'id'=doc->>'id') then
     raise exception 'Remove duplicate documents'; end if;
   identity_key:=upper(coalesce(nullif(trim(doc->>'code'),''),nullif(trim(doc->>'gst'),''),nullif(trim(doc->>'party'),'')));
   if identity_key is null or (payer is not null and payer<>identity_key) then raise exception 'Select documents for the same party'; end if;
   payer:=identity_key;
   paid:=(line->>'received')::numeric;
   if paid is null or paid<>round(paid) or paid not between 1 and 99999999 or paid>(doc->>'due')::numeric then
     raise exception 'Check amount outstanding for %',doc->>'ref'; end if;
   docs:=docs||jsonb_build_array(doc||jsonb_build_object('received',paid));
   total:=total+paid;
   if total>99999999 then raise exception 'Receipt total exceeds the CBS limit'; end if;
 end loop;
 insert into cbs_money_receipts(id,statement_id,branch_code,receipt_date,kind,documents,amount,bank_account_id,bank_reference,created_by)
 values(p_id,s.id,s.branch_code,s.statement_date,p_kind,docs,total,p_bank,case when p_bank is null then '' else trim(p_reference) end,auth.uid())
 returning mr_no into serial_no;
 insert into cbs_entries(statement_id,entry_date,direction,channel,category,particulars,doc_ref,source_type,source_id,
   base_amount,amount,bank_account_id,bank_reference,created_by,mr_id)
 select s.id,s.statement_date,'RECEIPT',case when p_bank is null then 'CASH' else 'BANK' end,'FREIGHT',
   concat('MR-',serial_no,' · ',item->>'party'),item->>'ref',p_kind,(item->>'id')::uuid,(item->>'received')::numeric,
   (item->>'received')::numeric,p_bank,coalesce(trim(p_reference),''),auth.uid(),p_id from jsonb_array_elements(docs) item;
 return serial_no;
end $$;
revoke all on function public.cbs_receive(uuid,uuid,text,jsonb,uuid,text), public.cbs_mr_document(text,text,uuid,uuid) from public, anon;
grant execute on function public.cbs_receive(uuid,uuid,text,jsonb,uuid,text), public.cbs_mr_document(text,text,uuid,uuid) to authenticated;
