# Supplementary billing implementation plan

Status: planned; no feature code or database changes applied.

## Confirmed requirements

- Create a supplementary document by entering/selecting an existing bill number.
- Show the original bill details and CN rows read-only.
- Only additional freight and other-charge adjustments are editable.
- Both positive and negative adjustments are allowed.
- Update the party's outstanding balance correctly without rewriting the original.

## User flow

1. Add **Create supplementary bill** beside Create bill on `/dashboard/invoicing`,
   and on an original bill's view/party ledger. All entry points use one form.
2. Search the complete original bill reference. Allow serial-number search as a
   convenience, but show matches with full reference, financial year, party,
   branch, date and status. Require selection if ambiguous; never choose the
   first match automatically. Search must run in the database before pagination.
3. Resolve the selected bill by immutable ID. Its party, branch, original amount,
   original CN list, routes, weights, rate, freight, other charges, and saved bill
   details are read-only. Show payment status and previous active supplements
   separately, so their totals cannot be mistaken for new input.
4. Below the original rows show **Freight adjustment** and **Other charges
   adjustment**, blank/zero initially. Support entries against a referenced CN
   and bill-level entries with no CN. Original charges are never prefilled into
   these inputs. Require a reason; do not allow adding new CNs or changing rates,
   weights, routes, vehicles, party, branch or the original bill date/number.
5. Describe inputs as amounts to add or subtract, not replacement prices.
   For example, reducing original freight from 10,000 to 9,000 means entering
   -1,000, not 9,000. A positive total creates a supplementary debit; a negative
   total creates a supplementary credit. A zero net document is rejected.
6. Preview original billed amount, previous supplements, this signed adjustment,
   combined net billed amount, and the updated party balance. Label any negative
   balance **Party credit**. Any existing available party credit must also appear.
7. Save assigns a new globally unique document number using the shared bill-number
   allocator. Show **Supplementary bill — Debit** or **Supplementary bill — Credit**
   and **Against original bill [reference]**. Redirect to the saved document.
8. Original bill view lists all linked supplements with their own dates, amounts,
   statuses, payments/credit applications, and links. Show original and combined
   totals separately. Lists, exports and PDFs identify supplementary documents.

## Accounting model

Use the existing `party_billing_records` as the common document identity so debit
supplements can use existing receipts, numbering, auditing, and bill searches.
Add an explicit document kind; do not insert an ordinary negative bill and hope
that existing amount checks or payment code will handle it.

| Field | Purpose |
| --- | --- |
| `document_kind` | `STANDARD`, `SUPPLEMENT_DEBIT`, `SUPPLEMENT_CREDIT`; existing rows default to `STANDARD` |
| `parent_billing_record_id` | Restricted foreign key to the original standard bill's ID |
| `supplement_adjustments` | Signed freight/other deltas, optional original CN reference, and explanatory labels |
| `parent_bill_snapshot` | Server-captured original document/party/CN context, frozen when the supplement is issued |
| `creation_request_id` | Unique retry token for idempotent creation |
| `change_reason` | Required supplementary reason retained in the audit trail |

For all documents `amount` remains the positive face-value magnitude. For a
supplement it equals the absolute value of its net signed adjustments. Its kind
supplies the accounting direction; the stored individual adjustment signs remain
intact (e.g. freight -1,000 plus other +200 creates a credit of 800).

Supplements use `covered_cn_nos = NULL`, `consignment_snapshot = []`, and
`cn_total_amount = 0`. Their face value uses the existing bill-level adjustment
amount column so the existing positive amount/split invariant remains valid.
The typed supplementary items determine their actual freight/other breakdown in
screens, reports and PDFs; they must not all be displayed as ordinary other fees.
`parent_bill_snapshot` provides reference context, not additional CN coverage.
Never modify the CN freight or copy the parent's CNs into coverage on a supplement.

Add one shared SQL/TypeScript interpretation of document impact:

- standard bill / supplementary debit: `+amount`;
- supplementary credit: `-amount`;
- cancelled document: zero financial impact.

Apply it consistently to all ledger aggregates. Expose gross debit billed,
credits issued, net billed, settlements, and net outstanding where relevant.

```
net billed = standard bills + active supplementary debits - active supplementary credits
party balance = opening balance + net billed - active receipt settlement amounts
```

Credit issuance is not a cash receipt. It must not increase `total_paid`, appear
as collected money, or create a fake ADJUSTMENT payment receipt. Existing receipt
settlement semantics, including deductions, remain unchanged.

| Situation (opening = 0) | Net party balance |
| --- | ---: |
| Original 10,000; settled 7,000; supplement +1,500 | 4,500 due |
| Original 10,000; settled 7,000; supplement -1,500 | 1,500 due |
| Original 10,000; settled 10,000; supplement +1,500 | 1,500 due |
| Original 10,000; settled 10,000; supplement -1,500 | 1,500 party credit |
| Original 10,000; settled 7,000; supplements +1,500 and -500 | 4,000 due |

