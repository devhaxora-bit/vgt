import assert from 'node:assert/strict';
import { formatMoney } from '../lib/money';
import { money, num } from '../components/features/query/queryFormat';
import { formatBillRateDisplay } from '../lib/billFreightDisplay';
import { buildOutstandingHtml } from '../lib/outstandingPdf';

// Values reported on the CN list, including the app's half-down boundary.
for (const [value, expected] of [
    [76967383.95, '7,69,67,384'],
    [71876120.85, '7,18,76,121'],
    [5091263.1, '50,91,263'],
    [737.49, '737'],
    [737.50, '737'],
    [737.51, '738'],
    [-737.50, '-737'],
    [-737.51, '-738'],
    [0, '0'],
    [-0.1, '0'],
    ['737.50', '737'],
    [null, '0'],
    [undefined, '0'],
    [NaN, '0'],
    [Infinity, '0'],
] as const) {
    assert.equal(formatMoney(value), expected, String(value));
}

assert.equal(money(737.50), '₹737');
assert.equal(money(0), '—');
assert.equal(money(0, true), '₹0');
assert.equal(num(14.14), '14.14', 'weight precision must be preserved');
assert.equal(formatBillRateDisplay({ freightRate: 29.51, loadUnit: 'MT' }), '29.51');

// Exercise a print/export consumer, including half-down on existing decimal records.
const bill = {
    id: 'bill-1', bill_ref_no: 'TEST', billing_date: '2026-12-03',
    amount: 737.50, paid_amount: 0, outstanding: 737.50, pay_status: 'due' as const,
};
const html = buildOutstandingHtml({
    rows: [{
        party_id: 'party-1', party_name: 'Test', party_code: 'T1',
        party_address: null, party_gstin: null, branch_code: null, branch_name: null,
        total_billed: 737.50, total_paid: 0, total_outstanding: 737.50, bills: [bill],
    }],
    periodLabel: 'All dates', filters: {}, generatedAt: '03/12/2026',
}, '');
assert.match(html, /class="amount">737<\/td>/);
assert.doesNotMatch(html, />738<\/td>|737\.5/);
assert.equal(bill.amount, 737.50, 'formatting must not mutate financial records');

console.log('PASS: whole-rupee displays, half-down boundaries, query precision, and report output.');
