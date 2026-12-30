# CN and bill updates

CN edits now use `update_consignment_with_billing` so CN changes, bill coverage,
saved bill rows, and bill totals commit or roll back in one transaction.

- Cancelling or changing a billed CN's billing party requires confirmation.
- Removal recalculates the bill from its saved snapshot, preserving bill-level
  extra charges and vehicle cancellation charges. Extras assigned to a removed
  row move to another saved row. Current CN charge edits do not rewrite the
  other saved bill rows.
- Removing the last CN leaves a charge-only bill if separate charges remain.
  If the remaining amount is zero, the original bill is cancelled and retained
  as history. Negative remaining amounts and incomplete snapshots are rejected.
- Bills with active linked payments cannot have CNs removed. Reverse the payment
  first. Moving an entire single-CN bill also moves payments linked only to that
  bill; payments covering multiple bills block the move.
- CN numbers on active bills cannot be changed, including through direct database
  updates. Remove the CN from its active bill before renumbering it.
- Existing saved bill snapshots supply their own weights, rates and freight
  inclusion information. Live CN data is used only for legacy bills without any
  saved snapshot rows. Newly created/edited snapshots also store numeric weights.

## Deployment

Apply `supabase/migrations/20261230000200_atomic_cn_billing_updates.sql` before
serving the updated API. This migration adds the transaction function and the
billed-CN renumber guard. It does not repair historical partial saves or alter
existing bill amounts. The API intentionally reports errors instead of falling
back to separate writes when the transaction function is unavailable.

## Regression checks

Use an **empty disposable PostgreSQL database**, not an application database:

```sh
python3 scripts/test-cn-billing.py -h localhost -p 5432 -d billing_test
```

The runner loads the production canonical coverage and integrity functions,
production bill-reassignment function, and new migration into minimal fixtures.
It checks removal totals, canonical-number matching, charge-only bills,
automatic cancellation, payment restrictions, renumber protection, party access,
protected fields, and rollback after late failures. Fixtures run in a transaction
and roll back. These checks do not replace integration testing with the full
application schema and branch RLS policies.
