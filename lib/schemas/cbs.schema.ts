import { z } from 'zod';

const amount = z.number().finite().positive().max(99999999).refine(
    (value) => Math.abs(value * 100 - Math.round(value * 100)) < 0.00001,
    'Use at most two decimal places',
);
const item = z.object({ label: z.string().trim().min(1).max(200), amount });

export const cbsEntrySchema = z.object({
    statement_id: z.uuid(),
    entry_date: z.iso.date(),
    direction: z.enum(['RECEIPT', 'PAYMENT']),
    channel: z.enum(['CASH', 'BANK', 'NON_CASH']),
    category: z.enum(['FREIGHT', 'LORRY_HIRE', 'OFFICE_EXPENSE', 'TRANSFER', 'OTHER']),
    particulars: z.string().trim().min(1).max(1000),
    doc_ref: z.string().trim().max(100),
    account_code: z.string().trim().max(30),
    cost_code: z.string().trim().max(30),
    source_type: z.enum(['CN', 'BILL', 'BROKER_BILL', 'CHALLAN', 'PARTY_RECEIPT', 'LORRY_PAYMENT', 'BROKER_PAYMENT']).nullable(),
    source_id: z.uuid().nullable(),
    base_amount: z.number().finite().nonnegative().max(99999999),
    addition_items: z.array(item).max(30),
    deduction_items: z.array(item).max(30),
    amount,
    bank_account_id: z.uuid().nullable(),
    bank_name: z.string().trim().max(200),
    bank_reference: z.string().trim().max(100),
}).superRefine((value, context) => {
    if (Boolean(value.source_type) !== Boolean(value.source_id)) {
        context.addIssue({ code: 'custom', path: ['source_id'], message: 'Select a source document' });
    }
    if (value.channel === 'BANK' && (!value.bank_account_id || !value.bank_reference)) {
        context.addIssue({ code: 'custom', path: ['bank_account_id'], message: 'Select a branch bank account and enter the transaction number' });
    }
    if (value.source_type === 'PARTY_RECEIPT' && value.direction !== 'RECEIPT') {
        context.addIssue({ code: 'custom', path: ['direction'], message: 'Party receipt must be incoming' });
    }
    if (value.source_type === 'LORRY_PAYMENT' && value.direction !== 'PAYMENT') {
        context.addIssue({ code: 'custom', path: ['direction'], message: 'Lorry payment must be outgoing' });
    }
    if (value.source_type === 'BROKER_PAYMENT' && value.direction !== 'PAYMENT') {
        context.addIssue({ code: 'custom', path: ['direction'], message: 'Broker payment must be outgoing' });
    }
    if (['CN', 'BILL'].includes(value.source_type || '') && value.direction !== 'RECEIPT') {
        context.addIssue({ code: 'custom', path: ['direction'], message: 'CN and party bill references must be incoming' });
    }
    if (['CHALLAN', 'BROKER_BILL'].includes(value.source_type || '') && value.direction !== 'PAYMENT') {
        context.addIssue({ code: 'custom', path: ['direction'], message: 'Challan and broker bill references must be outgoing' });
    }
    const expected = value.base_amount
        + value.addition_items.reduce((sum, row) => sum + row.amount, 0)
        - value.deduction_items.reduce((sum, row) => sum + row.amount, 0);
    if (Math.abs(expected - value.amount) > 0.009) {
        context.addIssue({ code: 'custom', path: ['amount'], message: 'Final amount must equal base plus additions minus deductions' });
    }
});

export type CbsEntryInput = z.infer<typeof cbsEntrySchema>;
