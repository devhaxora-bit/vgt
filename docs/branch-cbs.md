# Branch CBS posting

## What the ARC screenshots show

The supplied ARC screens show a branch CBS sequence, a CBS date range, opening and closing figures, a statement grouped by transaction type, six money columns (receipt and payment × cash, bank and non-cash), bank details, search, export, and extract/post actions. They do not show the entry form or the rules behind ARC's extract and post buttons. This implementation follows that layout and the requested close/rollover behavior without assuming undocumented ARC accounting rules.

The visible figures confirm the balance arithmetic: cash ₹99,558.19 + receipts ₹1,79,699.00 − payments ₹1,90,199.00 = ₹89,058.19; bank ₹1,49,285.89 + deposits ₹5,67,839.00 − withdrawals ₹2,86,440.00 = ₹4,30,684.89. That closing cash and bank pair appears as the next statement's opening pair.

## Workflow

1. An admin or employee opens the first CBS for a branch and enters its opening cash and bank balances. Only one statement can be open for a branch.
2. Entries record actual movements. Cash and bank receipts increase their corresponding balances; cash and bank payments decrease them. Non-cash entries appear in the report but do not change cash or bank. A bill or challan alone is not a cash movement.
3. The operator can search a CN, CN bill, challan bill, challan, party receipt, lorry hire voucher or broker payment voucher. The source amount and description prefill the form. A CN, bill or challan amount remains editable because a real payment may be partial. Additions and deductions have reasons; final movement is base amount plus additions minus deductions. These entries are CBS postings only and do not silently settle or edit the underlying bill or challan.
4. Existing party receipts, lorry hire vouchers and broker payment vouchers represent actual money movements. Their CBS amount and channel must match the voucher; each may be posted only once. Broker receipts created from a lorry hire voucher must be linked through the lorry hire voucher, avoiding duplicate posting.
5. While the CBS is open, authorized users may edit or remove its entries. Closing rechecks linked payment vouchers, calculates the cash and bank balances in the database, rejects a negative cash balance, records who closed it, and locks all entries. The next CBS date must follow the previous one; its opening cash and bank balances are copied from the previous closing balances.

## Connection to existing accounting

- Party receipts are incoming, using `actual_received_amount`, not bill settlement amount.
- Lorry hire vouchers are outgoing, using `net_paid_amount`, not just hire allocated to the challan.
- Broker payment vouchers outside Lorry Hire CBS are outgoing, using `actual_received_amount` (the existing column's name).
- Office expenses (chai, lunch, rent, supplies, and other costs) are manual CBS payments with a category, particulars and optional account/cost codes.
- Cash, bank and non-cash stay in separate columns. Non-cash adjustments never inflate cash on hand.

## Deployment and data limits

Apply `supabase/migrations/20261211000100_branch_cbs.sql` followed by `supabase/migrations/20261215000100_cbs_bank_accounts.sql`, `supabase/migrations/20261215000200_cbs_account_openings.sql` and `supabase/migrations/20261215000300_cbs_source_search.sql` before opening the page. Existing transactions are **not** backfilled or posted automatically. Operators must link existing payment vouchers or add documented manual entries, and reconcile the first opening balances before use. Add accounts under Bank accounts for each branch. Bank entries require a matching branch account. Choose cash in hand, an individual bank account or a non-cash adjustment when posting. Use Set opening balances to split a nonzero combined opening across accounts once. Until then, individual bank movements are visible but individual balances are unknown. After allocation, each account carries forward separately and new accounts start at zero. Posting a CBS row linked to a CN, bill or challan does not create a payment in the party or broker ledger; create the payment voucher in its existing workflow and link that voucher when available. Reversals after a CBS has closed require an explicit correcting movement in a later CBS.
