'use client';

import { BankAccounts, bankLabel, type BankAccount } from './BankAccounts';
import { useRef, useCallback, useEffect, useMemo, useState } from 'react';
import { formatMoney, roundMoney } from '@/lib/money';
import { toast } from 'sonner';
import { ArrowDownLeft, ArrowUpRight, Download, LockKeyhole, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import type { CbsEntryInput } from '@/lib/schemas/cbs.schema';

type Statement = {
    id: string; branch_code: string; statement_date: string; sequence_no: number;
    status: 'OPEN' | 'CLOSED'; opening_cash: number; opening_bank: number;
    bank_openings: Record<string, number> | null;
    closing_cash: number | null; closing_bank: number | null; closed_at: string | null;
};
type Entry = CbsEntryInput & { id: string; created_at: string };
type Source = { displayName?: string; id: string; type: NonNullable<CbsEntryInput['source_type']>; ref: string; label: string;
    amount: number; details: string; payment_mode?: string; bank_name?: string; bank_reference?: string };
type Data = { accounts: BankAccount[]; statements: Statement[]; selected: Statement | null; entries: Entry[];
    branches: { code: string; name: string }[]; can_post: boolean };
const emptyData: Data = { accounts: [], statements: [], selected: null, entries: [], branches: [], can_post: false };
const categories: Record<CbsEntryInput['category'], string> = {
    FREIGHT: 'Freight', LORRY_HIRE: 'Lorry hire', OFFICE_EXPENSE: 'Office expenses', TRANSFER: 'Transfers', OTHER: 'Other',
};
const sourceLabels = { CN: 'CN', BILL: 'CN bill', BROKER_BILL: 'Challan bill', CHALLAN: 'Challan', PARTY_RECEIPT: 'Party receipt', LORRY_PAYMENT: 'Lorry hire voucher', BROKER_PAYMENT: 'Broker payment voucher' };
const toPaisePrecision = (value: number) => Math.round(value * 100) / 100;
const money = (value: number | string | null | undefined) => `₹${formatMoney(value)}`;

// Keep the typed value until blur so pasted and keyboard-entered paise round identically.
function RupeeInput({ value, onAmount, ...props }: {
    value: string | number; onAmount: (amount: string) => void;
    className?: string; min?: number; disabled?: boolean; required?: boolean; 'aria-label'?: string;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    return <Input {...props} type="number" step="any" inputMode="decimal"
        value={draft ?? (value === '' ? '' : roundMoney(Number(value)))}
        onChange={event => {
            const raw = event.target.value;
            setDraft(raw);
            onAmount(raw === '' ? '' : String(roundMoney(Number(raw))));
        }}
        onBlur={() => setDraft(null)} />;
}

function accountBalances(statement: Statement, entries: Entry[], id: string) {
    const opening = id === 'CASH' ? Number(statement.opening_cash)
        : statement.bank_openings || !Number(statement.opening_bank) ? Number(statement.bank_openings?.[id] ?? 0) : null;
    let received = 0, paid = 0;
    for (const row of entries) {
        if (id === 'CASH' ? row.channel !== 'CASH' : row.channel !== 'BANK' || row.bank_account_id !== id) continue;
        if (row.direction === 'RECEIPT') received += Math.round(Number(row.amount) * 100);
        else paid += Math.round(Number(row.amount) * 100);
    }
    return { opening, received: received / 100, paid: paid / 100,
        closing: opening === null ? null : toPaisePrecision(opening + (received - paid) / 100) };
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const displayDate = (date: string) => date ? date.split('-').reverse().join('/') : '—';
const blankEntry = (statement: Statement): CbsEntryInput => ({
    statement_id: statement.id, entry_date: statement.statement_date, direction: 'RECEIPT', channel: 'CASH', category: 'FREIGHT',
    particulars: '', doc_ref: '', account_code: '', cost_code: '', source_type: null, source_id: null,
    base_amount: 0, addition_items: [], deduction_items: [], amount: 0,
    bank_account_id: null, bank_name: '', bank_reference: '',
});

export default function CbsPage() {
    const [data, setData] = useState<Data>(emptyData);
    const [branch, setBranch] = useState('');
    const [statementId, setStatementId] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const [tab, setTab] = useState('cbs');
    const [entryDialog, setEntryDialog] = useState(false);
    const [editing, setEditing] = useState<Entry | null>(null);
    const [openDialog, setOpenDialog] = useState(false);
    const [closeDialog, setCloseDialog] = useState(false);
    const [busy, setBusy] = useState(false);
    const [date, setDate] = useState(today());
    const [initialCash, setInitialCash] = useState('0');
    const [initialBank, setInitialBank] = useState('0');

    const latest = useRef(0);
    const accounts = (data.accounts || []).filter(a => a.branch_code === branch);
    const onAdded = (account: BankAccount) => {
        setData(old => ({ ...old, accounts: [...old.accounts, account] }));
        toast.success('Bank account added');
    };
    const load = useCallback(async () => {
        const requestId = ++latest.current;
        setLoading(true); setError('');
        try {
            const params = new URLSearchParams();
            if (branch) params.set('branch', branch);
            if (statementId) params.set('statement', statementId);
            const response = await fetch(`/api/cbs?${params}`, { cache: 'no-store' });
            const json = await response.json();
            if (!response.ok) throw new Error(json.error || 'Could not load CBS');
            if (requestId !== latest.current) return;
            setData(json);
            if (!branch && json.selected?.branch_code) setBranch(json.selected.branch_code);
            else if (!branch && json.branches?.[0]?.code) setBranch(json.branches[0].code);
        } catch (cause) { if (requestId !== latest.current) return; setError(cause instanceof Error ? cause.message : 'Could not load CBS'); }
        finally { if (requestId === latest.current) setLoading(false); }
    }, [branch, statementId]);
    useEffect(() => { void load(); }, [load]);

    const statement = data.selected;
    const totals = useMemo(() => {
        const total = { cashIn: 0, cashOut: 0, bankIn: 0, bankOut: 0, nonCashIn: 0, nonCashOut: 0 };
        data.entries.forEach((entry) => {
            const key = entry.channel === 'CASH' ? (entry.direction === 'RECEIPT' ? 'cashIn' : 'cashOut')
                : entry.channel === 'BANK' ? (entry.direction === 'RECEIPT' ? 'bankIn' : 'bankOut')
                    : entry.direction === 'RECEIPT' ? 'nonCashIn' : 'nonCashOut';
            total[key] = toPaisePrecision(total[key] + Number(entry.amount));
        });
        return total;
    }, [data.entries]);
    const closingCash = statement?.status === 'CLOSED' ? Number(statement.closing_cash) : toPaisePrecision(Number(statement?.opening_cash || 0) + totals.cashIn - totals.cashOut);
    const closingBank = statement?.status === 'CLOSED' ? Number(statement.closing_bank) : toPaisePrecision(Number(statement?.opening_bank || 0) + totals.bankIn - totals.bankOut);
    const filtered = useMemo(() => data.entries.filter((entry) => {
        const q = search.trim().toLowerCase();
        return !q || `${entry.particulars} ${entry.doc_ref} ${entry.account_code} ${entry.cost_code} ${categories[entry.category]}`.toLowerCase().includes(q);
    }), [data.entries, search]);
    const grouped = Object.entries(categories).map(([key, label]) => ({ key, label, rows: filtered.filter((entry) => entry.category === key) })).filter((group) => group.rows.length);
    const canEdit = Boolean(data.can_post && statement?.status === 'OPEN');

    const mutate = async (body: unknown, success: string) => {
        setBusy(true);
        try {
            const response = await fetch('/api/cbs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const json = await response.json();
            if (!response.ok) throw new Error(json.error || 'CBS action failed');
            toast.success(success);
            if (body && typeof body === 'object' && 'action' in body && body.action === 'open') setStatementId(json.id);
            await load();
            return true;
        } catch (cause) { toast.error(cause instanceof Error ? cause.message : 'CBS action failed'); return false; }
        finally { setBusy(false); }
    };
    const accountDescription = (entry: Entry) => {
        const bank = accounts.find(a => a.id === entry.bank_account_id);
        return bank ? bankLabel(bank) : entry.bank_name;
    };
    const exportCsv = () => {
        if (!statement) return;
        const columns = ['Date','Category','Description','Document','Account code','Cost code','Bank account','Bank reference','Receipt cash','Receipt bank','Receipt non-cash','Payment cash','Payment bank','Payment non-cash'];
        const rows = data.entries.map((entry) => [entry.entry_date,categories[entry.category],entry.particulars,entry.doc_ref,entry.account_code,entry.cost_code,accountDescription(entry),entry.bank_reference,
            ...(['RECEIPT','PAYMENT'] as const).flatMap((direction) => (['CASH','BANK','NON_CASH'] as const).map((channel) =>
                entry.direction === direction && entry.channel === channel ? String(roundMoney(Number(entry.amount))) : ''))]);
        const csv = [columns, ...rows].map((row) => row.map((cell) => `"${String(cell).replaceAll('"','""')}"`).join(',')).join('\r\n');
        const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        link.download = `CBS-${statement.branch_code}-${statement.statement_date}.csv`; link.click(); URL.revokeObjectURL(link.href);
    };

    return <div className="space-y-5 p-4 md:p-6">
        {statement && <div className="flex flex-wrap items-center justify-end gap-2">
                <Badge variant={statement.status === 'CLOSED' ? 'secondary' : 'default'}>{statement.status === 'CLOSED' ? 'Closed' : 'Open'}</Badge>
                <Button variant="outline" size="sm" onClick={exportCsv}><Download className="mr-2 size-4" />Export CSV</Button>
                {canEdit && <Button size="sm" onClick={() => setCloseDialog(true)}><LockKeyhole className="mr-2 size-4" />Close CBS</Button>}
            </div>
        }
        <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-48 space-y-1"><Label>Branch</Label><Select value={branch} onValueChange={(value) => { setData(old => ({ ...emptyData, branches: old.branches })); setBranch(value); setStatementId(''); setInitialCash('0'); setInitialBank('0'); setLoading(true); }}>
                <SelectTrigger><SelectValue placeholder="Select branch" /></SelectTrigger><SelectContent>{data.branches.map((item) => <SelectItem key={item.code} value={item.code}>{item.code} · {item.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="min-w-48 space-y-1"><Label>Statement</Label><Select value={statement?.id || ''} onValueChange={setStatementId}>
                <SelectTrigger><SelectValue placeholder="No statement yet" /></SelectTrigger><SelectContent>{data.statements.map((item) => <SelectItem key={item.id} value={item.id}>#{item.sequence_no} · {displayDate(item.statement_date)} · {item.status.toLowerCase()}</SelectItem>)}</SelectContent></Select></div>
            {branch && !loading && !error && <BankAccounts key={branch} branch={branch} accounts={accounts} canAdd={data.can_post} onAdded={onAdded} />}
            {data.can_post && (!statement || statement.status === 'CLOSED' && statement.id === data.statements[0]?.id) && <Button variant="outline" onClick={() => { setDate(today()); setOpenDialog(true); }}><Plus className="mr-2 size-4" />New CBS</Button>}
        </div>
        {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
        {loading ? <p className="text-sm text-muted-foreground">Loading CBS…</p> : !statement ?
            <div className="border-t py-14 text-center text-sm text-muted-foreground">No CBS exists for this branch. Open the first statement to set its opening cash and bank balances.</div> : <>
            <div className="border-y py-4">
                <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2"><div><h2 className="font-semibold">{statement.branch_code} · Statement #{statement.sequence_no}</h2><p className="text-xs text-muted-foreground">CBS date {displayDate(statement.statement_date)}</p></div>
                    <p className="text-xs text-muted-foreground">{statement.status === 'CLOSED' ? 'This statement is locked. Corrections belong in a later CBS.' : 'Entries may be changed until CBS is closed.'}</p></div>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <BalanceBlock label="Opening cash" value={Number(statement.opening_cash)} />
                    <BalanceBlock label="Cash receipts / payments" value={`${money(totals.cashIn)} / ${money(totals.cashOut)}`} />
                    <BalanceBlock label="Closing cash" value={closingCash} strong />
                    <BalanceBlock label="Opening bank" value={Number(statement.opening_bank)} />
                    <BalanceBlock label="Bank receipts / payments" value={`${money(totals.bankIn)} / ${money(totals.bankOut)}`} />
                    <BalanceBlock label="Closing bank" value={closingBank} strong />
                    <BalanceBlock label="Non-cash receipts / payments" value={`${money(totals.nonCashIn)} / ${money(totals.nonCashOut)}`} />
                    <BalanceBlock label="Entries" value={data.entries.length} />
                </div>
            </div>
            <BankBalances key={statement.id} accounts={accounts} statement={statement} entries={data.entries}
                canEdit={canEdit} busy={busy} save={amounts => mutate({ action: 'allocate_bank', statement_id: statement.id, amounts }, 'Opening balances saved')} />
            <Tabs value={tab} onValueChange={setTab}>
                <div className="flex flex-wrap items-center justify-between gap-3"><TabsList><TabsTrigger value="cbs">CBS</TabsTrigger><TabsTrigger value="bank">Bank details</TabsTrigger></TabsList>
                    <div className="flex items-center gap-2"><div className="relative"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" /><Input className="w-56 pl-9" aria-label="Search CBS rows" placeholder="Search entries" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
                        {canEdit && <Button onClick={() => { setEditing(null); setEntryDialog(true); }}><Plus className="mr-2 size-4" />Add entry</Button>}</div></div>
                <TabsContent value="cbs" className="mt-3 overflow-x-auto rounded-md border"><table className="w-full min-w-[1200px] border-collapse text-xs sm:text-sm"><thead className="bg-muted/60 text-left"><tr className="border-b"><th rowSpan={2} className="px-3 py-3">#</th><th rowSpan={2} className="min-w-64 px-3">Description</th><th rowSpan={2} className="px-3">Document no.</th><th colSpan={2} className="border-l px-3 text-center">Accounting codes</th><th colSpan={3} className="border-l px-3 text-center">Receipt</th><th colSpan={3} className="border-l px-3 text-center">Payment</th><th rowSpan={2} className="px-3">Actions</th></tr><tr className="border-b"><th className="border-l px-3 py-2">Account</th><th className="px-3">Cost</th>{['Cash','Bank','Non-cash','Cash','Bank','Non-cash'].map((label, index) => <th key={`${label}-${index}`} className={`${index === 0 || index === 3 ? 'border-l ' : ''}px-3 text-right`}>{label}</th>)}</tr></thead>
                    <tbody>{grouped.length === 0 && <tr><td colSpan={12} className="px-4 py-10 text-center text-muted-foreground">No matching entries.</td></tr>}
                        {grouped.map((group) => <FragmentGroup key={group.key} label={group.label} rows={group.rows} all={data.entries} canEdit={canEdit} onEdit={(entry) => { setEditing(entry); setEntryDialog(true); }} onRemove={(entry) => { if (window.confirm(`Remove CBS entry “${entry.particulars}”?`)) void mutate({ action: 'remove', id: entry.id }, 'Entry removed'); }} />)}</tbody>
                    <tfoot><tr className="border-t-2 bg-muted/30 font-semibold"><td colSpan={5} className="px-3 py-3 text-right">Day total</td>{[totals.cashIn,totals.bankIn,totals.nonCashIn,totals.cashOut,totals.bankOut,totals.nonCashOut].map((value, index) => <td key={index} className="px-3 text-right">{money(value)}</td>)}<td /></tr></tfoot></table></TabsContent>
                <TabsContent value="bank" className="mt-3 overflow-x-auto rounded-md border"><table className="w-full min-w-[760px] text-sm"><thead className="bg-muted/60"><tr>{['Account code','Bank account','Reference / UTR','Deposit','Withdrawal'].map((label) => <th key={label} className="px-4 py-3 text-left">{label}</th>)}</tr></thead><tbody>{filtered.filter((entry) => entry.channel === 'BANK').map((entry) => <tr key={entry.id} className="border-t"><td className="px-4 py-3">{entry.account_code || '—'}</td><td className="px-4">{accountDescription(entry)}</td><td className="px-4">{entry.bank_reference}</td><td className="px-4">{entry.direction === 'RECEIPT' ? money(entry.amount) : '—'}</td><td className="px-4">{entry.direction === 'PAYMENT' ? money(entry.amount) : '—'}</td></tr>)}{filtered.every((entry) => entry.channel !== 'BANK') && <tr><td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">No bank movements.</td></tr>}</tbody><tfoot><tr className="border-t-2 font-semibold"><td colSpan={3} className="px-4 py-3 text-right">Total</td><td className="px-4">{money(totals.bankIn)}</td><td className="px-4">{money(totals.bankOut)}</td></tr></tfoot></table></TabsContent>
            </Tabs>
        </>}
        {statement && <EntryDialog entries={data.entries} accounts={accounts} onAdded={onAdded} key={`${editing?.id || 'new'}-${entryDialog}`} open={entryDialog} onOpenChange={setEntryDialog} statement={statement} entry={editing} busy={busy} onSave={async (entry) => { const ok = await mutate({ action: 'save', id: editing?.id, entry }, editing ? 'Entry updated' : 'Entry added'); if (ok) setEntryDialog(false); }} />}
        <Dialog open={openDialog} onOpenChange={setOpenDialog}><DialogContent><DialogHeader><DialogTitle>Open new CBS</DialogTitle><DialogDescription>{data.statements.length ? 'Opening balances will come from the previous closed CBS.' : 'Set the first opening balances for this branch.'}</DialogDescription></DialogHeader><div className="space-y-4"><div className="space-y-2"><Label>CBS date</Label><DatePicker className="w-full" value={date} onChange={setDate} disabled={busy} /></div>{!data.statements.length && <div className="grid grid-cols-2 gap-3"><div className="space-y-2"><Label>Opening cash</Label><RupeeInput min={0} value={initialCash} onAmount={setInitialCash} /></div><div className="space-y-2"><Label>Opening bank (all accounts)</Label><RupeeInput value={initialBank} onAmount={setInitialBank} /></div></div>}<Button disabled={busy || !date} onClick={async () => { const ok = await mutate({ action: 'open', branch_code: branch, statement_date: date, ...(!data.statements.length ? { opening_cash: Number(initialCash), opening_bank: Number(initialBank) } : {}) }, 'CBS opened'); if (ok) setOpenDialog(false); }}>Open CBS</Button></div></DialogContent></Dialog>
        <Dialog open={closeDialog} onOpenChange={setCloseDialog}><DialogContent><DialogHeader><DialogTitle>Close CBS #{statement?.sequence_no}</DialogTitle><DialogDescription>Closing locks every entry in this statement. The next CBS will open with these balances.</DialogDescription></DialogHeader><div className="grid grid-cols-2 gap-4 border-y py-4"><BalanceBlock label="Closing cash" value={closingCash} strong /><BalanceBlock label="Closing bank" value={closingBank} strong /></div><div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setCloseDialog(false)}>Keep open</Button><Button disabled={busy || closingCash < 0} onClick={async () => { if (!statement) return; const ok = await mutate({ action: 'close', statement_id: statement.id }, 'CBS closed'); if (ok) setCloseDialog(false); }}>Confirm close</Button></div></DialogContent></Dialog>
    </div>;
}

function BalanceBlock({ label, value, strong = false }: { label: string; value: number | string; strong?: boolean }) {
    return <div className="border-l-2 border-muted pl-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className={`mt-1 tabular-nums ${strong ? 'text-xl font-semibold' : 'font-medium'}`}>{typeof value === 'number' && label !== 'Entries' ? money(value) : value}</dd></div>;
}

function FragmentGroup({ label, rows, all, canEdit, onEdit, onRemove }: { label: string; rows: Entry[]; all: Entry[]; canEdit: boolean; onEdit: (entry: Entry) => void; onRemove: (entry: Entry) => void }) {
    return <><tr className="border-y bg-muted/25"><td colSpan={12} className="px-3 py-2 text-xs font-semibold uppercase tracking-wide">{label}</td></tr>{rows.map((entry) => <tr key={entry.id} className="border-b transition-colors hover:bg-muted/30"><td className="px-3 py-3 text-muted-foreground">{all.indexOf(entry) + 1}</td><td className="px-3"><div className="font-medium">{entry.particulars}</div><div className="mt-0.5 text-xs text-muted-foreground">{entry.source_type ? `${sourceLabels[entry.source_type]} · ` : ''}{displayDate(entry.entry_date)}{entry.addition_items?.length || entry.deduction_items?.length ? ` · Base ${money(entry.base_amount)}; +${entry.addition_items?.length || 0} / −${entry.deduction_items?.length || 0} adjustments` : ''}</div></td><td className="px-3">{entry.doc_ref || '—'}</td><td className="border-l px-3">{entry.account_code || '—'}</td><td className="px-3">{entry.cost_code || '—'}</td>{(['RECEIPT','PAYMENT'] as const).flatMap((direction) => (['CASH','BANK','NON_CASH'] as const).map((channel) => <td key={`${direction}-${channel}`} className={`px-3 text-right tabular-nums ${channel === 'CASH' ? 'border-l' : ''}`}>{entry.direction === direction && entry.channel === channel ? money(entry.amount) : '—'}</td>))}<td className="whitespace-nowrap px-2">{canEdit && <><Button aria-label="Edit entry" variant="ghost" size="icon" onClick={() => onEdit(entry)}><Pencil className="size-3.5" /></Button><Button aria-label="Remove entry" variant="ghost" size="icon" onClick={() => onRemove(entry)}><Trash2 className="size-3.5" /></Button></>}</td></tr>)}</>;
}

function EntryDialog({ entries, accounts, onAdded, open, onOpenChange, statement, entry, busy, onSave }: { entries: Entry[]; accounts: BankAccount[]; onAdded: (account: BankAccount) => void; open: boolean; onOpenChange: (open: boolean) => void; statement: Statement; entry: Entry | null; busy: boolean; onSave: (value: CbsEntryInput) => Promise<void> }) {
    const [form, setForm] = useState<CbsEntryInput>(entry || blankEntry(statement));
    const [chosen, setChosen] = useState(Boolean(entry));
    const set = <K extends keyof CbsEntryInput>(key: K, value: CbsEntryInput[K]) => setForm((old) => ({ ...old, [key]: value }));
    const clearDocument = (type: CbsEntryInput['source_type']) => {
        if (form.source_id) setChosen(false);
        setForm(old => ({
            ...old,
            ...(old.source_id ? {
                particulars: '', base_amount: 0, amount: 0, addition_items: [], deduction_items: [],
                bank_account_id: null, bank_reference: '', bank_name: '', channel: 'CASH' as const,
            } : {}),
            source_type: type, source_id: null, doc_ref: '',
        }));
    };
    const selectedBank = accounts.find(a => a.id === form.bank_account_id);
    const additions = form.addition_items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const deductions = form.deduction_items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const finalAmount = toPaisePrecision(Number(form.base_amount || 0) + additions - deductions);
    const sourceLocked = form.source_type === 'PARTY_RECEIPT' || form.source_type === 'LORRY_PAYMENT' || form.source_type === 'BROKER_PAYMENT';
    const lockedMode = sourceLocked && Boolean(form.source_id);
    const destination = !chosen ? '' : form.channel === 'BANK' ? selectedBank?.id || '' : form.channel;
    const after = destination && destination !== 'NON_CASH'
        ? accountBalances(statement, entries.filter(row => row.id !== entry?.id), destination).closing : null;
    const receiving = form.direction === 'RECEIPT';
    const chooseAccount = (id: string) => {
        const channel = id === 'CASH' || id === 'NON_CASH' ? id : 'BANK';
        setChosen(true);
        setForm(old => ({ ...old, channel, bank_account_id: channel === 'BANK' ? id : null,
            bank_reference: channel === 'BANK' && (lockedMode || !old.bank_account_id) ? old.bank_reference : '',
            bank_name: lockedMode ? old.bank_name : '' }));
    };
    return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>{entry ? 'Edit CBS entry' : 'Add CBS entry'}</DialogTitle><DialogDescription>Enter the amount received or paid. Select a bill, CN or challan to fill in the details automatically.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (!destination) return; void onSave({ ...form, bank_account_id: form.channel === "BANK" ? form.bank_account_id : null, amount: finalAmount }); }}>
            <div className="grid gap-3 min-[380px]:grid-cols-2 md:grid-cols-3">
                <div className="min-w-0 space-y-2"><Label>Entry type</Label><Select value={form.direction} disabled={Boolean(form.source_id)} onValueChange={(value) => set('direction', value as CbsEntryInput['direction'])}><SelectTrigger className="w-full [&>span]:truncate"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="RECEIPT">Received (+)</SelectItem><SelectItem value="PAYMENT">Paid (−)</SelectItem></SelectContent></Select></div>
                <div className="min-w-0 space-y-2"><Label>Purpose</Label><Select value={form.category} onValueChange={(value) => set('category', value as CbsEntryInput['category'])}><SelectTrigger className="w-full [&>span]:truncate"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(categories).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent></Select></div>
                <div className="min-w-0 space-y-2"><Label>Link to document</Label><Select value={form.source_type || 'MANUAL'} onValueChange={value => clearDocument(value === 'MANUAL' ? null : value as Source['type'])}><SelectTrigger className="w-full [&>span]:truncate"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="MANUAL">Manual entry</SelectItem>{Object.entries(sourceLabels).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent></Select></div>
            </div>
            {form.source_type && <DocumentPicker key={form.source_type} type={form.source_type}
                branch={statement.branch_code} selected={form.source_id ? form.doc_ref : ''}
                onClear={() => clearDocument(form.source_type)}
                onSelect={source => { if (form.source_id) clearDocument(source.type); if (source.payment_mode) setChosen(true); setForm((old) => ({ ...old, source_id: source.id, doc_ref: source.ref,
                particulars: source.label, base_amount: sourceLocked ? source.amount : roundMoney(source.amount), amount: source.amount,
                category: source.type === 'CHALLAN' || source.type === 'BROKER_BILL' || source.type === 'LORRY_PAYMENT' || source.type === 'BROKER_PAYMENT' ? 'LORRY_HIRE' : 'FREIGHT',
                direction: source.type === 'CHALLAN' || source.type === 'BROKER_BILL' || source.type === 'LORRY_PAYMENT' || source.type === 'BROKER_PAYMENT' ? 'PAYMENT' : 'RECEIPT',
                channel: source.payment_mode === 'CASH' ? 'CASH' : source.payment_mode === 'ADJUSTMENT' ? 'NON_CASH' : source.payment_mode ? 'BANK' : old.channel,
                addition_items: ['PARTY_RECEIPT','LORRY_PAYMENT','BROKER_PAYMENT'].includes(source.type) ? [] : old.addition_items,
                deduction_items: ['PARTY_RECEIPT','LORRY_PAYMENT','BROKER_PAYMENT'].includes(source.type) ? [] : old.deduction_items,
                bank_reference: source.payment_mode ? source.bank_reference || '' : old.bank_reference,
                bank_account_id: source.payment_mode ? null : old.bank_account_id, bank_name: source.bank_name || '' })); }} />}
            {form.source_id && <p className="text-xs text-muted-foreground">Linked document: {sourceLabels[form.source_type!]} · {form.doc_ref}. {['CN', 'BILL', 'BROKER_BILL', 'CHALLAN'].includes(form.source_type!) && 'Also record this payment or receipt in the relevant ledger.'}</p>}
            <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor="cbs-account">{receiving ? 'Receive money into' : 'Pay money from'} *</Label>
                    {(!lockedMode || form.channel === 'BANK') && <BankAccounts compact branch={statement.branch_code} accounts={accounts} canAdd
                        onAdded={account => { onAdded(account); chooseAccount(account.id); }} />}
                </div>
                <Select value={destination} disabled={lockedMode && form.channel !== 'BANK'} onValueChange={chooseAccount}>
                    <SelectTrigger id="cbs-account" className="w-full [&>span]:truncate">
                        <SelectValue placeholder={lockedMode ? 'Select a bank account' : 'Choose branch cash or a bank account'} />
                    </SelectTrigger>
                    <SelectContent>
                        {(!lockedMode || form.channel === 'CASH') && <SelectItem value="CASH">Cash in hand · {statement.branch_code}</SelectItem>}
                        {(!lockedMode || form.channel === 'BANK') && accounts.map(a =>
                            <SelectItem key={a.id} value={a.id}>{bankLabel(a)} · {a.ifsc}</SelectItem>)}
                        {(!lockedMode || form.channel === 'NON_CASH') && <SelectItem value="NON_CASH">Non-cash adjustment</SelectItem>}
                    </SelectContent>
                </Select>
                {lockedMode && form.bank_name && <p className="text-xs text-muted-foreground">Bank on voucher: {form.bank_name}</p>}
                {form.channel === 'BANK' && <Label className="grid gap-2">Cheque no., UTR or transaction ID *
                    <Input value={form.bank_reference} onChange={event => set('bank_reference', event.target.value)} required />
                </Label>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-2 sm:col-span-2"><Label>What is this entry for? *</Label><Input placeholder={form.direction === 'RECEIPT' ? 'e.g. Freight received from Sharma Traders' : 'e.g. Tea and lunch for office staff'} value={form.particulars} onChange={(event) => set('particulars', event.target.value)} required /></div><div className="space-y-2"><Label>Document no. (optional)</Label><Input placeholder="Bill, CN, challan or voucher no." value={form.doc_ref} onChange={(event) => set('doc_ref', event.target.value)} /></div><div className="space-y-2"><Label>Amount (₹) *</Label><RupeeInput min={0} value={form.base_amount} disabled={sourceLocked && Boolean(form.source_id)} onAmount={value => set('base_amount', Number(value))} required /></div></div>
            <details open={Boolean(entry?.account_code || entry?.cost_code)} className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">Account and cost codes (optional)</summary>
                <p className="mt-2 text-xs text-muted-foreground">Use these only if your accounts team has given you codes. The account code identifies the ledger (e.g. freight income). The cost code identifies a specific charge (e.g. unloading). Leave both blank if unsure.</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2"><div className="space-y-2"><Label>Account code</Label><Input value={form.account_code} onChange={(event) => set('account_code', event.target.value)} /></div><div className="space-y-2"><Label>Cost code</Label><Input value={form.cost_code} onChange={(event) => set('cost_code', event.target.value)} /></div></div>
            </details>
            {!sourceLocked && <div className="grid gap-3 sm:grid-cols-2"><AdjustmentEditor title="Extra charges (+)" items={form.addition_items} onChange={(items) => set('addition_items', items)} /><AdjustmentEditor title="Deductions (−)" items={form.deduction_items} onChange={(items) => set('deduction_items', items)} /></div>}
            <div className="flex flex-wrap items-center justify-between gap-2 border-y py-3"><div className="flex items-center gap-2 text-sm">{form.direction === 'RECEIPT' ? <ArrowDownLeft className="size-4" /> : <ArrowUpRight className="size-4" />}{form.direction === 'RECEIPT' ? 'Total received' : 'Total paid'}</div><span className="text-xl font-semibold tabular-nums">{money(finalAmount)}</span></div>
            {destination && <p className="text-sm" aria-live="polite">
                {destination === 'NON_CASH' ? 'Cash and bank balances stay the same.' :
                    <>{selectedBank ? bankLabel(selectedBank) : 'Cash in hand'} · {receiving ? 'Add' : 'Deduct'} {money(finalAmount)}
                        {after !== null ? <> · Balance after saving <strong>{money(after + (receiving ? finalAmount : -finalAmount))}</strong></>
                            : ' · Set opening balances on the CBS page to see the account balance.'}</>}
            </p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={busy || !destination || finalAmount <= 0 || Boolean(form.source_type && !form.source_id)}>{busy ? 'Saving…' : entry ? 'Save changes' : 'Add to CBS'}</Button></div>
        </form></DialogContent></Dialog>;
}

function AdjustmentEditor({ title, items, onChange }: { title: string; items: { label: string; amount: number }[]; onChange: (items: { label: string; amount: number }[]) => void }) {
    return <div className="space-y-2"><div className="flex items-center justify-between"><Label>{title}</Label><Button type="button" size="sm" variant="ghost" disabled={items.length >= 30} onClick={() => onChange([...items, { label: '', amount: 0 }])}><Plus className="mr-1 size-3" />Add</Button></div>{items.map((item, index) => <div key={index} className="flex gap-1"><Input aria-label={`${title} description ${index + 1}`} placeholder="Reason" value={item.label} onChange={(event) => onChange(items.map((value, at) => at === index ? { ...value, label: event.target.value } : value))} required /><RupeeInput aria-label={`${title} amount ${index + 1}`} className="w-28" min={0.51} value={item.amount} onAmount={amount => onChange(items.map((value, at) => at === index ? { ...value, amount: Number(amount) } : value))} required /><Button type="button" size="icon" variant="ghost" aria-label={`Remove ${title.toLowerCase()}`} onClick={() => onChange(items.filter((_, at) => at !== index))}><Trash2 className="size-3" /></Button></div>)}</div>;
}

function BankBalances({ accounts, statement, entries, canEdit, busy, save }: {
    accounts: BankAccount[]; statement: Statement; entries: Entry[]; canEdit: boolean; busy: boolean;
    save: (amounts: Record<string, number>) => Promise<boolean>;
}) {
    const [values, setValues] = useState<Record<string, string>>({});
    const [editing, setEditing] = useState(false);
    const pending = !statement.bank_openings && Number(statement.opening_bank) !== 0;
    const amounts = Object.fromEntries(accounts.map(a => [a.id, Number(values[a.id] || 0)]));
    const remaining = toPaisePrecision(Number(statement.opening_bank) - Object.values(amounts).reduce((sum, n) => sum + n, 0));
    if (!accounts.length) return pending && canEdit
        ? <p className="text-sm text-muted-foreground">Add your branch accounts under Bank accounts to split the opening balance of {money(statement.opening_bank)}.</p> : null;
    return <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Bank balances</h3>
            {pending && canEdit && <Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>
                {editing ? 'Cancel' : 'Set opening balances'}
            </Button>}
        </div>
        {pending && !editing && <p className="text-sm text-muted-foreground">Opening balance of {money(statement.opening_bank)} has not been split between accounts.</p>}
        {pending && editing && <form className="space-y-3 rounded-md border p-4" onSubmit={async event => {
            event.preventDefault();
            if (!remaining && await save(amounts)) setEditing(false);
        }}>
            <p className="text-sm">Split {money(statement.opening_bank)} across these accounts. Check the amounts carefully. Saving locks this split and keeps the branch total unchanged.</p>
            {accounts.map(a => <Label key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                {bankLabel(a)} · {a.ifsc}
                <RupeeInput className="w-44" required value={values[a.id] ?? ''}
                    onAmount={amount => setValues({ ...values, [a.id]: amount })} />
            </Label>)}
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>Remaining {money(remaining)}</span>
                <Button disabled={busy || remaining !== 0}>Save opening balances</Button>
            </div>
        </form>}
        <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[640px] text-right text-sm tabular-nums">
                <thead className="bg-muted/60"><tr>{['Bank account','Opening','Received','Paid','Closing'].map(label =>
                    <th key={label} className="px-3 py-2 first:text-left">{label}</th>)}</tr></thead>
                <tbody>{accounts.map(a => {
                    const row = accountBalances(statement, entries, a.id);
                    return <tr key={a.id} className="border-t">
                        <td className="px-3 py-2 text-left">{bankLabel(a)} · {a.ifsc}</td>
                        {[row.opening, row.received, row.paid, row.closing].map((n, i) =>
                            <td key={i} className="px-3 py-2 last:font-semibold">{n === null ? '—' : money(n)}</td>)}
                    </tr>;
                })}</tbody>
            </table>
        </div>
    </section>;
}

function DocumentPicker({ type, branch, selected, onClear, onSelect }: {
    type: Source['type']; branch: string; selected: string; onClear: () => void; onSelect: (source: Source) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const [query, setQuery] = useState('');
    const [offset, setOffset] = useState(0);
    const [items, setItems] = useState<Source[]>([]);
    const [more, setMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [active, setActive] = useState(-1);
    const list = useRef<HTMLDivElement>(null);
    const label = sourceLabels[type];
    const show = (text: string) => {
        setExpanded(true);
        setQuery(text);
        setOffset(0);
        setActive(-1);
        setItems([]);
        setMore(false);
        setLoading(true);
        setError('');
    };
    useEffect(() => {
        if (!expanded) return;
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            try {
                const params = new URLSearchParams({ branch, type, search: query, offset: String(offset) });
                const response = await fetch('/api/cbs/sources?' + params, { signal: controller.signal, cache: 'no-store' });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || 'Search failed');
                if (controller.signal.aborted) return;
                setItems(old => offset ? [...old, ...result.items] : result.items);
                setMore(result.more);
            } catch (cause) {
                if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Search failed');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }, query && !offset ? 200 : 0);
        return () => { window.clearTimeout(timer); controller.abort(); };
    }, [expanded, branch, type, query, offset]);
    useEffect(() => {
        if (active >= 0) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
    }, [active]);
    const choose = (item: Source) => {
        setExpanded(false);
        setQuery('');
        onSelect(item);
    };
    return <div className="relative space-y-2" onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false);
    }}>
        <Label htmlFor="cbs-find">Find {label}</Label>
        <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <Input id="cbs-find" role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={expanded}
                aria-controls="cbs-results" aria-activedescendant={expanded && active >= 0 ? 'cbs-result-' + active : undefined}
                className="pl-9" placeholder="Search by number or name" maxLength={200}
                value={expanded ? query : selected || query}
                onFocus={() => { if (!expanded) show(''); }}
                onClick={() => { if (!expanded) show(''); }}
                onChange={e => { onClear(); show(e.target.value); }}
                onKeyDown={e => {
                    if (e.key === 'Escape' && expanded) {
                        e.preventDefault(); e.stopPropagation(); setExpanded(false);
                    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        if (!expanded) show('');
                        else if (items.length) setActive(i => e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1));
                    } else if (e.key === 'Enter') {
                        e.preventDefault();
                        if (expanded && items[active]) choose(items[active]);
                        else if (expanded && items.length === 1) choose(items[0]);
                    }
                }} />
        </div>
        {expanded && <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-56 overflow-y-auto overscroll-contain rounded-md border bg-popover text-popover-foreground shadow-md">
            <div id="cbs-results" role="listbox" ref={list} aria-label={label}>
                {items.map((item, index) => <button key={item.id} id={'cbs-result-' + index} type="button" role="option"
                    aria-selected={active === index} tabIndex={-1} onMouseDown={e => e.preventDefault()}
                    onClick={() => choose(item)}
                    className="flex w-full items-start justify-between gap-3 border-b px-3 py-2 text-left text-sm hover:bg-muted aria-selected:bg-muted">
                    <span className="min-w-0 break-words">
                        <span className="font-medium">{type === 'CN' && item.displayName ? item.ref + ' · ' + item.displayName : item.label}</span>
                        {type !== 'CN' && item.displayName && <span className="block text-xs">{item.displayName}</span>}
                        <span className="block text-xs text-muted-foreground">{item.details}</span>
                    </span>
                    <span className="whitespace-nowrap font-medium tabular-nums">{money(item.amount)}</span>
                </button>)}
            </div>
            {loading ? <p role="status" className="p-3 text-sm">Searching…</p>
                : error ? <p role="alert" className="p-3 text-sm text-destructive">{error}</p>
                : !items.length ? <p role="status" className="p-3 text-sm">No matching records for {branch.trim()}.</p>
                : more && <Button type="button" variant="ghost" className="w-full" onMouseDown={e => e.preventDefault()}
                    onClick={() => { setLoading(true); setOffset(offset + 20); }}>Show more</Button>}
        </div>}
    </div>;
}
