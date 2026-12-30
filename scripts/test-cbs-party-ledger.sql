-- Run on an EMPTY disposable PostgreSQL database. All changes roll back.
begin;
create role anon;
create role authenticated;
create schema auth;
create table auth.users(id uuid primary key);
insert into auth.users values('00000000-0000-0000-0000-000000000001');
create function auth.uid() returns uuid language sql as $$select id from auth.users$$;
create function can_access_branch(text) returns boolean language sql as $$select true$$;
create function can_post_cbs() returns boolean language sql as $$select true$$;
create table cbs_statements(id uuid primary key,branch_code text,statement_date date,status text);
create table cbs_bank_accounts(id uuid primary key,branch_code text,bank_name text);
create table cbs_entries(id uuid primary key default gen_random_uuid(),statement_id uuid,entry_date date,
 created_at timestamptz default now(),direction text,channel text,category text,particulars text,doc_ref text,
 source_type text,source_id uuid,base_amount numeric,amount numeric,bank_account_id uuid,bank_reference text,created_by uuid);
create table parties(id uuid primary key,code text unique,name text,phone text,gstin text);
create table party_ledger_accounts(id uuid primary key default gen_random_uuid(),party_id uuid unique,opening_balance numeric default 0);
create table party_billing_records(id uuid primary key,party_id uuid,branch_code text,status text,bill_ref_no text,
 covered_cn_nos text[],billing_date date,amount numeric);
create table party_payment_receipts(id uuid primary key default gen_random_uuid(),party_ledger_account_id uuid,party_id uuid,
 receipt_date date,amount numeric,actual_received_amount numeric,payment_mode text,reference_no text,bank_name text,
 narration text,related_billing_record_ids uuid[],bill_allocations jsonb default '[]',branch_code text,created_by uuid,
 created_at timestamptz default now(),updated_at timestamptz default now(),status text default 'ACTIVE');
create table consignments(id uuid primary key,cn_no text,booking_branch text,deleted_at timestamptz,status text default 'ACTIVE',
 bkg_date date,total_freight numeric,billing_party text,billing_party_code text,billing_party_gst text,bkg_basis text,
 consignor_name text,consignor_code text,consignor_gst text,consignor_mobile text,
 consignee_name text,consignee_code text,consignee_gst text,consignee_mobile text,billing_party_id uuid,
 basic_freight numeric default 0,mhc_charges numeric default 0,unload_charges numeric default 0,retention_charges numeric default 0,
 extra_km_charges numeric default 0,door_coll_charges numeric default 0,door_del_charges numeric default 0,
 traffic_challan_charges numeric default 0,other_charges numeric default 0,advance_amount numeric default 0);
create function cbs_mr_document(text,text,uuid,uuid default null) returns jsonb language sql as $$select '{}'::jsonb$$;
create function cbs_receive(uuid,uuid,text,jsonb,uuid,text) returns bigint language sql as $$select 1::bigint$$;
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
\ir ../supabase/migrations/20261216000200_cbs_adjustments.sql
\ir ../supabase/migrations/20261217000200_cbs_receipt_advances.sql
\ir ../supabase/migrations/20261217000300_cbs_receipt_charge_amounts.sql
\ir ../supabase/migrations/20261217000500_cbs_party_ledger_bridge.sql
\ir ../supabase/migrations/20261217000700_validate_cbs_advance_allocations.sql
create trigger validate_payment before insert or update on party_payment_receipts for each row execute function fn_validate_payment_bill_links();

create trigger mr before insert or update or delete on cbs_entries for each row execute function cbs_mr_guard();
create function test_collect(k text,doc uuid,amt numeric,s uuid,advance boolean default false) returns bigint
language plpgsql as $$
declare snapshot jsonb;
begin
snapshot:=cbs_mr_document('VZM',k,doc);
return cbs_receive(gen_random_uuid(),s,k,jsonb_build_array(jsonb_build_object('id',doc,'kind',k,'due',snapshot->'due',
'received',amt,'amounts',jsonb_build_object('basic',amt,'loading',0,'unloading',0,'retention',0,'extraKm',0,'collection',0,'delivery',0,'traffic',0,'other',0))),null,'',advance);
end $$;
do $$
declare party uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); cn uuid:=gen_random_uuid();
 s uuid:=gen_random_uuid(); adv uuid:=gen_random_uuid(); unbilled uuid:=gen_random_uuid(); later uuid:=gen_random_uuid();
 receipt uuid; n integer;
