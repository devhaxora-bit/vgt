-- CBS and party ledger share one settlement record.
alter table public.party_payment_receipts
 add column cbs_mr_id uuid unique references public.cbs_money_receipts,
 add column cbs_adjustment_id uuid unique references public.cbs_adjustments,
 add column cbs_statement_id uuid references public.cbs_statements,
 add column cbs_voucher_no text,
 add column cbs_documents jsonb;
alter table public.party_payment_receipts add constraint cbs_receipt_one_source
 check(cbs_mr_id is null or cbs_adjustment_id is null);

create function public.cbs_bill_settled(p_bill uuid,p_skip uuid default null)
returns numeric language sql stable security invoker set search_path=public as $$
 select coalesce(sum(case when jsonb_array_length(coalesce(r.bill_allocations,'[]'))>0 then
   coalesce((select sum((a->>'settled_amount')::numeric) from jsonb_array_elements(r.bill_allocations) a
     where a->>'billing_record_id'=p_bill::text),0)
   when array_length(r.related_billing_record_ids,1)=1 and p_bill=any(r.related_billing_record_ids)
   then r.amount else 0 end),0)
 from party_payment_receipts r where r.status='ACTIVE' and r.id is distinct from p_skip
$$;
revoke all on function public.cbs_bill_settled(uuid,uuid) from public,anon;
grant execute on function public.cbs_bill_settled(uuid,uuid) to authenticated;

