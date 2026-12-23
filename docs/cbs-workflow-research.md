# CBS workflow research

This review covers six areas requested by the user. It combines the ARC pages observed in Chrome with the current VGT source code. ARC inspection was read-only. No Add New, Save, Extract, Post, cancellation, approval or deletion actions were used. The underlying ARC calculations and unviewed entry screens remain unverified.

The intended VGT design uses our existing fields and shadcn components. ARC supplies the workflow reference. Its specialist fields do not automatically become VGT requirements.

## Shared structure

CBS Entry should offer Money receipts, On-account adjustments, Lorry hire payments and General vouchers. CBS Posting should show the combined statement and its Bank details tab. Each entry area needs a compact search list, a full entry page and a read-only detail view.

Branch, active CBS and date should appear consistently. Ordinary users see their permitted branch. Users with global access can select permitted branches. Saved records retain their branch regardless of the user's later selection.

A document reference, the amount settled against it and the actual cash or bank movement are distinct values. Creating a CN, bill or challan does not itself establish that money changed hands.

| Area | ARC evidence | VGT implementation reviewed | Recommended VGT scope |
| --- | --- | --- | --- |
| CBS | Opening/closing cash and bank, sequence, dates, receipt/payment columns, account/cost codes, Bank details | Branch statements, close/rollover, six movement columns, bank account openings | Keep automatic postings and one clear Close CBS action |
| Money receipts | List includes delivery and on-account receipt types | Multiple CNs/bills for one party, nine entered charge amounts, actual total, selected account | Give both collection and advance receipts a numbered receipt identity |
| Lorry hire | Challan/TAR summary, prior part payments, deductions, net payment, cash/bank/both | Challan balance, advance/balance vouchers, adjustments, atomic CBS debit | Use challan and existing payment history, keep actual payout distinct from hire settled |
| Bank details | Bank code, reference, deposit and withdrawal linked to CBS | Branch bank accounts, references, openings and movements | Derive the tab from posted bank transactions |
| On-account adjustment | Credit voucher history linked to party, document, CBS date and statement | Advance selection, allocations and deductions, non-cash settlement, receipt checkbox | One shared advance balance and adjustment history for both entry paths |
| General vouchers | Voucher type, account/cost codes, payment mode, amount, TDS, less amount and net | Manual CBS entries with category, references and adjustments | Add numbered payment/receipt vouchers with simple expense categories |

## 1. CBS entry and posting

The operator opens a branch CBS, reviews its opening cash and bank amounts, records transactions through the four entry areas, checks totals and closes it. The next statement carries forward closing balances. Keep the existing rule that a closed CBS cannot be edited directly.

Cash closing equals opening cash plus cash receipts minus cash payments. Each bank account follows the equivalent calculation using its own opening and movements. Non-cash settlement appears separately and leaves those balances unchanged.

ARC's observed CBS is grouped by statement type. For example, freight references an MRS statement and lorry hire references an LH statement. It also shows LHPM deductions separately. Our interface can group individual vouchers and retain drill-down to their source. There is no evidence that VGT needs ARC's intermediate statement generation process.

ARC's observed on-account adjustment appears as a PARTY ON ACCOUNT payment alongside freight receipt postings. The visible screen does not prove that a fresh physical payment occurred. VGT should retain an explicit advance allocation with zero cash/bank movement. Reproducing ARC's offsetting display requires reconciliation against the underlying voucher first.

## 2. Money receipts

Use two receipt purposes, Collection against documents and Advance from party.

Collection needs party, branch/open CBS, searchable CN/bill references, editable freight amounts per row, payment account, reference when bank-paid and remarks. Keep the nine existing freight headings. The original document value and previous payments are context. The entered charge amounts determine today's receipt total. A partial collection must remain possible.

One receipt can include multiple CNs and bills for one party. Store the entered breakdown as a snapshot. Do not overwrite original freight when collecting a different amount. Flag a CN and its covering bill selected together so the user can distinguish references from separate collections.

