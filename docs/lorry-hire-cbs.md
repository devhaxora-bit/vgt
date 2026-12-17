# Lorry hire payments and CBS

Finance & Accounts → CBS Entry → Lorry Hire Entry opens a searchable challan list. Filter by branch, challan date range, vehicle, owner or challan number. Add Advance and Add Balance open a full payment page. Payments opens the existing history.

The payment page shows original hire, advance, TDS, prior settlements and the available balance. Choose the paying branch's saved bank account or Cash, enter the actual amount, payment reference and description, and add any extra charges or deductions. The payment date comes from the branch's open CBS. Current payment authorization remains admin-only.

Apply the earlier lorry hire, branch CBS and bank account migrations followed by `20261217000400_lorry_hire_cbs_posting.sql`. Saving calls `cbs_pay_lorry`, which locks the open CBS and challan, creates the lorry hire voucher and existing broker ledger settlement, and inserts one outgoing CBS entry for the actual net payment. Any failure rolls back the entire save. Each CBS entry refers to the immutable hire voucher. Existing advances and payments are not backfilled.

Amount applied reduces the remaining hire. Cash or bank paid equals amount applied plus additions minus deductions. Partial settlement is supported. Overpayments, closed statements, mismatched branches and incorrect bank accounts are rejected.

ARC's TAR and petrol-card records are not present in this application. This flow uses existing challans and payment history. File attachments for adjustment slips are not implemented.

Validation includes TypeScript, lint and isolated PostgreSQL tests for direct and broker hires, adjustments, balance limits and atomic CBS posting.
