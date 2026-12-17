-- Apply existing advances without moving cash/bank a second time.
create table public.cbs_adjustments (
 id uuid primary key, voucher_no bigint generated always as identity unique,
 branch_code text not null, statement_id uuid not null references public.cbs_statements,
 adjustment_date date not null, advance_id uuid not null references public.cbs_entries,
 party_code text not null, party_name text not null,
 through text not null check (through in ('MR','ADVICE')),
 kind text not null check (kind in ('CN','BILL','MISC')),
 documents jsonb not null, deductions jsonb not null, remarks text not null,
 gross integer not null, net integer not null check(net>0 and net<=gross),
 created_by uuid not null references auth.users, created_at timestamptz default now()
);
create index on public.cbs_adjustments(advance_id);
create index on public.cbs_adjustments(branch_code,voucher_no);
alter table public.cbs_adjustments enable row level security;
revoke all on public.cbs_adjustments from public,anon,authenticated;
grant select on public.cbs_adjustments to authenticated;
create policy adjustment_branch on public.cbs_adjustments for select to authenticated using(public.can_access_branch(branch_code));

alter table public.cbs_entries add column adjustment_id uuid references public.cbs_adjustments;
create function public.cbs_adjustment_guard() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if tg_op<>'INSERT' then
   if old.adjustment_id is not null or exists(select from cbs_adjustments where advance_id=old.id)
   then raise exception 'Entry linked to an adjustment cannot be changed'; end if;
   if tg_op='DELETE' then return old; end if;
 end if;
 if new.adjustment_id is not null and (tg_op<>'INSERT' or not exists (
   select from cbs_adjustments a cross join lateral jsonb_array_elements(a.documents) d
   where a.id=new.adjustment_id and a.statement_id=new.statement_id and d->>'entry'=new.id::text
 )) then raise exception 'Invalid adjustment entry'; end if;
 return new;
end $$;
create trigger trg_adjustment_guard before insert or update or delete on public.cbs_entries
 for each row execute function public.cbs_adjustment_guard();

create function public.cbs_adjust(p jsonb) returns bigint language plpgsql security definer set search_path=public as $$
declare
 s cbs_statements%rowtype; a cbs_entries%rowtype; l jsonb; doc jsonb; docs jsonb:='[]';
 total numeric:=0; ded numeric:=0; used numeric; amt numeric; serial_no bigint;
 k text:=p->>'kind'; voucher uuid:=(p->>'id')::uuid;
begin
 select * into strict s from cbs_statements where id=(p->>'statement')::uuid for update;
 if can_post_cbs() is not true or can_access_branch(s.branch_code) is not true or s.status<>'OPEN'
 then raise exception 'Choose an open CBS for your branch'; end if;
 select e.* into strict a from cbs_entries e join cbs_statements b on b.id=e.statement_id
 where e.id=(p->>'advance')::uuid and b.branch_code=s.branch_code and e.entry_date<=s.statement_date
 and e.direction='RECEIPT' and e.category='OTHER' and e.channel in ('CASH','BANK') and e.source_type is null
 and e.doc_ref=p->>'party' and trim(e.doc_ref)<>'' and starts_with(e.particulars,'On account · '||e.doc_ref||' · ')
 for update of e;
 if p->>'through'='ADVICE' and trim(a.bank_reference)='' then raise exception 'Advice reference missing'; end if;
 if coalesce(jsonb_array_length(p->'lines'),0) not between 1 and 50 or length(p->>'remarks')>500
 then raise exception 'Check documents and remarks'; end if;
 for l in select * from jsonb_array_elements(p->'lines') loop
   amt:=(l->>'amount')::numeric;
   if amt is null or amt<>round(amt) or amt not between 1 and 99999999 then raise exception 'Invalid adjustment'; end if;
   if k='MISC' then
     if coalesce(length(trim(l->>'ref')),0) not between 1 and 100 then raise exception 'Enter a reference'; end if;
     doc:=jsonb_build_object('ref',trim(l->>'ref'),'date',s.statement_date);
   else
     doc:=cbs_mr_document(s.branch_code,k,(l->>'id')::uuid);
     if doc->>'code' is distinct from a.doc_ref or doc->>'billed' is not null or amt>coalesce((doc->>'due')::numeric,0)
     then raise exception 'Verify party, bill and outstanding for %',doc->>'ref'; end if;
   end if;
   if exists(select from jsonb_array_elements(docs) x where lower(x->>'ref')=lower(doc->>'ref'))
   then raise exception 'Duplicate document'; end if;
   docs:=docs||jsonb_build_array(doc||jsonb_build_object('amount',amt,'entry',gen_random_uuid()));
   total:=total+amt;
 end loop;
 for l in select jsonb_build_object('label',key,'v',value) from jsonb_each_text(p->'deductions') loop
   amt:=(l->>'v')::numeric;
   if l->>'label' not in ('Claim','NRC','RC','SD','EMD','TDS') or amt is null or amt<>round(amt) or amt not between 0 and 99999999
   then raise exception 'Invalid deduction'; end if;
   ded:=ded+amt;
 end loop;
 select coalesce(sum(net),0) into used from cbs_adjustments where advance_id=a.id;
 if total<=ded or total>99999999 or total-ded>a.amount-used then raise exception 'Net adjustment must be positive and within the available advance'; end if;
 insert into cbs_adjustments(id,branch_code,statement_id,adjustment_date,advance_id,party_code,party_name,
 through,kind,documents,deductions,remarks,gross,net,created_by)
 values(voucher,s.branch_code,s.id,s.statement_date,a.id,a.doc_ref,substr(a.particulars,length('On account · '||a.doc_ref||' · ')+1),
 p->>'through',k,docs,p->'deductions',p->>'remarks',total,total-ded,auth.uid()) returning voucher_no into serial_no;
 -- The MR outstanding check counts these non-cash document settlements.
 insert into cbs_entries(id,statement_id,entry_date,direction,channel,category,particulars,doc_ref,source_type,source_id,
 base_amount,amount,created_by,adjustment_id)
 select (d->>'entry')::uuid,s.id,s.statement_date,'RECEIPT','NON_CASH',case when k='MISC' then 'OTHER' else 'FREIGHT' end,
 concat('Adjustment CV-',serial_no,' · ',a.doc_ref),d->>'ref',nullif(k,'MISC'),(d->>'id')::uuid,
 (d->>'amount')::numeric,(d->>'amount')::numeric,auth.uid(),voucher from jsonb_array_elements(docs) d;
 return serial_no;
end $$;
revoke all on function public.cbs_adjust(jsonb) from public,anon;
grant execute on function public.cbs_adjust(jsonb) to authenticated;
