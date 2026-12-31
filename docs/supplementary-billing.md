# Supplementary bills

Bill Type defaults to **Standard**. Standard entry keeps its CN-first flow.
Choosing **Supplementary** opens the same two-column bill layout with original
bill lookup on the left and editable charge values in Bill Breakup Preview.

Select an active original standard bill. Its party, original reference/date,
CNs and freight are read-only. Edit unloading, detention/halting, extra KM,
loading, door collection/delivery, traffic challan, other, added other, and vehicle
cancellation amounts directly. No reason is requested. Each edited value is a
nonnegative whole-rupee price, not a manually calculated delta.

The server starts from the original saved snapshot plus all active supplements.
It compares edited values with this current baseline and saves only the signed
net difference as a new numbered supplementary document. For example, halting
500 → 700 and unloading 400 → 300 creates a supplement for +100. A net reduction
creates a negative supplementary credit. Zero net changes are rejected.

Original CN charges and original bill amounts are never updated. Each supplement
retains the original document snapshot, parent reference/ID, before/after prices,
per-category differences, creator, issue date and retry identity. Lookup resolves
an actual selected ID rather than silently choosing an ambiguous reference.

## Ledger and credits

- `party_billing_records.bill_type` is STANDARD or SUPPLEMENTARY. Existing rows
  default to STANDARD. Standard amounts remain positive; supplementary amounts
  are signed, nonzero differences. Their covered CN list is null, so they never
  claim the original CNs again.
- Net billed is the sum of active signed bill amounts. Net outstanding is opening
  balance + net billed − active receipt settlements. SQL summaries already sum
  these amounts; JavaScript summary paths explicitly retain negative supplements.
- Credit applications identify which positive invoices are settled, without
  generating cash receipts or subtracting the credit from party balance twice.
  Allocation prioritizes the original invoice, then oldest invoices under the
  same party and branch. Excess remains available party credit and is applied
  when a later positive bill is created.
- Payments exclude negative documents and cannot exceed invoice due after credit
  applications. CBS uses supplementary charge differences rather than original
  CN freight and does not list credits as collectible bills.
- Bill/ledger/query views and PDFs identify supplements and their original bill.
  Detail views show before, after and difference. Outstanding reports preserve
  credit balances instead of clamping them to zero.

## Lifecycle and validation

Creating a supplement locks its billing account and original bill. A revision
fingerprint rejects stale parent/sibling prices; retry identity prevents duplicate
issuance after a timeout. Branch/party checks, original status, date ordering,
allowed fields, whole-rupee amounts and nonnegative edited prices are enforced
server-side. Freight is not an accepted editable charge field.

Issued supplementary details are immutable; cancel and reissue to correct them.
Cancellation requires no user-entered reason for supplements. Credit applications
are marked reversed when their credit is cancelled. Debit documents with payment
settlements or applied credits cannot be cancelled until those are resolved.
Removing a positive supplement is rejected if later reductions depend on it.
Original bills cannot be changed/cancelled/reassigned while active supplements
remain; the guard also protects atomic CN/bill movement paths.

## Verification and deployment

```sh
node --import tsx --test scripts/tests/supplementary-charges.test.ts
python3 scripts/test-cn-billing.py --supplements -h 127.0.0.1 -p 55439 -d postgres
```

The database runner uses an empty disposable database, not production records.
Checks include signed changes, unchanged CN/original bill data, idempotency,
stale baselines, credit allocation and reversal, payment limits after credits,
full-payment credits, charge-only original bills, field/date/access restrictions
and the preceding CN/billing regression cases.

Migration `20261231000200_supplementary_billing.sql` was applied to production and
recorded in migration history. Prior function definitions were saved separately
before applying. No production supplementary bill was issued during verification.
The UI/API/report changes require the application's normal deployment.
