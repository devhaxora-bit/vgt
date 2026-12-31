# CN-first bill creation

Create Bill now loads active unbilled CNs before the billing party is chosen.
Coverage checks include all active bills, using canonical CN matching; branch
access still limits available records. Selecting CNs belonging to one party fills
that party automatically. Mixed-party selections require an explicit recipient.

The party remains editable without clearing the selected CNs. Its saved code,
address/city/state/pincode, GST number, phone, email and branch appear below the
name. Missing details display a dash; no legal/trade name or contract fields are
invented where the current party master has no such saved fields.

Manual party choices persist while adding/removing CNs; **Use party from CNs**
restores automatic selection. The normal party-ledger bill dialog keeps its
party-first behavior.

Changing the recipient is a billing reassignment, not just a printed-name change.
The form explains that selected CNs will belong to the chosen billing ledger.
`create_cn_first_bill` updates the CN party ID/name/code/GST/address and inserts
the bill in one transaction. Branch checks, current CN versions, active coverage
locks and the existing bill-integrity triggers protect the save. Invalid or stale
CNs and failed bill creation leave no partial reassignments.

Migration: `20261231000100_cn_first_bill_creation.sql`. Installed in production;
UI/API changes require the application's normal deployment. No production bill
was created during verification.

Checks: TypeScript and ESLint; browser verification of CN selection and populated
party details; existing 16 database regression assertions plus five CN-first
assertions for rollback, stale versions, successful recipient overrides,
already-billed CN rejection and protected-field rejection.

```sh
python3 scripts/test-cn-billing.py --cn-first -h 127.0.0.1 -p 55439 -d postgres
```

Run database checks only against an empty disposable local database, as described
in the test runner.