begin
insert into parties values(party,'TEST','Test party','','');
insert into cbs_statements values(s,'VZM',current_date,'OPEN');
insert into consignments(id,cn_no,booking_branch,bkg_date,total_freight,billing_party_id)
 values(cn,'100','VZM',current_date,1000,party),(unbilled,'200','VZM',current_date,500,party);
insert into party_billing_records values(b,party,'VZM','ACTIVE','B100',array['100'],current_date,1000);
perform test_collect('BILL',b,400,s);
assert (select count(*) from party_payment_receipts)=1;
assert cbs_bill_settled(b)=400;
assert (cbs_mr_document('VZM','BILL',b)->>'due')::numeric=600,'CBS must not double-count its mirrored receipt';
insert into party_payment_receipts(party_id,amount,actual_received_amount,bill_allocations)
 values(party,100,100,jsonb_build_array(jsonb_build_object('billing_record_id',b,'settled_amount',100,'received_amount',100)));
assert (cbs_mr_document('VZM','BILL',b)->>'due')::numeric=500;
insert into cbs_entries(id,statement_id,entry_date,direction,channel,category,particulars,doc_ref,amount)
 values(adv,s,current_date,'RECEIPT','CASH','OTHER','On account · TEST · Test party','TEST',1000);
assert (select count(*) from cbs_party_advances)=1;
perform test_collect('BILL',b,200,s,true);
assert cbs_advance_balance(s,'TEST')=800;
assert cbs_bill_settled(b)=700;
assert (select sum(actual_received_amount) from party_payment_receipts where cbs_statement_id is not null)=400;
perform cbs_adjust(jsonb_build_object('id',gen_random_uuid(),'statement',s,'advance',adv,'party','TEST',
 'through','MR','kind','BILL','remarks','','deductions','{}'::jsonb,
 'lines',jsonb_build_array(jsonb_build_object('id',b,'amount',100))));
assert cbs_bill_settled(b)=800;
assert cbs_advance_balance(s,'TEST')=700;
n:=(select count(*) from party_payment_receipts);
begin
perform test_collect('BILL',b,300,s,true);
raise exception 'Unexpected excessive advance allocation';
exception when others then if sqlerrm not like '%exceeds the document outstanding%' then raise; end if; end;
assert (select count(*) from party_payment_receipts)=n;
assert cbs_advance_balance(s,'TEST')=700;
assert (cbs_mr_document('VZM','BILL',b)->>'due')::numeric=200;
select id into receipt from party_payment_receipts where cbs_mr_id is not null limit 1;
begin
update party_payment_receipts set status='REVERSED' where id=receipt;
raise exception 'Unexpected modification';
exception when others then if sqlerrm not like '%linked to CBS%' then raise; end if; end;
begin
insert into cbs_entries(source_type,source_id) values('PARTY_RECEIPT',receipt);
raise exception 'Unexpected duplicate';
exception when others then if sqlerrm not like '%already posted%' then raise; end if; end;
begin
insert into party_payment_receipts(party_id,amount,bill_allocations)
 values(party,201,jsonb_build_array(jsonb_build_object('billing_record_id',b,'settled_amount',201,'received_amount',201)));
raise exception 'Unexpected overpayment';
exception when others then if sqlerrm not like '%balance changed%' then raise; end if; end;
perform test_collect('CN',unbilled,200,s);
assert (select count(*) from party_payment_receipts where cbs_documents->0->>'ref'='200' and jsonb_array_length(bill_allocations)=0)=1;
insert into party_billing_records values(later,party,'VZM','ACTIVE','B200',array['200'],current_date,500);
assert cbs_bill_settled(later)=200,'Earlier CN collection must link to its later bill';
assert (cbs_mr_document('VZM','BILL',later)->>'due')::numeric=300;
assert (select sum(amount) from cbs_entries where channel='CASH')=1600,'Advance and fresh collections only affect cash';
raise notice 'CBS ledger bridge, advance allocations, later billing, duplicate protection and balance tests passed';
end $$;
rollback;