create function public.cbs_sync_party_receipt(p_mr uuid,p_adjustment uuid)
returns void language plpgsql security definer set search_path=public as $$
declare
 m cbs_money_receipts%rowtype; a cbs_adjustments%rowtype; r party_payment_receipts%rowtype;
 party parties%rowtype; acct uuid; docs jsonb; d jsonb; allocations jsonb:='[]';
 ids uuid[]:='{}'; bid uuid; available numeric; applied numeric; value numeric; total numeric;
 dt date; branch text; st uuid; actor uuid; ref text; mode text; bank text; note text;
 remaining numeric; receipt uuid; noncash boolean;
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
   docs:=a.documents; total:=a.gross; dt:=a.adjustment_date; branch:=a.branch_code; st:=a.statement_id;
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
   applied:=least(value,available);
   -- Any extra collection remains party credit rather than overstating bill settlement.
   if applied<=0 then continue; end if;
   allocations:=allocations||jsonb_build_array(jsonb_build_object('billing_record_id',bid,
     'settled_amount',applied,'received_amount',case when noncash then 0 else applied end,
     'deduction_items','[]'::jsonb));
   if not bid=any(ids) then ids:=array_append(ids,bid); end if;
 end loop;
 -- Combine multiple CN allocations to the same bill.
 select coalesce(jsonb_agg(jsonb_build_object('billing_record_id',b,'settled_amount',settled,
   'received_amount',received,'deduction_items','[]'::jsonb)),'[]') into allocations from (
   select x->>'billing_record_id' b,sum((x->>'settled_amount')::numeric) settled,
     sum((x->>'received_amount')::numeric) received from jsonb_array_elements(allocations) x group by 1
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
revoke all on function public.cbs_sync_party_receipt(uuid,uuid) from public,anon,authenticated;

create function public.cbs_party_receipt_trigger() returns trigger language plpgsql
security definer set search_path=public as $$
begin
 if tg_table_name='cbs_money_receipts' then perform cbs_sync_party_receipt(new.id,null);
 else perform cbs_sync_party_receipt(null,new.id); end if;
 return new;
end $$;
create trigger cbs_mr_ledger after insert on public.cbs_money_receipts
 for each row execute function public.cbs_party_receipt_trigger();
create trigger cbs_adjust_ledger after insert on public.cbs_adjustments
 for each row execute function public.cbs_party_receipt_trigger();

create function public.cbs_link_new_bill() returns trigger language plpgsql
security definer set search_path=public as $$
declare r record;
begin
 for r in select cbs_mr_id,cbs_adjustment_id from party_payment_receipts
   where party_id=new.party_id and status='ACTIVE' and cbs_documents is not null
   and exists(select from jsonb_array_elements(cbs_documents) d
     where d->>'kind'='CN' and d->>'ref'=any(new.covered_cn_nos))
   order by receipt_date,created_at,id
 loop perform cbs_sync_party_receipt(r.cbs_mr_id,r.cbs_adjustment_id); end loop;
 return new;
end $$;
create trigger cbs_link_bill after insert or update of covered_cn_nos on public.party_billing_records
 for each row execute function public.cbs_link_new_bill();

-- Preserve existing CBS history without creating any additional CBS movements.
-- Halt if a legacy collection could already represent the same payment.
do $$
declare r record;
begin
 if exists(select from cbs_money_receipts m join parties t on t.code=m.documents->0->>'code'
   join party_payment_receipts p on p.party_id=t.id and p.receipt_date=m.receipt_date and p.amount=m.amount
   where p.cbs_statement_id is null and p.status='ACTIVE') then
   raise exception 'Historical CBS receipts overlap legacy ledger collections. Reconcile them before applying this migration.';
 end if;
 for r in select id from cbs_money_receipts order by receipt_date,created_at,id loop
   perform cbs_sync_party_receipt(r.id,null);
 end loop;
 for r in select id from cbs_adjustments where mr_id is null order by adjustment_date,created_at,id loop
   perform cbs_sync_party_receipt(null,r.id);
 end loop;
end $$;

create function public.cbs_protect_linked_receipt() returns trigger language plpgsql set search_path=public as $$
begin
 if tg_op='INSERT' then
   if (new.cbs_mr_id is not null or new.cbs_adjustment_id is not null) and pg_trigger_depth()<2 then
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
create trigger cbs_protect_receipt before insert or update or delete on public.party_payment_receipts
 for each row execute function public.cbs_protect_linked_receipt();

-- Never permit a generated ledger receipt to be posted to CBS again.
create function public.cbs_prevent_duplicate_ledger_post() returns trigger language plpgsql set search_path=public as $$
begin
 if new.source_type='PARTY_RECEIPT' and exists(select from party_payment_receipts
   where id=new.source_id and cbs_statement_id is not null) then
   raise exception 'This receipt is already posted by its CBS voucher';
 end if;
 return new;
end $$;
create trigger cbs_no_duplicate_receipt before insert or update on public.cbs_entries
 for each row execute function public.cbs_prevent_duplicate_ledger_post();

notify pgrst,'reload schema';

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
   settled:=cbs_bill_settled(b.id);
 else raise exception 'Choose CN or bill'; end if;
 select jsonb_build_object('basic',sum(basic_freight),'loading',sum(mhc_charges),'unloading',sum(unload_charges),
   'retention',sum(retention_charges),'extraKm',sum(extra_km_charges),'collection',sum(door_coll_charges),
   'delivery',sum(door_del_charges),'traffic',sum(traffic_challan_charges),'other',sum(other_charges),
   'advance',sum(advance_amount)) into charges
 from consignments where booking_branch=p_branch and cn_no=any(numbers) and deleted_at is null and status<>'CANCELLED';
 select coalesce(sum(e.amount),0) into collected from cbs_entries e join cbs_statements s on s.id=e.statement_id
 where (p_kind='CN' or not exists(select from party_payment_receipts p where p.cbs_mr_id=e.mr_id or p.cbs_adjustment_id=e.adjustment_id))
 and s.branch_code=p_branch and e.id is distinct from p_skip and e.direction='RECEIPT' and
 ((e.source_type=p_kind and e.source_id=p_id) or
  (p_kind='BILL' and e.source_type='CN' and e.source_id in
    (select id from consignments where booking_branch=p_branch and cn_no=any(numbers))));
 if p_kind='CN' then settled:=coalesce(c.advance_amount,0); end if;
 return jsonb_build_object('id',p_id,'ref',ref,'date',d,'party',coalesce(party.name,payer),'code',coalesce(party.code,code),
   'phone',coalesce(party.phone,phone),'gst',coalesce(party.gstin,gst),'charges',charges,'total',ceil(round(total,2)-0.50),
   'covered',numbers,'billed',billed,'previous',settled+collected,'due',greatest(0,ceil(round(total-settled-collected,2)-0.50)));
end $$;


-- Serialize legacy ledger collections against the same party account used by CBS.
create function public.cbs_guard_ledger_allocation() returns trigger language plpgsql
security definer set search_path=public as $$
declare a jsonb; bill party_billing_records%rowtype;
begin
 if new.status<>'ACTIVE' then return new; end if;
 perform 1 from party_ledger_accounts where party_id=new.party_id for update;
 if new.cbs_statement_id is not null then return new; end if;
 for a in select x from jsonb_array_elements(coalesce(new.bill_allocations,'[]')) x loop
   select * into strict bill from party_billing_records where id=(a->>'billing_record_id')::uuid for update;
   if bill.party_id<>new.party_id or bill.status<>'ACTIVE' or
      (a->>'settled_amount')::numeric>greatest(0,bill.amount-cbs_bill_settled(bill.id,new.id)) then
     raise exception 'Bill balance changed. Reload the ledger before collecting payment.';
   end if;
 end loop;
 return new;
end $$;
create trigger cbs_guard_ledger_allocation before insert or update on public.party_payment_receipts
 for each row execute function public.cbs_guard_ledger_allocation();

-- Give advances an identity without counting them as a second collection or bill settlement.
create table public.cbs_party_advances (
 entry_id uuid primary key references public.cbs_entries(id) on delete cascade,
 advance_no bigint generated always as identity unique,
 party_id uuid not null references public.parties,
 branch_code text not null
);
alter table public.cbs_party_advances enable row level security;
revoke all on public.cbs_party_advances from public,anon,authenticated;
grant select on public.cbs_party_advances to authenticated;
create policy advance_branch on public.cbs_party_advances for select to authenticated
 using(can_access_branch(branch_code));
create function public.cbs_identify_advance() returns trigger language plpgsql
security definer set search_path=public as $$
declare party uuid; branch text;
begin
 if new.direction='RECEIPT' and new.category='OTHER' and new.source_type is null and new.channel in ('CASH','BANK')
   and starts_with(new.particulars,'On account · '||new.doc_ref||' · ') then
   select id into strict party from parties where code=new.doc_ref;
   select branch_code into strict branch from cbs_statements where id=new.statement_id;
   insert into cbs_party_advances(entry_id,party_id,branch_code) values(new.id,party,branch)
     on conflict(entry_id) do update set party_id=excluded.party_id,branch_code=excluded.branch_code;
 elsif exists(select from cbs_party_advances where entry_id=new.id) then
   raise exception 'Keep the party advance type. Remove the unused advance to replace it.';
 end if;
 return new;
end $$;
create trigger cbs_identify_advance after insert or update on public.cbs_entries
 for each row execute function public.cbs_identify_advance();
insert into public.cbs_party_advances(entry_id,party_id,branch_code)
 select e.id,p.id,s.branch_code from cbs_entries e join cbs_statements s on s.id=e.statement_id
 join parties p on p.code=e.doc_ref
 where e.direction='RECEIPT' and e.category='OTHER' and e.source_type is null and e.channel in ('CASH','BANK')
 and starts_with(e.particulars,'On account · '||e.doc_ref||' · ');
notify pgrst,'reload schema';

create or replace function public.cbs_mr_guard() returns trigger language plpgsql set search_path=public as $$
declare doc jsonb; branch text;
begin
 if tg_op<>'INSERT' and old.mr_id is not null then raise exception 'Cannot change an individual money receipt line'; end if;
 if tg_op='DELETE' then return old; end if;
 if new.source_type in ('CN','BILL') and new.mr_id is null and new.adjustment_id is null then
   select branch_code into strict branch from cbs_statements where id=new.statement_id for update;
   doc:=cbs_mr_document(branch,new.source_type,new.source_id,new.id);
   if doc->>'billed' is not null then raise exception 'Collect against bill %',doc->>'billed'; end if;
   if new.amount>(doc->>'due')::numeric then raise exception 'Amount exceeds outstanding for %',doc->>'ref'; end if;
 end if;
 if new.mr_id is not null and not exists (
   select from cbs_money_receipts m cross join lateral jsonb_array_elements(m.documents) line
   where m.id=new.mr_id and m.statement_id=new.statement_id and coalesce(line->>'kind',m.kind)=new.source_type
     and new.direction='RECEIPT' and new.bank_account_id is not distinct from m.bank_account_id
     and new.channel=case when m.on_account then 'NON_CASH' when m.bank_account_id is null then 'CASH' else 'BANK' end
     and line->>'id'=new.source_id::text and (line->>'received')::numeric=new.amount
 ) then raise exception 'Invalid money receipt line'; end if;
 return new;
end $$;