An advance receipt needs party, amount, cash/bank account and reference. It increases cash/bank and the party advance balance once. It does not need a CN or bill. Assign a receipt number so later adjustments can refer to a real receipt instead of a manual CBS row identifier.

Current gap is that the Advance action writes a manual CBS receipt identified by its description and party code. It does not create a numbered money receipt. A dedicated advance record should replace reliance on matching the text “On account”. Existing advances would need a considered compatibility path.

Current money receipts post CBS collections but do not write allocations into the existing party-payment ledger. Before rollout, reconcile the party ledger, invoice outstanding and CBS collection calculations so entering the same payment through two screens cannot settle it twice.

## 3. Lorry hire payments

Search challans by branch, date, challan, vehicle or owner/broker. Opening a payment should show total hire, original advance, TDS already deducted, previous settlements and available hire balance.

The entry needs amount applied to hire, additions with reasons, deductions with reasons, actual payout, payee, payment account/reference and remarks. Preserve partial advance and balance payments. The hire allocation reduces challan balance. Actual payout equals that allocation plus additions minus deductions and determines the CBS payment.

The recent implementation creates the hire voucher, applicable broker ledger settlement and CBS debit in one transaction. Failure rolls back the save. It checks branch/account consistency, open CBS and remaining hire. Authorization currently remains admin-only.

ARC has separate payment and CBS dates, while VGT currently ties payment date to the open CBS date. Treat separate dates as a proposed enhancement with explicit posting rules. ARC also offers Cash, Bank and Both. A future split payment should retain one voucher and create separate cash/bank movements whose sum equals the actual payout.

TAR, petrol cards, third-station approvals, LHPM-specific deductions, vehicle tax declarations and attachment workflows are outside the current simplified scope. Do not introduce ARC-specific fixed deductions into VGT.

## 4. Bank details

Bank master fields are bank name, branch, account number and IFSC. Retain branch ownership and masked account identification in selectors.

A bank transaction needs selected branch account, receipt/payment direction, amount, reference, source voucher and CBS date. Show deposits and withdrawals separately. Account balances should reconcile with CBS bank totals. Adding a bank account alone must not create a deposit or change an opening amount.

Use the existing opening-allocation mechanism for the first bank balances and carry forward per account. Show the unallocated state explicitly. Transaction date can be added when supporting cheque/transfer dates separately from posting dates.

## 5. On-account adjustments

The operator selects a party, sees available advances, selects the source receipt and applies an amount across CNs or bills. Show available, applied and remaining amounts. Reject zero balance and insufficient balance in the database as well as the UI.

A numbered adjustment links the original advance, target documents and CBS statement. It reduces the unused advance and the target outstanding without another cash/bank credit. Store deductions separately when present.

The money receipt checkbox is a second route into this same operation. Current code uses the same adjustment history and advance locks. It can consume multiple advances in date order. Keep this behaviour visible so the operator knows which receipts funded an allocation.

Current standalone adjustment rejects billed CNs and amounts above recorded due, while money receipt entry accepts manually entered amounts and billed-CN references. Resolve this difference in the product rules. The recommended default is that allocation of an existing advance cannot exceed the target settlement balance. Receipt recording with an intentionally different amount should remain explicit.

## 6. General vouchers

Use straightforward labels such as Payment voucher and Receipt voucher. Essential fields are branch/open CBS, date, expense or receipt category, payee/payer, amount, account, bank reference when applicable and remarks. Optional additions/deductions need reasons. Keep account code and cost code under advanced details, with defaults mapped from categories.

Examples include tea, lunch, office supplies, rent, courier and other office costs. A payment voucher reduces its selected cash/bank account. A receipt voucher increases it. A non-cash adjustment needs an explicit purpose and linked balances rather than silently behaving like a payment.

Current general vouchers are manual CBS rows. They lack a dedicated voucher number and standalone voucher record. Add that identity and an audit trail, then derive the CBS row from the saved voucher. Do not require ARC's full tax and approval fields for every small office payment.

## Implementation priorities

