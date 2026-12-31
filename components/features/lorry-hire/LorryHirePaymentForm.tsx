'use client';

import { useEffect, useState } from 'react';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { bankLabel, type BankAccount } from '@/app/dashboard/cbs/BankAccounts';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { lorryHirePaymentSchema, type LorryHirePaymentInput } from '@/lib/schemas/lorryHire.schema';
import type { LorryHireChallan } from '@/lib/types/lorryHire.types';
import { roundMoney, formatMoney } from '@/lib/money';

const money = (v: number) => `₹${formatMoney(v)}`;
export function LorryHirePaymentForm({ challan, paymentType, onSaved, onCancel, empty = false }: {
    challan: LorryHireChallan;
    paymentType: LorryHirePaymentInput['payment_type'];
    onSaved: () => Promise<void>;
    onCancel?: () => void;
    empty?: boolean;
}) {
    const [cbs, setCbs] = useState<{ id: string; statement_date: string } | null>(null);
    const [banks, setBanks] = useState<BankAccount[]>([]);
    const [account, setAccount] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const form = useForm<LorryHirePaymentInput>({ resolver: zodResolver(lorryHirePaymentSchema), defaultValues: {
        challan_id: challan.id, payment_type: paymentType,
        payment_date: empty ? '' : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
        amount: !empty && paymentType === 'BALANCE' ? challan.remaining : undefined,
        payment_mode: 'NEFT', paid_to: challan.broker_name || challan.owner_name || '', reference_no: '', bank_name: '', narration: '', deduction_items: [], addition_items: [],
    } });
    const setPaymentDate = form.setValue;
    useEffect(() => {
        if (empty) { setLoading(false); return; }
        const controller = new AbortController();
        async function load() {
            try {
                const res = await fetch('/api/cbs?' + new URLSearchParams({ branch: challan.origin_branch_code }), { signal: controller.signal, cache: 'no-store' });
                const data = await res.json();
                if (!res.ok) throw Error(data.error);
                const open = data.statements.find((s: { status: string }) => s.status === 'OPEN');
                if (!open) throw Error('Open a CBS for this branch before recording payment.');
                setCbs(open);
                setBanks(data.accounts);
                setPaymentDate('payment_date', open.statement_date);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load CBS');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }
        void load();
        return () => controller.abort();
    }, [challan.origin_branch_code, setPaymentDate, empty]);
    const deductions = useFieldArray({ control: form.control, name: 'deduction_items' });
    const additions = useFieldArray({ control: form.control, name: 'addition_items' });
    const values = useWatch({ control: form.control });
    const amount = Number(values.amount || 0);
    const deduction = roundMoney((values.deduction_items || []).reduce((sum, a) => sum + Number(a?.amount || 0), 0));
    const addition = roundMoney((values.addition_items || []).reduce((sum, a) => sum + Number(a?.amount || 0), 0));
    const net = roundMoney(amount + addition - deduction);
    const submit = form.handleSubmit(async input => {
        setError('');
        if (!cbs || !account) { setError('Select an open CBS and payment account'); return; }
        if (input.amount > challan.remaining) { setError('Amount exceeds remaining challan balance'); return; }
        if (net < 0) { setError('Deductions cannot exceed payment plus additions'); return; }
        try {
            const response = await fetch('/api/lorry-hire', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, statement_id: cbs.id, bank_account_id: account === 'CASH' ? null : account }) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Could not record payment');
            form.reset(); await onSaved();
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not record payment'); }
    });
    return <form onSubmit={submit} className="space-y-4">
        <fieldset className="rounded-md border p-3">
            <legend className="px-1 text-sm font-semibold">Challan hire details</legend>
            <div className="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
                {[['Challan',challan.challan_no],['Challan date',challan.date_from.slice(0,10)],['Vehicle',challan.vehicle_no],['Owner / broker',challan.broker_name || challan.owner_name || '—'],['Branch',challan.origin_branch_code],
                  ['Total hire',money(Number(challan.total_hire_amount)+Number(challan.extra_hire_amount))],['Advance paid',money(Number(challan.advance_amount))],['TDS deducted',money(challan.less_tds)],['Previous balance payments',money(challan.paid_amount)],['Balance available',money(challan.remaining)]].map(([label,value]) =>
                    <div key={label}><div className="text-xs text-muted-foreground">{label}</div>{empty ? <Input readOnly value="" aria-label={label} placeholder="—" className="mt-1" /> : <strong>{value}</strong>}</div>)}
            </div>
        </fieldset>
        <p className="text-xs text-muted-foreground">{empty ? 'Select a challan above to fill its details and enter a payment.' : 'Saving creates a lorry hire voucher and deducts the actual payment from the selected CBS cash or bank account.'}</p>
        {paymentType === 'ADVANCE' && Number(challan.advance_amount) > 0 && (
            <p className="text-sm text-muted-foreground">Challan already has advance {money(Number(challan.advance_amount))}. You can record another advance while a balance remains.</p>
        )}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-2"><Label htmlFor="cbs-date">Payment date *</Label><DatePicker disabled value={values.payment_date} /></div>
            <div className="space-y-2"><Label htmlFor="cbs-amount">{paymentType === 'ADVANCE' ? 'Advance paid' : 'Balance amount to settle'} *</Label><Input id="cbs-amount" type="number" min={paymentType === 'ADVANCE' ? '1' : '0'} max={challan.remaining} step="1" {...form.register('amount', { valueAsNumber: true })} /></div>
            <div className="space-y-2"><Label htmlFor="cbs-mode">Payment mode *</Label><Select value={values.payment_mode} onValueChange={v => {
                form.setValue('payment_mode', v as LorryHirePaymentInput['payment_mode']);
                setAccount(v === 'CASH' ? 'CASH' : '');
                form.setValue('bank_name', '');
                form.setValue('reference_no', '');
            }}><SelectTrigger id="cbs-mode"><SelectValue /></SelectTrigger><SelectContent>{['CASH','CHEQUE','NEFT','RTGS','UPI'].map(mode => <SelectItem key={mode} value={mode}>{mode}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-2"><Label htmlFor="cbs-paid-to">Paid to *</Label><Input id="cbs-paid-to" {...form.register('paid_to')} /></div>
            <div className="space-y-2"><Label htmlFor="cbs-reference">Reference / UTR {values.payment_mode !== 'CASH' ? '*' : '(optional)'}</Label><Input id="cbs-reference" {...form.register('reference_no')} /></div>
            <div className="space-y-2"><Label htmlFor="cbs-bank">Bank {values.payment_mode !== 'CASH' ? '*' : '(optional)'}</Label><Select value={account} disabled={loading || values.payment_mode === 'CASH'} onValueChange={(id) => {
                setAccount(id);
                form.setValue('bank_name', banks.find((b) => b.id === id)?.bank_name || '', { shouldValidate: true });
            }}><SelectTrigger id="cbs-bank"><SelectValue placeholder="Select branch bank account" /></SelectTrigger>
                <SelectContent><SelectItem value="CASH">Cash in hand</SelectItem>{banks.map((b) => <SelectItem key={b.id} value={b.id}>{bankLabel(b)}</SelectItem>)}</SelectContent>
            </Select></div>
            <div className="space-y-2 sm:col-span-2"><Label htmlFor="cbs-description">Payment description *</Label><Input id="cbs-description" {...form.register('narration')} /></div>
        </div>
        {paymentType === 'BALANCE' && <div className="grid gap-5 md:grid-cols-2">{([{ name: 'addition_items', title: 'Additions', field: additions }, { name: 'deduction_items', title: 'Deductions', field: deductions }] as const).map(group => <div key={group.name} className="space-y-3">
            <div className="flex items-center justify-between gap-2"><h3 className="font-medium">{group.title} (optional)</h3><Button type="button" variant="outline" size="sm" disabled={group.field.fields.length >= 30} onClick={() => group.field.append({ label: '', amount: 0 })}>Add item</Button></div>
            {group.field.fields.map((field, index) => <div key={field.id} className="flex flex-wrap gap-2">
                <Input className="min-w-32 flex-1" aria-label={`${group.title} description ${index + 1}`} placeholder="Description *" {...form.register(`${group.name}.${index}.label`)} />
                <Input className="w-28" aria-label={`${group.title} amount ${index + 1}`} type="number" min="1" step="1" placeholder="Amount *" {...form.register(`${group.name}.${index}.amount`, { valueAsNumber: true })} />
                <Button type="button" variant="ghost" onClick={() => group.field.remove(index)} aria-label={`Remove ${group.title.toLowerCase()} item ${index + 1}`}>Remove</Button>
            </div>)}
        </div>)}</div>}
        <div aria-live="polite" className="flex flex-wrap gap-x-8 gap-y-3 rounded-md bg-muted p-4 text-sm">
            <div>Amount applied<div className="font-semibold">{money(amount)}</div></div>{paymentType === 'BALANCE' && <><div>Additions<div className="font-semibold">+ {money(addition)}</div></div><div>Deductions<div className="font-semibold">− {money(deduction)}</div></div></>}<div>Final payment<div className="text-lg font-bold">{money(net)}</div></div><div>Balance after payment<div className="font-semibold">{money(roundMoney(challan.remaining - amount))}</div></div>
        </div>
        {paymentType === 'BALANCE' && <p className="text-xs text-muted-foreground">Final payment = balance amount + additions − deductions. For extra payments after clearing the hire balance, leave the balance amount at zero and enter the additions and reasons.</p>}
        {Object.keys(form.formState.errors).length > 0 && <p role="alert" className="text-sm text-destructive">{Object.values(form.formState.errors).map(e => e.message).filter(Boolean).join('. ') || 'Each adjustment requires a description and a positive amount.'}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
            {onCancel && <Button type="button" variant="outline" disabled={form.formState.isSubmitting} onClick={onCancel}>Cancel</Button>}
            <Button disabled={form.formState.isSubmitting || net <= 0 || loading || !cbs || !account} type="submit">{form.formState.isSubmitting ? 'Saving…' : `Record ${paymentType === 'ADVANCE' ? 'advance' : 'balance'} payment`}</Button>
        </div>
    </form>;
}