Credit limit recommendation: cumulative active credits cannot reduce this bill
family's net billed amount below zero. This still permits a credit balance after
payments. Enforce against the entire family under transaction locks. Increasing
that limit later should be an explicit business-policy change.

## Credit applications and collection

Add an auditable credit-application relation with source credit-document ID,
target debit-document ID, applied amount, status, actor, date, and reversal reason.

- Normal payments can select standard bills and supplementary debits only.
- Show credit documents separately with face value, applied amount and available
  credit. Never offer a credit document as an invoice to collect money against.
- At credit issue, preview a deterministic application proposal: remaining parent
  due first, then related supplementary debits in date/ID order. Apply only after
  confirmation in the same transaction. Any excess stays as available party credit.
- Applying that remainder to another same-party/same-branch debit requires an
  explicit credit-application action. No cross-party transfer or automatic refund.
- Limit each application to both available credit and the target's remaining due,
  after payments and previous credit applications. Serialize with receipt posting.
- An application does not create another party-level reduction: the credit was
  already counted when issued. It only identifies which invoice has been settled.
- Bill views separate receipt settlement, applied credits, and remaining due.
  Party views separate gross invoice dues, unapplied credits, unallocated receipts,
  opening balance, and the final signed balance.
- Reversing an application restores invoice due and available credit, without
  changing the party's net balance. Refunds remain a separate future cash flow.
- Preserve the existing treatment of unallocated receipts. Reconcile their FIFO
  allocation with credits so neither payments nor credits are counted twice.

## Validation and lifecycle rules

- Parent must be an accessible ACTIVE standard party bill. Paid and partly paid
  parents are allowed. Cancelled parents, supplementary parents, self-links and
  links to broker/challan bills are rejected. Multiple siblings are allowed.
- Parent party/account must be active and accessible. Inherit the parent's branch
  and party; never accept client-supplied replacements. Verify both branches.
- Original saved details are the source of truth, not current CN values. Legacy
  incomplete/missing snapshots require repair before supplementary issue; do not
  silently reconstruct the reference from changed or deleted CNs.
- Referenced CNs must occur in the parent snapshot. Canonical CN keys prevent
  leading-zero/case aliases. Included child CNs may receive explicit new deltas,
  but never inherit the parent's base freight a second time.
- Validate finite numeric values, field categories, ranges, and overflow before
  conversion. Use the application's existing whole-rupee half-down convention for
  both positive and negative amounts and display normalized values before saving.
  Reject a document whose normalized net is zero; do not silently coerce NaN or
  Infinity into valid charges. Standard bills retain their existing positive rules.
- Require supplementary date >= original bill date. Use the supplementary issue
  date for its financial year, number, aging and date-filter inclusion. Display the
  original date separately. Respect any configured closed-period restrictions.
- Freeze original bill business fields while it has ACTIVE supplements: CN
  coverage/number, amounts, dates, party, branch and reference cannot be changed.
  Enforce this in database guards, regular bill APIs, reassignment RPCs, CN forced
  removal/movement RPCs, and applicable CN delete paths; UI disabling is insufficient.
- V1 blocks original cancellation or party reassignment while ACTIVE supplements
  remain. Resolve/cancel those supplements first. Do not silently cascade.
- Supplementary edits keep their parent fixed and are blocked once there are active
  payment settlements or credit applications. Unsettled edits require a reason
  and fresh server validation. Recheck the family credit limit when editing or
  cancelling a debit supplement as well as when issuing/editing a credit.
- Cancelling an unpaid/unapplied supplement removes only its signed impact.
  Cancel a debit with payments only after reversing those receipts. Unapply a
  credit before cancellation. Block changes governed by posted CBS vouchers until
  their source voucher is corrected through the existing CBS workflow.
- Keep cancelled supplementary documents, references and snapshots as history;
  never reuse their numbers. Foreign keys prevent deleting the original.

## Transaction and concurrency design

Dedicated supplement creation/update/cancellation functions must:

1. Authenticate admin and enforce branch/party access.
2. Acquire the existing party-account posting lock, then lock the parent/document
   family in a consistent order shared with receipts and credit applications.
   Audit existing bill/CN lock ordering before extending it to avoid deadlocks.
3. Re-read parent status, version, party, snapshot, all active supplements,
   receipts and credit allocations. Validate the preview version; reject stale
   bill changes and require a refreshed preview. Recalculate balances server-side.
4. Generate reference snapshot and signed totals from trusted parent data and
   allowed user-entered deltas. Reject submitted snapshots/totals/extra fields.
5. Enforce credit limits and allocation limits, allocate the new number, save the
   document, snapshot, credit applications and audit data in one transaction.
6. Enforce a unique creation token. Identical retries return the saved document;
   reuse of that token with different data returns a conflict. Distinct valid
   supplements are allowed; warn about similar previous adjustments in the preview.
7. Return refreshed family and party summaries. Any failure leaves no partial
   document, credit application, balance change, or client-reported success.