1. Give advance receipts and general vouchers their own numbers and saved records.
2. Unify party outstanding and advance calculations across money receipts, adjustments and existing ledgers. Define overlap handling for a CN and its covering bill.
3. Keep each saved transaction and its CBS movements atomic, with one source relationship preventing duplicate posting.
4. Standardize compact lists, full entry pages, read-only views, understandable labels, searchable document selectors and whole-rupee entry.
5. Add split cash/bank payments and separate transaction/CBS dates when their behaviour is agreed.

Acceptance examples include a bank collection increasing exactly one account, a partial hire settlement reducing the correct challan balance, an advance allocation leaving cash/bank unchanged, an office voucher reducing its selected account, branch access enforcement, and closed-CBS rejection. Concurrent allocations must not spend the same advance twice.

This is research and proposed product scope. It does not claim that the remaining gaps are implemented or that all ARC entry forms were inspected.

## Follow-up ledger relationship verification

Further read-only ARC inspection traced a source on-account MR through an adjustment credit voucher to its target bill and CBS statement.

The MR query showed receipt type ON ACCOUNT, original amount 501003, its CBS station, sequence 106, date 02-Dec-2026 and closed status. The existing adjustment credit voucher showed that same MR as the source, 2500 applied, a target bill of 2500, and CBS date 14-Dec-2026. Querying that bill showed total 2500 and a realised flag dated 14-Dec-2026. The corresponding closed CBS view inspected earlier included the same adjustment voucher under PARTY ON ACCOUNT. This establishes visible cross-references among receipt, allocation, realised bill and CBS. The source receipt's unused balance was not verified, as it may have other allocations.

The Party Ledger For Bills Outstanding report has bill date filters and a separate CBS date cutoff. Its ledger output was not generated during this inspection. The observed relationships therefore establish linked settlement records, but do not expose the exact backend posting time, database schema or ledger journal implementation.

The Lorry Hire Query shows hire, extra hire, advance, and a payment history with paid type, payment date, CBS date, payment amount, TDS, LHPM deduction, net payout, mode, cash/bank split, debit voucher number and CBS status. The inspected challan had no payment history rows, so a completed hire-to-CBS match was not verified through that query.

The VGT implication is one authoritative settlement per collection, allocation or hire voucher. Party/bill or challan balances and cash/bank reporting should read the relevant parts of the same saved transaction. CBS represents the cash/bank movement or non-cash classification. Applying an advance consumes an already-recorded receipt and must not create a second physical collection. Existing party ledger collection and CBS MR paths still need reconciliation. Current lorry hire posting already saves the hire voucher, applicable broker settlement and CBS entry atomically.

No ARC record was created, saved, posted, edited, cancelled or deleted. Only navigation, report/query filters, Run Query, Show, Search and closing a lookup error message were used.

## Detailed party ledger verified

The detailed ledger and summary reports were subsequently rendered using existing report filters. This supersedes the earlier limitation that their output had not been viewed.

The Party Wise Sub O/s Ledger Summary displays opening balance, bills submitted during the period, bills realised during the period and closing balance. Its filters include an optional “On A/C Balance To Be Considered” checkbox. The default report inspected had that option unchecked. Its effect on the report numbers was not tested.

The detailed Party Ledger For Bills Outstanding displays bill date/number/amount, MR key station and number, received-at station, CBS date, received amount, outstanding, freight deduction and cheque details. It has a CBS cutoff separate from the bill period.

The exact bill KB3000549757 appeared with bill amount 2500, credit voucher CV0031082313 in the MR key column, received station MRG, CBS date 14/12/2026, received amount 2500 and outstanding 0. The credit voucher query already verified that CV0031082313 consumes 2500 from advance MR KM3001062234. This directly verifies the visible relationship across source advance receipt, allocation voucher, realised bill, detailed party ledger and CBS posting. The ledger permits a credit voucher to serve as its receipt reference when an existing advance is applied.

Viewing reports confirms the relationship and display, but does not establish whether ARC's internal ledger update happens on voucher save, statement extraction or final posting. No ARC business records were changed. Only existing query/report views and their filters were used. No VGT application changes were made during this verification.
