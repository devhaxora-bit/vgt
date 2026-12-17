# CBS flow validation

Verified on 17 December 2026 against the configured Dev database, an isolated local PostgreSQL database and the authenticated local application. The connection helper checks the Dev project identity against the configured production URL before connecting. No production deployment was tested and no ARC records were touched.

## Results

| Scenario | Result and evidence |
| --- | --- |
| Bank money receipt | Pass in Dev. Entered charge breakdown totals correctly, creates one ledger collection and one bank movement, and reduces bill outstanding once. |
| Missing advance | Pass in Dev. An advance-funded receipt is rejected and its partial writes roll back. |
| Incorrect bank | Pass in Dev. An unknown bank account is rejected. |
| Use an existing advance | Pass in Dev. Ledger settlement and unused advance change together, with zero additional bank receipts. |
| Standalone on-account adjustment | Pass in Dev. The same outstanding calculation updates through the separate adjustment entry path. |
| Adjustment deductions | Pass in Dev. A gross settlement of 100 with deductions of 10 consumes 90 of advance. The allocation records advance funding separately from new cash. |
| Insufficient advance | Pass in Dev. Receipt, allocations and ledger changes roll back together. |
| Independent reversal | Pass in Dev. A ledger receipt owned by CBS cannot be reversed independently. |
| Duplicate CBS posting | Pass in Dev. Posting that linked ledger receipt as a second incoming movement is rejected. |
| Lorry hire payout | Pass in Dev. Hire settlement 400 plus additions 30 minus deductions 10 produces a voucher and CBS payment of 420. |
| Broker and direct hire regressions | Pass in an isolated database using the existing lorry hire regression suite. Advance, broker settlement, adjustments and overpayment checks passed. |
| General office voucher | Pass in Dev. The expense is an outgoing movement on the selected bank account. |
| Closed CBS and unauthorized identity | Pass in Dev. Receipt creation is rejected. |
| Collection above bill due | Pass in Dev. A receipt of 500 with 300 remaining due settles 300 against the bill and keeps 200 as unapplied party credit. |
| Close and carry forward | Pass in Dev. Closing cash/bank become the next statement's openings and only one statement remains open. All changes were then rolled back. |
| Later billing of an already-collected CN | Pass in the isolated ledger suite. Creating the bill links the existing collection and reduces the bill once. |
| Simultaneous advance allocations | Pass with two local sessions. A CN allocation and its covering bill allocation contend for the same party/bill. Only one succeeds, and the rejected session's advance remains available. |
| Browser receipt form | Pass. CN search, current outstanding, editable charge totals, advance balance, insufficient advance and document-balance limits verified without saving browser drafts. |
| Browser bank details | Pass. The retained deposits of 1515 and 40000 sum to the CBS bank receipts of 41515. |
| Browser ledger relationship | Pass. The retained MR-1 collection appears in Payments, the source-history panel and its exact CBS statement. Billed 10000 minus paid 1515 gives outstanding 8485. Advance balance of 40000 remains separate until applied. |
| Browser lorry hire | Pass for loading challan details, remaining hire, open CBS date and branch bank selector. No browser payment was submitted. |
| Static checks | TypeScript and lint passed for the changed application files. |

## Fixes found during testing

The real Dev tests caught two problems absent from the minimal original fixture schema.

1. The party home-branch trigger trimmed a legacy branch code before inserting its foreign key. Migration `20261217000600_fix_party_home_branch_tag.sql` resolves the exact stored branch key.
2. The legacy bill allocation validator assumed settlement consisted entirely of new received money and deductions. Migration `20261217000700_validate_cbs_advance_allocations.sql` adds explicit advance funding, validates the settlement breakdown and allows an unapplied portion of a linked CBS collection to remain party credit. Ordinary ledger receipts retain their existing allocation rules.

Both fixes were tested in rollback transactions, applied to Dev and retested through the installed functions. The new advance receipt path also rechecks the current bill balance after obtaining the shared lock, preventing concurrent allocations from oversettling it. Browser validation now blocks advance allocations above document outstanding. CN search labels distinguish the original CN balance from the current balance fetched after selection.

## Repeatable tests and limits

`scripts/test-cbs-party-ledger.sql` runs on an empty disposable PostgreSQL database and rolls back its fixtures. It now includes the real legacy allocation validator.

`scripts/test-cbs-dev-flow.sql` requires the verified Dev setup with an existing MR, open/closed CBS and branch bank account. Its fixtures and the CBS close/rollover are all rolled back. Identity sequences are not transactional, so receipt, voucher and advance numbers may have gaps after testing. Do not reset those sequences to conceal gaps.

A final Dev check found zero retained test parties and zero retained test payment entries. The original money receipt count remained one, with the original one open and one closed statement.

These checks cover the listed scenarios. They do not constitute exhaustive testing of every report, production deployment, every employee's branch permissions, or a committed browser submission of each payment type.
