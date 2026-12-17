'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Download, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogDescription } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney, roundMoney } from '@/lib/money';
import { numberToWords } from '@/lib/utils';
import { BankAccounts, bankLabel, type BankAccount } from './BankAccounts';
import { DocumentPicker } from './DocumentPicker';
import type { Statement } from './CbsWorkspace';

export const charges = {
    basic: 'Basic freight',
    loading: 'Loading',
    unloading: 'Unloading',
    retention: 'Retention',
    extraKm: 'Extra km',
    collection: 'Door collection',
    delivery: 'Door delivery',
    traffic: 'Traffic challan',
    other: 'Other charges',
};
type Kind = 'CN' | 'BILL';
export type Line = {
    id: string;
    ref: string;
    date: string;
    party: string;
    code: string;
    gst: string;
    phone: string;
    charges: Record<string, number>;
    total: number;
    due: number;
    previous?: number;
    expected?: number;
    received: number;
    kind?: Kind;
    amounts?: Record<string, number>;
    covered: string[];
    billed: string | null;
};
type Receipt = {
    id: string;
    mr_no: number;
    branch_code: string;
    receipt_date: string;
    kind: Kind | 'MIXED';
    documents: Line[];
    amount: number;
    on_account: boolean;
    bank_account_id: string | null;
    bank_reference: string;
    created_at: string;
    cbs_statements: { status: string; sequence_no: number };
};
type Props = {
    branch: string;
    statement: Statement | null;
    canEdit: boolean;
    accounts: BankAccount[];
    onAdded: (bank: BankAccount) => void;
};
const date = (d: string) => d?.split('-').reverse().join('/') || '—';
const rs = (v: number) => '₹' + formatMoney(v);
const filters = { mr: '', from: '', to: '', kind: 'all', party: '' };
const same = (s: string, q: string) => s.toLowerCase().includes(q.trim().toLowerCase());
const columns = [
    'Branch',
    'MR No.',
    'Date',
    'Against',
    'Party code',
    'Party name',
    'CN / Bill No.',
    'Mode',
    'Amount',
    'CBS',
];
function cells(r: Receipt) {
    const first = r.documents[0];
    return [
        r.branch_code,
        'MR-' + r.mr_no,
        date(r.receipt_date),
        r.kind,
        first.code || '—',
        first.party,
        r.documents.map((d) => d.ref).join(', '),
        r.on_account ? 'On account' : r.bank_account_id ? 'Bank' : 'Cash',
        r.amount,
        r.cbs_statements.status,
    ];
}
function exportList(rows: Receipt[]) {
    const csv = [columns, ...rows.map(cells)]
        .map((row) =>
            row
                .map(
                    (value) =>
                        '"' +
                        String(value ?? '')
                            .replace(/^([=+@-])/, "'$1")
                            .replaceAll('"', '""') +
                        '"',
                )
                .join(','),
        )
        .join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'money-receipts.csv';
    a.click();
    URL.revokeObjectURL(a.href);
}
const receiptPath = (branch: string, create = false) =>
    '/dashboard/cbs/entry/receipts' + (create ? '/new' : '') + '?branch=' + encodeURIComponent(branch);

export function MoneyReceipts({ page, ...props }: Props & { page: 'new' | 'list' }) {
    const router = useRouter();
    if (page === 'list') return <ReceiptList {...props} />;
    const list = receiptPath(props.branch);
    if (!props.canEdit || !props.statement)
        return (
            <Button variant="outline" asChild>
                <Link href={list}>Back to list</Link>
            </Button>
        );
    return <ReceiptForm {...props} record={null} close={() => router.replace(list)} />;
}

