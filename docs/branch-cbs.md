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

## CBS Entry

Apply `supabase/migrations/20261216000100_cbs_money_receipts.sql` after the source search migration. The Finance menu has separate entry and posting pages.

- Open Money Receipt Entry to search branch receipts, export the filtered list or collect against up to 50 CNs or bills for one party. A receipt can include CNs and bills for one party. Its saved charge amounts determine the collection.
- Review the freight breakdown and enter the amount received for each document in whole rupees. Choose branch cash or a branch bank account. A bank transaction needs a reference unique to that account.
- Saving assigns one MR number, stores the document details and records one CBS line per document in the same transaction. MR lines are locked as a group against individual changes. Use a documented correction for mistakes.
- CN outstanding deducts advances and CBS collections. Bill outstanding deducts settled ledger allocations, direct CBS bill receipts and CBS collections on covered CNs. Use the receipt only for new collections. Avoid entering the same payment separately in the party ledger and CBS. After the CBS ledger bridge migration, the MR writes its linked party ledger receipt and allocations in the same transaction. Mirrored CBS entries are excluded from the second settlement count.
- On Account Entry records a CBS advance with a party code and a stable ADV number. Lorry Hire Entry saves a hire voucher and CBS payment atomically. Voucher Entry defaults to an office expense.


## Shared party ledger settlement

Apply `20261217000500_cbs_party_ledger_bridge.sql` after the earlier receipt, adjustment and lorry hire migrations. Money receipts create linked `party_payment_receipts` records. Standalone advance allocations create linked adjustment receipts with zero new cash received. Allocation rows generated underneath an MR do not create a second ledger receipt.

Bill outstanding and the existing ledger use these canonical allocations. Earlier CN collections are linked when a later bill covers the CN. Collections above the bill settlement balance remain party credit. Advance allocation above the target document balance is rejected. The existing on-account advance balance remains separate until applied.

The Payments tab shows the source voucher number. CBS & advances shows all-time collection/adjustment sources, numbered advances, used and unused advance, and links to the exact CBS statement. Date filters on the ordinary ledger do not filter this explicitly labelled source-history tab.

Linked ledger receipts cannot be edited, reversed or reassigned independently of their CBS source, including after CBS closure. Posting a generated ledger receipt to CBS a second time is rejected. Legacy ledger collections lock the same party account before validating their bill allocations.

The migration links existing CBS receipts and allocations without creating extra cash/bank entries. It halts when a historical CBS receipt has the same party, date and amount as an unlinked active legacy receipt, so an ambiguous duplicate cannot silently be imported. This check detects a possible overlap and does not prove whether two similar receipts represent the same payment.

Validated in Dev with the existing MR-1 collection and a disposable PostgreSQL test covering collection, advance usage, standalone adjustment, later bill linkage, excessive allocations and duplicate posting. The authenticated local browser showed the ledger paid/outstanding figures, source voucher and exact linked branch statement.