Database triggers/checks must enforce structural and accounting invariants for
direct writes as well as API calls. Ordinary bill-edit routes cannot convert a
standard bill into a supplement or bypass supplementary rules.

## Integration map

- **Database:** extend bill schema, signed ledger summary view, integrity guards,
  parent mutation guards, credit applications, atomic issue/edit/cancel functions,
  numbering integration, credit-aware receipt limits and CBS settlement functions.
- **Billing UI:** invoicing list/create pages; new shared supplement form; party
  ledger; original/supplement views; query results; debit/credit badges and links.
- **APIs:** new parent lookup/preview and supplementary transaction routes; extend
  bill list/detail/query responses with kind, signed impact and parent metadata;
  protect ordinary bill edit/cancel/reassign and atomic CN billing update paths.
- **Accounting views:** party ledger detail and summary, `vw_party_ledger_summary`,
  outstanding report, dashboard totals, statement/PDF exports, query party/bill/CN
  summaries, date filters, paid/partial/credit status and document counts.
- **Unbilled/overbilled:** use signed supplement impact for both net billed and
  bill-level adjustments. A valid supplement must not create false CN overbilling
  or alter the original CN count. Update both SQL and JS calculation paths.
- **CN bill links:** continue to show the standard bill as coverage owner; offer
  its supplements through that bill's reference list, not a second coverage match.
- **PDF:** dedicated supplementary heading, new reference/date, original reference,
  read-only original context, signed new items, debit/credit total and reason.
  The payable/credit total includes only this supplement, never original freight.
- **Payments:** debit-only selection and credit-aware due checks across create,
  edit and reversal, including simultaneous payments and credit applications.
- **CBS:** debit supplements are collectible BILL sources using their own ID and
  own charge breakdown. Existing CBS source snapshot code derives breakdowns from
  CNs, so add an explicit supplementary path; a reference snapshot is not collectible
  original freight. Credits/application are noncash and must not create derived
  payment receipts that subtract the credit again. Posted source-voucher correction
  rules continue to apply.
- **Outstanding balances:** current outstanding reporting clamps negative balances
  and starts from active bills. Extend it to retain credit-only parties and expose
  credit balances explicitly, including date-filtered and fully settled cases.

## Regression and acceptance checklist

Test with the full relevant bill/payment/CBS integrity triggers and branch RLS,
in addition to focused UI/unit checks:

- Exact lookup, ambiguous serial across financial years, missing/inaccessible bill,
  cancelled parent, inactive party, broker bill, supplementary parent, and legacy
  snapshot failure. Both parent and inherited party/branch permissions are enforced.
- Positive freight, positive other, negative freight, negative other, mixed-sign
  lines, zero/round-to-zero, nonfinite/overflow, whole-rupee boundary cases, and the
  family credit cap with multiple credits/debits in different orders.
- Read-only fields cannot be submitted as overrides. Parent/CN records and original
  PDF remain unchanged after issue. Invalid CN references and arbitrary line types
  are rejected. Child freight is never duplicated.
- All five numerical examples above; opening balances and other party bills;
  partial/full payments, deductions, unallocated receipts, unapplied credits,
  credit applications and reversals. Gross due, credit available and net balance
  reconcile without treating a credit as cash received.
- Multiple supplements; one cancelled sibling; fully paid original; credit after
  payment; zero-credit availability; attempted overapplication or overcollection.
- Concurrent parent edits/cancellations/reassignments, CN removal/renumber/movement,
  two supplementary credits at the cap, simultaneous payment/application, duplicate
  save clicks, timeouts/retries, number allocation and rollback after late failures.
- Parent mutation guards across all API/RPC/direct-write paths; immutable parent
  link; paid/applied supplement edits/cancellation; cancellation that violates the
  family credit cap; cancelled document audit history and nonreused numbers.
- UI list/detail/PDF, SQL summaries, ledger APIs, outstanding exports, query screens,
  dashboard totals and CBS agree on signed totals and date filtering. A parent
  outside the date range is visible as context without rebilling its original sum.
- Credit-only parties remain visible; opening balances and unallocated money are
  not duplicated; full-credit documents are excluded from payment pickers; CBS
  postings never turn credit issuance into a second ledger receipt.

## Implementation order and rollout

1. Add backward-compatible document fields (all existing rows remain STANDARD),
   shared signed accounting helpers, credit allocations and invariant tests.
2. Make every aggregation, receipt validator and CBS path debit/credit aware;
   extend transaction guards and mutation protection. Keep feature disabled.
3. Add supplementary lookup, preview and transactional issue/edit/cancel APIs.
4. Add the shared form, links, read-only reference view, credit application flow,
   original family summary, and supplementary PDFs/exports.
5. Run full database/RLS/CBS regression checks and end-to-end accounting examples.
6. Apply migrations before the compatible application release. Enable creation
   only after all consumers understand credit documents. Never allow older clients
   or generic routes to treat credit face values as additional collectible debt.