function ReceiptList(props: Props) {
    const { branch, canEdit } = props;
    const [rows, setRows] = useState<Receipt[]>([]);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [draft, setDraft] = useState(filters);
    const [applied, setApplied] = useState(filters);
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(0);
    const [show, setShow] = useState<Receipt | null>(null);
    useEffect(() => {
        const ac = new AbortController();
        fetch('/api/cbs/receipts?' + new URLSearchParams({ branch }), { signal: ac.signal })
            .then(async (res) => {
                const data = await res.json();
                if (!res.ok) throw Error(data.error);
                setRows(data);
            })
            .catch((e) => {
                if (!ac.signal.aborted) setError(e.message);
            })
            .finally(() => {
                if (!ac.signal.aborted) setLoading(false);
            });
        return () => ac.abort();
    }, [branch]);
    const results = rows.filter(
        (r) =>
            (!applied.from || r.receipt_date >= applied.from) &&
            (!applied.to || r.receipt_date <= applied.to) &&
            (applied.kind === 'all' || r.kind === applied.kind) &&
            same('MR-' + r.mr_no, applied.mr) &&
            same([r.documents[0].code, r.documents[0].party].join(' '), applied.party) &&
            same([...cells(r), r.bank_reference].join(' '), query),
    );
    return (
        <>
            <form
                className="grid items-end gap-2 rounded-md border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4"
                onSubmit={(e) => {
                    e.preventDefault();
                    setApplied(draft);
                    setPage(0);
                }}
            >
                <Label className="grid gap-1">
                    MR number
                    <Input
                        placeholder="MR No."
                        value={draft.mr}
                        onChange={(e) => setDraft({ ...draft, mr: e.target.value })}
                    />
                </Label>
                <div className="grid gap-1">
                    <Label>From</Label>
                    <DatePicker
                        className="w-full"
                        value={draft.from}
                        onChange={(from) => setDraft({ ...draft, from })}
                    />
                </div>
                <div className="grid gap-1">
                    <Label>To</Label>
                    <DatePicker
                        className="w-full"
                        value={draft.to}
                        onChange={(to) => setDraft({ ...draft, to })}
                    />
                </div>
                <div className="grid gap-1">
                    <Label>Receipt against</Label>
                    <Select value={draft.kind} onValueChange={(kind) => setDraft({ ...draft, kind })}>
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All types</SelectItem>
                            <SelectItem value="MIXED">CNs and bills</SelectItem>
                            <SelectItem value="CN">CN</SelectItem>
                            <SelectItem value="BILL">Bill</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
                <Input
                    aria-label="Party code or name"
                    placeholder="Party code or name"
                    list="receipt-parties"
                    className="sm:col-span-2"
                    value={draft.party}
                    onChange={(e) => setDraft({ ...draft, party: e.target.value })}
                />
                <datalist id="receipt-parties">
                    {Array.from(new Set(rows.map((r) => r.documents[0].party))).map((p) => (
                        <option key={p} value={p} />
                    ))}
                </datalist>
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                    <Button variant="outline">
                        <Search />
                        Search
                    </Button>
                    {!canEdit || error || loading ? (
                        <Button type="button" disabled>
                            <Plus />
                            Add New MR
                        </Button>
                    ) : (
                        <Button asChild>
                            <Link href={receiptPath(branch, true)}>
                                <Plus />
                                Add New MR
                            </Link>
                        </Button>
                    )}
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                            setDraft(filters);
                            setApplied(filters);
                            setQuery('');
                            setPage(0);
                        }}
                    >
                        <RotateCcw />
                        Reset
                    </Button>
                </div>
            </form>
            {error && (
                <p role="alert" className="text-destructive">
                    {error}
                </p>
            )}
            <section className="rounded-md border bg-card">
                <div className="flex flex-wrap items-center gap-2 p-2">
                    <h2 className="mr-auto text-sm font-semibold">Money receipts · {results.length}</h2>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!results.length}
                        onClick={() => exportList(results)}
                    >
                        <Download />
                        CSV
                    </Button>
                    <Input
                        value={query}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            setPage(0);
                        }}
                        className="h-8 w-52"
                        placeholder="Search CN, bill or UTR…"
                        aria-label="Quick search"
                    />
                </div>
                <Table>
                    <TableHeader>
                        <TableRow>
                            {columns.map((c) => (
                                <TableHead key={c}>{c}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {results.slice(page * 10, page * 10 + 10).map((r) => (
                            <TableRow key={r.id}>
                                {cells(r).map((v, i) => (
                                    <TableCell key={i}>
                                        {i === 1 ? (
                                            <Button variant="link" className="h-6 p-0" onClick={() => setShow(r)}>
                                                {v}
                                            </Button>
                                        ) : i === 8 ? (
                                            rs(r.amount)
                                        ) : (
                                            v
                                        )}
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
                {!results.length && !error && (
                    <p className="p-6 text-center text-sm text-muted-foreground">
                        {loading ? 'Loading receipts…' : 'No matching receipts'}
                    </p>
                )}
                {results.length > 10 && (
                    <div className="flex items-center justify-end gap-2 p-2 text-xs">
                        <Button size="sm" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
                            Previous
                        </Button>
                        {page + 1} / {Math.ceil(results.length / 10)}
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={(page + 1) * 10 >= results.length}
                            onClick={() => setPage(page + 1)}
                        >
                            Next
                        </Button>
                    </div>
                )}
            </section>
            {show && <ReceiptForm {...props} record={show} close={() => setShow(null)} />}
        </>
    );
}

export function voucherId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    // Older browsers and LAN development over HTTP still support getRandomValues.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function ReceiptForm({
    branch,
    statement,
    accounts,
    onAdded,
    record,
    close,
}: Props & { record: Receipt | null; close: () => void }) {
    const [id] = useState(voucherId);
    const [kind, setKind] = useState<Kind>(record?.kind === 'BILL' ? 'BILL' : 'CN');
    const [lines, setLines] = useState<Line[]>(record?.documents || []);
    const [account, setAccount] = useState(record?.bank_account_id || (record ? 'CASH' : ''));
    const [reference, setReference] = useState(record?.bank_reference || '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const receiptStatement = record?.cbs_statements || statement;
    const party = lines[0];
    const [onAccount, setOnAccount] = useState(!!record?.on_account);
    const [advance, setAdvance] = useState<{ query: string; balance: number; error?: string }>();
    const query = onAccount && !record && statement && party?.code
        ? new URLSearchParams({ branch, statement: statement.id, party: party.code }).toString()
        : '';
    useEffect(() => {
        if (!query) return;
        const controller = new AbortController();
        async function checkBalance() {
            try {
                const res = await fetch('/api/cbs/receipts?' + query, { signal: controller.signal, cache: 'no-store' });
                const data = await res.json();
                if (!res.ok || !Number.isFinite(data.balance)) throw Error();
                if (!controller.signal.aborted) setAdvance({ query, balance: data.balance });
            } catch {
                if (!controller.signal.aborted) {
                    setAdvance({ query, balance: 0, error: 'Could not check the balance. Untick and try again.' });
                }
            }
        }
        void checkBalance();
        return () => controller.abort();
    }, [query]);
    const balance = advance?.query === query ? advance.balance : undefined;
    const bank = !onAccount && account && account !== 'CASH' ? account : null;
    const sum = (fn: (l: Line) => number) => lines.reduce((n, l) => n + Number(fn(l) || 0), 0);
    const received = sum((l) => l.received);
    const balanceError = !party ? 'Select a CN or bill to check the party balance.'
        : !party.code ? 'This document has no party code.'
        : balance === undefined ? ''
        : advance?.error || (balance <= 0 ? 'This party has no on-account balance.'
            : received > balance ? 'Amount exceeds the available on-account balance.'
                : lines.some((l) => l.received > l.due) ? 'Advance applied cannot exceed the document outstanding.' : '');
    const paymentInvalid = onAccount ? balance === undefined || !!balanceError : !account || (!!bank && !reference.trim());
    const invalid = lines.some((l) => !Number.isInteger(l.received) || l.received <= 0 ||
        l.received > 99999999 || Object.values(l.amounts || {}).some((v) => !Number.isInteger(v) || v < 0 || v > 99999999));

    function changeCharge(id: string, key: string, amount: number) {
        setError('');
        setLines((current) => current.map((line) => {
            if (line.id !== id) return line;
            const amounts = { ...line.amounts, [key]: amount };
            return { ...line, amounts, received: Object.values(amounts).reduce((n, v) => n + v, 0) };
        }));
    }
    async function add(source: string) {
        if (busy || record) return;
        setError('');
        setBusy(true);
        try {
            if (lines.some((x) => x.id === source)) throw Error('Document already selected');
            const res = await fetch('/api/cbs/receipts?' + new URLSearchParams({ branch, kind, id: source }));
            const doc = await res.json();
            if (!res.ok) throw Error(doc.error);
            if (party && (party.code || party.gst || party.party) !== (doc.code || doc.gst || doc.party))
                throw Error('Choose documents from the same party');
            setLines([...lines, { ...doc, kind, amounts: Object.fromEntries(Object.keys(charges).map((k) => [k, 0])), received: 0 }]);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Document unavailable');
        } finally {
            setBusy(false);
        }
    }
    async function save() {
        if (record || busy || !statement || invalid || !received || paymentInvalid) return;
        setBusy(true);
        setError('');
        try {
            const res = await fetch('/api/cbs/receipts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id,
                    statement: statement.id,
                    kind: new Set(lines.map((l) => l.kind)).size > 1 ? 'MIXED' : lines[0].kind,
                    lines: lines.map(({ id, kind, amounts, received, due }) => ({ id, kind, amounts, received, due })),
                    bank,
                    onAccount,
                    reference: onAccount ? '' : reference,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw Error(data.error);
            toast.success('MR-' + data.number + ' posted to CBS');
            close();
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not save receipt');
        } finally {
            setBusy(false);
        }
    }
    const group = 'min-w-0 rounded-md border p-3 space-y-2';
    const legend = 'px-1 text-xs font-semibold text-muted-foreground';
    const content = (
        <>
            <div className="grid gap-3 text-sm lg:grid-cols-[3fr_1fr]">
                <div className="min-w-0 space-y-2">
                    <fieldset className={group}>
                        <legend className={legend}>CBS posting details</legend>
                        <div className="grid gap-3 sm:grid-cols-3">
                            <div>
                                <Label>Receipt branch</Label>
                                {branch}
                            </div>
                            <div>
                                <Label>Receipt date</Label>
                                {date(record?.receipt_date || statement?.statement_date || '')}
                            </div>
                            <div>
                                <Label>MR number</Label>
                                {record ? 'MR-' + record.mr_no : 'Assigned on save'}
                            </div>
                        </div>
                    </fieldset>
                    <fieldset className={group}>
                        <legend className={legend}>Party details</legend>
                        <div className="grid items-end gap-3 sm:grid-cols-[150px_1fr]">
                            <div className="grid gap-2">
                                <Label>Receipt against</Label>
                                <Select
                                    disabled={!!record || busy}
                                    value={kind}
                                    onValueChange={(v) => {
                                        setKind(v as Kind);
                                        setError('');
                                    }}
                                >
                                    <SelectTrigger className="w-full">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="CN">CN</SelectItem>
                                        <SelectItem value="BILL">Bill</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            {!record && lines.length < 50 && (
                                <DocumentPicker
                                    key={kind}
                                    branch={branch}
                                    type={kind}
                                    selected=""
                                    onClear={() => setError('')}
                                    onSelect={(s) => void add(s.id)}
                                />
                            )}
                        </div>
                        {lines.length > 0 && (
                            <div className="space-y-1 text-xs text-muted-foreground">
                                {lines.map((l) => <p key={l.id}>{l.kind || record?.kind} {l.ref} · Document amount {rs(l.total)} · Previously settled {rs(l.previous === undefined ? l.total - l.due : l.previous)} · Recorded due {rs(l.due)}</p>)}
                            </div>
                        )}
                        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    <div className="grid gap-2 border-t pt-2 sm:grid-cols-[2fr_1fr_1fr_1.4fr]">
                            {[
                                ['Party name', party?.party],
                                ['Party code', party?.code],
                                ['Phone', party?.phone],
                                ['GSTIN', party?.gst],
                            ].map(([label, v]) => (
                                <div key={label} className="break-words">
                                    <Label>{label}</Label>
                                    {v || '—'}
                                </div>
                            ))}
                        </div>
                    </fieldset>
                    <fieldset className={group}>
                        <legend className={legend}>Transaction details</legend>
                        {!record && (
                            <Label className="flex items-center gap-2">
                                <Checkbox checked={onAccount} disabled={busy} onCheckedChange={(checked) => {
                                    setAdvance(undefined);
                                    setError('');
                                    setOnAccount(checked === true);
                                }} />
                                Use on-account balance
                            </Label>
                        )}
                        {onAccount ? (
                            <div aria-live="polite" className="space-y-1 text-sm">
                                {record ? <strong>Paid from on-account balance</strong> : (
                                    <>
                                        {balance !== undefined && !advance?.error && (
                                            <p>Available <strong>{rs(balance)}</strong>
                                                {!balanceError && <> · After payment <strong>{rs(balance - received)}</strong></>}
                                            </p>
                                        )}
                                        {balanceError ? <p role="alert" className="text-destructive">{balanceError}</p>
                                            : balance === undefined && <p>Checking balance…</p>}
                                    </>
                                )}
                                <p className="text-xs text-muted-foreground">This payment uses an earlier advance. Cash and bank balances stay unchanged.</p>
                            </div>
                        ) : (
                            <div className="grid items-end gap-3 sm:grid-cols-2">
                                <div className="min-w-0 space-y-1">
                                    <div className="flex items-center justify-between">
                                        <Label>Credit to CBS (+)</Label>
                                        {!record && (
                                            <BankAccounts
                                                compact
                                                branch={branch}
                                                accounts={accounts}
                                                canAdd
                                                onAdded={(a) => {
                                                    onAdded(a);
                                                    setAccount(a.id);
                                                }}
                                            />
                                        )}
                                    </div>
                                    <Select
                                        disabled={!!record || busy}
                                        value={account}
                                        onValueChange={(v) => {
                                            setAccount(v);
                                            setReference('');
                                        }}
                                    >
                                        <SelectTrigger className="w-full">
                                            <SelectValue placeholder="Choose cash or bank" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="CASH">Cash in hand · {branch}</SelectItem>
                                            {accounts.map((a) => (
                                                <SelectItem key={a.id} value={a.id}>
                                                    {bankLabel(a)}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                {bank && (
                                    <Label className="grid gap-1">
                                        UTR / cheque / transaction number
                                        <Input
                                            value={reference}
                                            disabled={!!record || busy}
                                            maxLength={100}
                                            onChange={(e) => setReference(e.target.value)}
                                        />
                                    </Label>
                                )}
                            </div>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                            <span className="text-xs text-muted-foreground">{numberToWords(received)}</span>
                            <strong className="text-base text-primary">{rs(received)}</strong>
                        </div>
                    </fieldset>
                </div>
                <fieldset className={group}>
                    <legend className={legend}>Freight amounts</legend>
                    {Object.entries(charges).map(([k, label]) => (
                        <div key={k} className="flex justify-between tabular-nums">
                            <span>{label}</span>
                            {record && lines.some((l) => !l.amounts) ? '—' : rs(sum((l) => l.amounts ? l.amounts[k] : 0))}
                        </div>
                    ))}
                    <div className="flex justify-between border-t pt-2 font-semibold">
                        Receipt total<span>{rs(received)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        {onAccount ? 'This total will be deducted from the party advance.' : 'This total will be credited to the selected cash or bank account.'}
                    </p>
                </fieldset>
            </div>
            <fieldset className={group}>
                <legend className={legend}>CN / Bill details</legend>
                {!record && lines.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                        Enter the amount received under each freight heading. You can add multiple CNs and bills for the same party.
                    </p>
                )}
                <Table>
                    <TableHeader>
                        <TableRow>
                            {[
                                'Branch',
                                'Document',
                                'Date',
                                ...Object.values(charges).map((label) => label + ' (₹)'),
                                'Receipt total (₹)',
                                '',
                            ].map((h) => (
                                <TableHead key={h}>{h}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {lines.map((l) => (
                            <TableRow key={l.id}>
                                <TableCell>{branch}</TableCell>
                                <TableCell>
                                    <span className="text-xs text-muted-foreground">{l.kind || record?.kind} </span>{l.ref}
                                    {l.billed && <div className="text-xs text-muted-foreground">Bill {l.billed}</div>}
                                    {(l.kind || record?.kind) === 'BILL' && (
                                        <div className="max-w-60 whitespace-normal text-muted-foreground">
                                            {l.covered?.join(', ')}
                                        </div>
                                    )}
                                </TableCell>
                                <TableCell>{date(l.date)}</TableCell>
                                {Object.entries(charges).map(([key, label]) => (
                                    <TableCell key={key}>
                                        {record ? (l.amounts ? rs(l.amounts[key]) : '—') : (
                                            <Input
                                                className="h-8 w-28 text-right tabular-nums"
                                                aria-label={label + ' for ' + l.ref}
                                                placeholder="0"
                                                type="number"
                                                inputMode="numeric"
                                                min={0}
                                                step={1}
                                                max={99999999}
                                                disabled={busy}
                                                value={l.amounts?.[key] || ''}
                                                onChange={(e) => changeCharge(l.id, key, Math.max(0, roundMoney(Number(e.target.value))))}
                                            />
                                        )}
                                    </TableCell>
                                ))}
                                <TableCell className="font-semibold tabular-nums">{rs(l.received)}</TableCell>
                                <TableCell>
                                    {!record && (
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            aria-label={'Remove ' + l.ref}
                                            disabled={busy}
                                            onClick={() => {
                                                if (lines.length === 1) {
                                                    setOnAccount(false);
                                                    setAdvance(undefined);
                                                }
                                                setLines(lines.filter((x) => x.id !== l.id));
                                                setError('');
                                            }}
                                        >
                                            <Trash2 />
                                        </Button>
                                    )}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
                {!lines.length && (
                    <p className="py-2 text-center text-xs text-muted-foreground">
                        Search and select a CN or bill above to load its freight and outstanding amount.
                    </p>
                )}
            </fieldset>
            {!record && lines.some((line) => line.received > line.due) && (
                <p role="alert" className="text-sm text-destructive">
                    You entered more than the recorded due. Check for earlier payments before saving.
                </p>
            )}
            <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={busy} onClick={close}>
                    {record ? 'Close' : 'Back to list'}
                </Button>
                {!record && (
                    <Button
                        disabled={paymentInvalid || busy || invalid || !received}
                        onClick={save}
                    >
                        {busy ? 'Please wait…' : 'Save receipt'}
                    </Button>
                )}
            </div>
        </>
    );
    if (!record)
        return (
            <section className="min-w-0 space-y-3">
                <h1 className="text-base font-semibold">New Money Receipt</h1>
                {content}
            </section>
        );
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) close();
            }}
        >
            <DialogContent className="max-h-[94dvh] gap-3 overflow-auto p-4 sm:max-w-[96vw] xl:max-w-[1350px]">
                <DialogHeader>
                    <DialogTitle>Money Receipt · MR-{record.mr_no}</DialogTitle>
                    <DialogDescription>
                        {branch} · CBS #{receiptStatement?.sequence_no} · {date(record.receipt_date)}
                    </DialogDescription>
                </DialogHeader>
                {content}
            </DialogContent>
        </Dialog>
    );
}
