-- Dev integration test. Requires an open and closed CBS, bank account and existing MR.
-- All fixture records roll back. Identity sequence numbers can advance.
begin;
set local lock_timeout='4s';
set local statement_timeout='45s';
select set_config('request.jwt.claim.sub',(select created_by::text from cbs_money_receipts limit 1),true) is not null verification_user_set;
do $$
declare
 s cbs_statements%rowtype; bank cbs_bank_accounts%rowtype;
 pid uuid:=gen_random_uuid(); bid uuid:=gen_random_uuid(); aid uuid; adv uuid:=gen_random_uuid();
 ch uuid:=gen_random_uuid(); v uuid; n integer; before_in numeric; after_in numeric;
 closed cbs_statements%rowtype; next_statement cbs_statements%rowtype; actor text; original_ppr integer; original_mr integer; original_entries integer;
 code text:='T'||substr(replace(gen_random_uuid()::text,'-',''),1,5);
 lines jsonb; doc jsonb; serial bigint;
begin
 select * into strict s from cbs_statements where status='OPEN' order by created_at desc limit 1;
 select * into strict bank from cbs_bank_accounts where branch_code=s.branch_code limit 1;
 original_ppr:=(select count(*) from party_payment_receipts);
 original_mr:=(select count(*) from cbs_money_receipts);
 original_entries:=(select count(*) from cbs_entries);
 insert into parties(id,code,name,branch_code) values(pid,code,'Flow verification',s.branch_code);
 select id into strict aid from party_ledger_accounts where party_id=pid;
 insert into party_billing_records(id,party_id,party_ledger_account_id,branch_code,billing_date,amount,added_other_charges_amount,narration,bill_ref_no,created_by)
 values(bid,pid,aid,s.branch_code,s.statement_date,1000,1000,'Rollback flow verification','TEST-'||substr(bid::text,1,8),auth.uid());
 doc:=cbs_mr_document(s.branch_code,'BILL',bid);
 lines:=jsonb_build_array(jsonb_build_object('id',bid,'kind','BILL','due',doc->'due','received',300,
  'amounts',jsonb_build_object('basic',250,'loading',50,'unloading',0,'retention',0,'extraKm',0,'collection',0,'delivery',0,'traffic',0,'other',0)));
 begin
 perform cbs_receive(gen_random_uuid(),s.id,'BILL',lines,null,'',true);
 raise exception 'Unexpected missing advance';
 exception when others then if sqlerrm not like '%no on-account balance%' then raise; end if; end;
 begin
 perform cbs_receive(gen_random_uuid(),s.id,'BILL',lines,gen_random_uuid(),'TEST-INVALID-BANK',false);
 raise exception 'Unexpected invalid bank';
 exception when others then if sqlerrm not like '%branch bank%' then raise; end if; end;
 raise notice 'PASS missing advance and invalid bank rejection';
 serial:=cbs_receive(gen_random_uuid(),s.id,'BILL',lines,bank.id,'TEST-'||substr(pid::text,1,8),false);
 assert cbs_bill_settled(bid)=300;
 assert (cbs_mr_document(s.branch_code,'BILL',bid)->>'due')::numeric=700;
 assert (select sum(amount) from party_payment_receipts where party_id=pid)=300;
 assert (select sum(amount) from cbs_entries where statement_id=s.id and mr_id in(select id from cbs_money_receipts where mr_no=serial) and channel='BANK')=300;
 raise notice 'PASS bank collection, charge breakdown, ledger settlement and CBS single count';
 insert into cbs_entries(id,statement_id,entry_date,direction,channel,category,particulars,doc_ref,base_amount,amount,bank_account_id,bank_reference,created_by)
 values(adv,s.id,s.statement_date,'RECEIPT','BANK','OTHER','On account · '||code||' · Flow verification',code,500,500,bank.id,'TEST-ADV-'||substr(pid::text,1,8),auth.uid());
 assert cbs_advance_balance(s.id,code)=500;
 before_in:=(select sum(amount) from cbs_entries where statement_id=s.id and channel='BANK' and direction='RECEIPT');
 doc:=cbs_mr_document(s.branch_code,'BILL',bid);
 lines:=jsonb_build_array(jsonb_build_object('id',bid,'kind','BILL','due',doc->'due','received',200,
  'amounts',jsonb_build_object('basic',200,'loading',0,'unloading',0,'retention',0,'extraKm',0,'collection',0,'delivery',0,'traffic',0,'other',0)));
 perform cbs_receive(gen_random_uuid(),s.id,'BILL',lines,null,'',true);
 assert cbs_bill_settled(bid)=500;
 assert cbs_advance_balance(s.id,code)=300;
 assert (select sum(actual_received_amount) from party_payment_receipts where party_id=pid)=300;
 after_in:=(select sum(amount) from cbs_entries where statement_id=s.id and channel='BANK' and direction='RECEIPT');
 assert after_in=before_in;
 raise notice 'PASS advance allocation updates ledger and preserves bank total';
 perform cbs_adjust(jsonb_build_object('id',gen_random_uuid(),'statement',s.id,'advance',adv,'party',code,
  'through','MR','kind','BILL','remarks','Rollback test','deductions','{}'::jsonb,
  'lines',jsonb_build_array(jsonb_build_object('id',bid,'ref',doc->>'ref','amount',100))));
 assert cbs_bill_settled(bid)=600;
 assert cbs_advance_balance(s.id,code)=200;
 assert (cbs_mr_document(s.branch_code,'BILL',bid)->>'due')::numeric=400;
 raise notice 'PASS standalone adjustment and shared outstanding';
 select id into v from party_payment_receipts where party_id=pid and cbs_mr_id is not null limit 1;
 begin
 update party_payment_receipts set status='REVERSED' where id=v;
 raise exception 'Unexpected independent reversal';
 exception when others then if sqlerrm not like '%linked to CBS%' then raise; end if; end;
 begin
 insert into cbs_entries(statement_id,entry_date,direction,channel,category,particulars,doc_ref,source_type,source_id,base_amount,amount,created_by)
 values(s.id,s.statement_date,'RECEIPT','BANK','FREIGHT','Duplicate test','test','PARTY_RECEIPT',v,300,300,auth.uid());
 raise exception 'Unexpected duplicate posting';
 exception when others then if sqlerrm not like '%already posted%' then raise; end if; end;
 raise notice 'PASS linked receipt protection and duplicate posting rejection';
 n:=(select count(*) from cbs_money_receipts);
 doc:=cbs_mr_document(s.branch_code,'BILL',bid);
 lines:=jsonb_build_array(jsonb_build_object('id',bid,'kind','BILL','due',doc->'due','received',300,
  'amounts',jsonb_build_object('basic',300,'loading',0,'unloading',0,'retention',0,'extraKm',0,'collection',0,'delivery',0,'traffic',0,'other',0)));
 begin
 perform cbs_receive(gen_random_uuid(),s.id,'BILL',lines,null,'',true);
 raise exception 'Unexpected insufficient advance';
 exception when others then if sqlerrm not like '%Insufficient on-account%' then raise; end if; end;
 assert (select count(*) from cbs_money_receipts)=n;
 assert cbs_bill_settled(bid)=600;
 assert cbs_advance_balance(s.id,code)=200;
 raise notice 'PASS insufficient advance rolls back receipt and ledger together';
 insert into challans(id,challan_no,challan_type,vehicle_no,origin_branch_code,total_hire_amount,extra_hire_amount,advance_amount,less_tds,status,created_by)
 values(ch,'TEST-'||substr(ch::text,1,8),'MAIN','TEST1234',s.branch_code,1000,0,0,0,'ACTIVE',auth.uid());
 v:=cbs_pay_lorry(jsonb_build_object('challan_id',ch,'payment_type','BALANCE','payment_date',s.statement_date,
 'amount',400,'payment_mode','CASH','paid_to','Flow verification','reference_no','','bank_name','','narration','Rollback test',
 'addition_items',jsonb_build_array(jsonb_build_object('label','Extra','amount',30)),
 'deduction_items',jsonb_build_array(jsonb_build_object('label','Deduction','amount',10))),s.id,null);
 assert (select net_paid_amount from lorry_hire_payments where id=v)=420;
 assert (select amount from cbs_entries where source_type='LORRY_PAYMENT' and source_id=v)=420;
 raise notice 'PASS lorry hire voucher and CBS payout reflect additions and deductions';
 perform cbs_adjust(jsonb_build_object('id',gen_random_uuid(),'statement',s.id,'advance',adv,'party',code,
  'through','MR','kind','BILL','remarks','Rollback deduction test','deductions',jsonb_build_object('TDS',10),
  'lines',jsonb_build_array(jsonb_build_object('id',bid,'ref',doc->>'ref','amount',100))));
 assert cbs_bill_settled(bid)=700;
 assert cbs_advance_balance(s.id,code)=110;
 assert exists(select from party_payment_receipts p cross join lateral jsonb_array_elements(p.bill_allocations) a
   where p.party_id=pid and p.cbs_adjustment_id is not null and (a->>'advance_amount')::numeric=90
     and (a->'deduction_items'->0->>'amount')::numeric=10);
 raise notice 'PASS gross settlement equals advance funding plus deductions';
 select * into closed from cbs_statements where branch_code=s.branch_code and status='CLOSED' order by statement_date desc limit 1;
 begin
 perform cbs_receive(gen_random_uuid(),closed.id,'BILL',lines,null,'',false);
 raise exception 'Unexpected closed-CBS payment';
 exception when others then if sqlerrm not like '%open CBS%' then raise; end if; end;
 actor:=auth.uid()::text;
 perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 begin
 perform cbs_receive(gen_random_uuid(),s.id,'BILL',lines,null,'',false);
 raise exception 'Unexpected unauthorized receipt';
 exception when others then if sqlerrm not like '%open CBS%' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',actor,true);
 raise notice 'PASS closed CBS and unauthorized user rejection';
 insert into cbs_entries(statement_id,entry_date,direction,channel,category,particulars,doc_ref,base_amount,amount,bank_account_id,bank_reference,created_by)
 values(s.id,s.statement_date,'PAYMENT','BANK','OFFICE_EXPENSE','Office expense test','TEST-OFFICE',50,50,bank.id,'TEST-OFFICE-'||substr(pid::text,1,8),auth.uid());
 assert exists(select from cbs_entries where statement_id=s.id and category='OFFICE_EXPENSE' and amount=50 and bank_account_id=bank.id);
 raise notice 'PASS general office voucher uses selected bank account';
 doc:=cbs_mr_document(s.branch_code,'BILL',bid);
 lines:=jsonb_build_array(jsonb_build_object('id',bid,'kind','BILL','due',doc->'due','received',500,
  'amounts',jsonb_build_object('basic',500,'loading',0,'unloading',0,'retention',0,'extraKm',0,'collection',0,'delivery',0,'traffic',0,'other',0)));
 serial:=cbs_receive(gen_random_uuid(),s.id,'BILL',lines,null,'',false);
 assert cbs_bill_settled(bid)=1000;
 assert (cbs_mr_document(s.branch_code,'BILL',bid)->>'due')::numeric=0;
 assert exists(select from party_payment_receipts p where p.cbs_voucher_no='MR-'||serial::text and p.amount=500
   and (select sum((a->>'settled_amount')::numeric) from jsonb_array_elements(p.bill_allocations) a)=300);
 raise notice 'PASS manual excess collection retains party credit without oversettling bill';
 closed:=cbs_close_statement(s.id);
 next_statement:=cbs_open_statement(s.branch_code,s.statement_date+1,null,null);
 assert next_statement.opening_cash=closed.closing_cash;
 assert next_statement.opening_bank=closed.closing_bank;
 assert (select count(*) from cbs_statements where branch_code=s.branch_code and status='OPEN')=1;
 raise notice 'PASS CBS close and next statement carry-forward';

end $$;
rollback;
