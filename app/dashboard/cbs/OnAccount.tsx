'use client';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Trash2, Plus, Search, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DatePicker } from '@/components/ui/date-picker';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DataLoader } from '@/components/ui/loader';
import { PartyAutocomplete } from '@/components/PartyAutocomplete';
import { formatMoney } from '@/lib/money';
import { numberToWords } from '@/lib/utils';
import { DocumentPicker, type Source } from './DocumentPicker';
import { charges, voucherId, type Line } from './MoneyReceipts';
import type { Statement } from './CbsWorkspace';

const kinds = { BILL: 'Bill', CN: 'CNs', MISC: 'Misc' };
type Kind = keyof typeof kinds;
const empty = { Claim: 0, NRC: 0, RC: 0, SD: 0, EMD: 0, TDS: 0 };
type Item = Pick<Line, 'id' | 'ref' | 'date' | 'charges' | 'due' | 'total'> & { amount: number };
type Advance = { id: string; doc_ref: string; entry_date: string; amount: number; bank_reference: string };
type Voucher = {
    voucher_no: number;
    adjustment_date: string;
    advance_id: string;
    party_code: string;
    party_name: string;
    kind: Kind;
    documents: Item[];
    gross: number;
    net: number;
    remarks: string;
    deductions: typeof empty;
    through: string;
};
type PendingEntry = {
    id: string;
    branch_code: string;
    entry_kind: 'ADVANCE' | 'ADJUSTMENT';
    entry_date: string;
    summary: {
        party_code?: string;
        particulars?: string;
        amount?: number;
        channel?: string;
        bank_name?: string;
        bank_reference?: string;
        kind?: string;
        through?: string;
        gross?: number;
        net?: number;
        doc_summary?: string;
        remarks?: string;
    };
    created_at: string;
};
type Data = { advances: Advance[]; history: Voucher[]; user: string };
type Props = {
    branch: string;
    statement: Statement | null;
    canEdit: boolean;
    canPost: boolean;
    pendingVersion?: number;
    list: boolean;
    add: () => void;
    advance: () => void;
    showList: () => void;
    refresh: () => Promise<void>;
};
const box = 'min-w-0 space-y-2 rounded-md border bg-card px-3 pb-3 pt-1';
const legend = 'px-1 text-xs font-semibold text-muted-foreground';
const money = (n: number) => '₹' + formatMoney(n);
const date = (s: string) => s.split('-').reverse().join('/');
const refNo = (a: Advance) => 'ADV-' + a.id.slice(0, 8).toUpperCase();
const initial = { from: '', to: '', party: '', kind: '', doc: '' };
const todayIso = () =>
    new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());

async function request<T>(url: string, body?: unknown): Promise<T> {
    const response = await fetch(
        '/api/cbs/' + url,
        body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : { cache: 'no-store' },
    );
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Could not load CBS data');
    return result;
}

function Choices({
    value,
    options,
    change,
    label,
}: {
    value: string;
    options: Record<string, string>;
    change: (key: string) => void;
    label: string;
}) {
    return (
        <div role="radiogroup" aria-label={label} className="flex min-h-9 flex-wrap items-center gap-4">
            {Object.entries(options).map(([key, text]) => (
                <Label key={key} className="cursor-pointer text-sm">
                    <input
                        type="radio"
                        className="size-4 accent-primary"
                        name={label}
                        checked={value === key}
                        onChange={() => change(key)}
                    />
                    {text}
                </Label>
            ))}
        </div>
    );
}

export function OnAccount(props: Props) {
    const { branch, list, canEdit, canPost, pendingVersion = 0, add, advance, statement, refresh } = props;
    const [data, setData] = useState<Data>();
    const [pending, setPending] = useState<PendingEntry[]>([]);
    const [pendingBusyId, setPendingBusyId] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [version, reset] = useState(0);

    const loadAll = useCallbackOrDirect(branch);
    function useCallbackOrDirect(br: string) {
        return async (active = true) => {
            const [mainRes, pendingRes] = await Promise.all([
                request<Data>('adjustments?branch=' + encodeURIComponent(br)),
                request<PendingEntry[]>('on-account/pending?branch=' + encodeURIComponent(br)).catch(() => [] as PendingEntry[]),
            ]);
            if (active) {
                setData(mainRes);
                setPending(pendingRes);
            }
        };
    }

    useEffect(() => {
        let active = true;
        loadAll(active).catch((e) => {
            if (active) setError(e.message);
        });
        return () => {
            active = false;
        };
    }, [branch, pendingVersion]);

    const postPendingToCbs = async (item: PendingEntry) => {
        if (!canEdit || !statement || statement.status !== 'OPEN') {
            toast.error('Open a CBS statement first to add this entry.');
            return;
        }
        setPendingBusyId(item.id);
        try {
            const res = await fetch('/api/cbs/on-account/pending', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: item.id, statement_id: statement.id }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Could not add pending entry to CBS');
            toast.success('Pending On Account entry added to CBS');
            await loadAll(true);
            await refresh();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'Could not add pending entry to CBS');
        } finally {
            setPendingBusyId(null);
        }
    };

    const deletePending = async (item: PendingEntry) => {
        setPendingBusyId(item.id);
        try {
            const res = await fetch('/api/cbs/on-account/pending?id=' + encodeURIComponent(item.id), {
                method: 'DELETE',
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Could not delete pending entry');
            toast.success('Pending entry removed');
            await loadAll(true);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'Could not delete pending entry');
        } finally {
            setPendingBusyId(null);
        }
    };

    return (
        <section className="min-w-0 space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="font-semibold">
                    {list ? 'On account adjustments' : 'Credit voucher · On account adjustment'}
                </h1>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={!canPost} onClick={advance}>
                        <Plus />
                        Receive advance
                    </Button>
                    {list ? (
                        <Button size="sm" disabled={!canPost} onClick={add}>
                            <Plus />
                            Add new adjustment
                        </Button>
                    ) : (
                        <Button size="sm" variant="outline" onClick={props.showList}>
                            Back to list
                        </Button>
                    )}
                </div>
            </div>
            {error && (
                <p role="alert" className="text-destructive">
                    {error}
                </p>
            )}
            {pending.length > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-50/50 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-amber-900">
                            Pending On Account Entries ({pending.length})
                        </div>
                        {!canEdit && (
                            <span className="text-xs text-amber-800">
                                Open a CBS statement to add these entries to CBS.
                            </span>
                        )}
                    </div>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Kind</TableHead>
                                <TableHead>Date</TableHead>
                                <TableHead>Party / Details</TableHead>
                                <TableHead>Reference</TableHead>
                                <TableHead className="text-right">Amount</TableHead>
                                <TableHead className="text-right">Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pending.map((item) => {
                                const isAdv = item.entry_kind === 'ADVANCE';
                                const amt = isAdv ? Number(item.summary?.amount || 0) : Number(item.summary?.net || 0);
                                const details = isAdv
                                    ? item.summary?.particulars || item.summary?.party_code || '—'
                                    : `${item.summary?.party_code || '—'} · ${item.summary?.doc_summary || '—'}`;
                                const ref = isAdv
                                    ? `${item.summary?.channel || 'CASH'}${item.summary?.bank_reference ? ` · ${item.summary.bank_reference}` : ''}`
                                    : `${item.summary?.through || 'MR'} · ${item.summary?.kind || ''}`;
                                return (
                                    <TableRow key={item.id}>
                                        <TableCell>
                                            <Badge variant="outline" className="text-[10px]">
                                                {isAdv ? 'Advance' : 'Adjustment'}
                                            </Badge>
                                        </TableCell>
                                        <TableCell>{date(item.entry_date)}</TableCell>
                                        <TableCell className="max-w-[260px] truncate" title={details}>{details}</TableCell>
                                        <TableCell className="max-w-[180px] truncate text-xs text-muted-foreground" title={ref}>{ref}</TableCell>
                                        <TableCell className="text-right font-mono font-semibold">{money(amt)}</TableCell>
                                        <TableCell className="text-right">
                                            <div className="flex justify-end gap-1">
                                                <Button
                                                    size="sm"
                                                    className="h-7 px-2 text-xs"
                                                    disabled={!canEdit || pendingBusyId === item.id}
                                                    onClick={() => void postPendingToCbs(item)}
                                                >
                                                    {pendingBusyId === item.id ? 'Adding…' : 'Add to CBS'}
                                                </Button>
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="h-7 w-7 text-destructive"
                                                    disabled={pendingBusyId === item.id}
                                                    aria-label="Delete pending entry"
                                                    onClick={() => void deletePending(item)}
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                </Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </div>
            )}
            {!data && !error && <DataLoader size="sm" inline label="Loading advances…" className="justify-start" />}
            {list ? (
                <History rows={data?.history || []} />
            ) : (
                <Form
                    {...props}
                    data={data}
                    key={version}
                    reset={() => reset(version + 1)}
                    onPendingSaved={() => loadAll(true)}
                />
            )}
        </section>
    );
}

function History({ rows }: { rows: Voucher[] }) {
    const [filters, set] = useState(initial);
    const [applied, apply] = useState(initial);
    const results = rows.filter(
        (r) =>
            (!applied.kind || applied.kind === r.kind) &&
            r.adjustment_date >= applied.from &&
            (!applied.to || r.adjustment_date <= applied.to) &&
            (r.party_code + ' ' + r.party_name).toLowerCase().includes(applied.party.trim().toLowerCase()) &&
            r.documents.some((d) => d.ref.toLowerCase().includes(applied.doc.trim().toLowerCase())),
    );
    return (
        <>
            <form
                className="grid gap-3 rounded-md border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4"
                onSubmit={(e) => {
                    e.preventDefault();
                    apply(filters);
                }}
            >
                {(['from', 'to'] as const).map((key) => (
                    <div className="space-y-1" key={key}>
                        <Label className="capitalize">{key}</Label>
                        <DatePicker
                            className="w-full"
                            value={filters[key]}
                            onChange={(v) => set({ ...filters, [key]: v })}
                        />
                    </div>
                ))}
                <Label className="block space-y-1">
                    Party
                    <Input
                        placeholder="Name or code"
                        value={filters.party}
                        onChange={(e) => set({ ...filters, party: e.target.value })}
                    />
                </Label>
                <Label className="block space-y-1">
                    Bill / CN / misc. number
                    <Input value={filters.doc} onChange={(e) => set({ ...filters, doc: e.target.value })} />
                </Label>
                <div className="sm:col-span-2">
                    <Choices
                        label="Document type"
                        options={{ '': 'All', ...kinds }}
                        value={filters.kind}
                        change={(kind) => set({ ...filters, kind })}
                    />
                </div>
                <div className="flex gap-2">
                    <Button size="sm">
                        <Search />
                        Search
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            set(initial);
                            apply(initial);
                        }}
                    >
                        Reset
                    </Button>
                </div>
            </form>
            <Table>
                <TableHeader>
                    <TableRow>
                        {[
                            'Voucher',
                            'Date',
                            'Party',
                            'Type',
                            'Document no.',
                            'Through',
                            'Gross',
                            'Deductions',
                            'Net adjustment',
                            'Remarks',
                        ].map((h) => (
                            <TableHead key={h}>{h}</TableHead>
                        ))}
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {results.map((r) => (
                        <TableRow key={r.voucher_no}>
                            <TableCell>CV-{r.voucher_no}</TableCell>
                            <TableCell>{date(r.adjustment_date)}</TableCell>
                            <TableCell>
                                {r.party_code} · {r.party_name}
                            </TableCell>
                            <TableCell>{kinds[r.kind]}</TableCell>
                            <TableCell>
                                {r.documents.map((d) => d.ref + ' (' + money(d.amount) + ')').join(', ')}
                            </TableCell>
                            <TableCell>
                                {r.through} · {r.advance_id.slice(0, 8).toUpperCase()}
                            </TableCell>
                            <TableCell>{money(r.gross)}</TableCell>
                            <TableCell>{money(r.gross - r.net)}</TableCell>
                            <TableCell>{money(r.net)}</TableCell>
                            <TableCell>{r.remarks}</TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {!results.length && <p className="text-muted-foreground">No matching adjustments.</p>}
        </>
    );
}

function Amount({ value, change, label }: { value: number; change: (v: number) => void; label: string }) {
    return (
        <Input
            aria-label={label}
            className="h-8 min-w-20 text-right tabular-nums"
            inputMode="numeric"
            placeholder="0"
            value={value || ''}
            onChange={(e) => {
                if (/^\d{0,8}$/.test(e.target.value)) change(Number(e.target.value));
            }}
        />
    );
}

function Form({
    branch,
    statement,
    data,
    reset,
    canEdit,
    canPost,
    showList,
    refresh,
    onPendingSaved,
}: Props & { data?: Data; reset: () => void; onPendingSaved: () => Promise<void> }) {
    const [id] = useState(voucherId);
    const [party, setParty] = useState('');
    const [kind, setKind] = useState<Kind>('BILL');
    const [through, setThrough] = useState('MR');
    const [search, setSearch] = useState('');
    const [advance, setAdvance] = useState('');
    const [lines, setLines] = useState<Item[]>([]);
    const [misc, setMisc] = useState('');
    const [deductions, setDeductions] = useState(empty);
    const [remarks, setRemarks] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const effectiveDate = canEdit && statement ? statement.statement_date : todayIso();
    const available = (data?.advances || [])
        .filter(
            (a) =>
                a.doc_ref === party &&
                a.entry_date <= effectiveDate &&
                (through === 'MR' || a.bank_reference),
        )
        .map((a) => ({
            ...a,
            balance:
                a.amount -
                (data?.history || []).filter((r) => r.advance_id === a.id).reduce((sum, r) => sum + r.net, 0),
        }))
        .filter((a) => a.balance > 0);
    const selected = available.find((a) => a.id === advance);
    const matches = available.filter((a) =>
        (refNo(a) + ' ' + a.bank_reference).toLowerCase().includes(search.trim().toLowerCase()),
    );
    const gross = lines.reduce((sum, l) => sum + l.amount, 0);
    const ded = Object.values(deductions).reduce((a, b) => a + b, 0);
    const net = gross - ded;
    const invalid =
        lines.some((l) => !l.amount || l.amount > l.due) ||
        net <= 0 ||
        gross > 99999999 ||
        !selected ||
        net > selected.balance;
    const clearAdvance = () => {
        setSearch('');
        setAdvance('');
        setError('');
    };
    async function addDoc(source: Source) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            const doc = await request<Line>('receipts?' + new URLSearchParams({ branch, kind, id: source.id }));
            if (doc.code !== party) throw Error('This document belongs to a different party.');
            if (doc.billed) throw Error('Choose bill ' + doc.billed + ' for this CN.');
            if (!doc.due) throw Error('This document has no outstanding balance.');
            if (lines.some((l) => l.id === doc.id)) throw Error('Document already added.');
            setLines([
                ...lines,
                { ...doc, amount: Math.min(doc.due, Math.max(0, (selected?.balance || doc.due) - net)) },
            ]);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }
    async function save() {
        if (invalid || busy || (!canEdit && !canPost)) return;
        setBusy(true);
        setError('');
        try {
            if (canEdit && statement) {
                const result = await request<{ number: number }>('adjustments', {
                    id,
                    statement: statement.id,
                    advance,
                    party,
                    through,
                    kind,
                    lines: lines.map(({ id, ref, amount }) => ({ id, ref, amount })),
                    deductions,
                    remarks,
                });
                toast.success('CV-' + result.number + ' posted');
                showList();
                await refresh();
            } else {
                await request('on-account/pending', {
                    entry_kind: 'ADJUSTMENT',
                    branch_code: branch,
                    entry_date: effectiveDate,
                    payload: {
                        id,
                        advance,
                        party,
                        through,
                        kind,
                        lines: lines.map(({ id, ref, amount }) => ({ id, ref, amount })),
                        deductions,
                        remarks,
                    },
                    summary: {
                        party_code: party,
                        kind,
                        through,
                        gross,
                        net,
                        doc_summary: lines.map((l) => l.ref).join(', '),
                        remarks,
                    },
                });
                toast.success('Adjustment saved as pending. Add it to CBS once CBS is open.');
                await onPendingSaved();
                showList();
            }
        } catch (e) {
            setError((e as Error).message);
            setBusy(false);
        }
    }
    return (
        <fieldset disabled={busy || (!canEdit && !canPost)} className="min-w-0 space-y-3">
            <fieldset className={box}>
                <legend className={legend}>Basic details</legend>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1.2fr_2fr_2fr]">
                    <Label className="block space-y-1">
                        CBS branch
                        <Input readOnly value={branch} />
                    </Label>
                    <div className="space-y-1">
                        <Label>Adjustment date</Label>
                        <DatePicker className="w-full" disabled value={effectiveDate} />
                    </div>
                    <div className="min-w-0 space-y-1">
                        <Label>Party</Label>
                        <PartyAutocomplete
                            allowCreate={false}
                            placeholder="Search name or code"
                            onSelect={(p) => {
                                setParty(p?.code || '');
                                clearAdvance();
                                setLines([]);
                                setDeductions(empty);
                            }}
                        />
                    </div>
                    <div className="space-y-1">
                        <Label>Document type</Label>
                        <Choices
                            label="Document type"
                            options={kinds}
                            value={kind}
                            change={(v) => {
                                setKind(v as Kind);
                                setLines([]);
                                setDeductions(empty);
                                setError('');
                            }}
                        />
                    </div>
                </div>
            </fieldset>
            <fieldset className={box}>
                <legend className={legend}>Adjustment through</legend>
                <div className="grid items-center gap-3 md:grid-cols-3">
                    <Choices
                        label="Through"
                        options={{ MR: 'On account MR', ADVICE: 'Bank transfer reference' }}
                        value={through}
                        change={(v) => {
                            setThrough(v);
                            clearAdvance();
                        }}
                    />
                    <div className="relative">
                        <Input
                            aria-label="Advance search"
                            disabled={!party}
                            placeholder={party ? 'Search MR no. or bank transfer reference' : 'Select a party first'}
                            value={search}
                            onChange={(e) => {
                                setSearch(e.target.value);
                                setAdvance('');
                            }}
                        />
                        {party && !selected && (
                            <div className="max-h-32 overflow-y-auto rounded-md border bg-background text-xs">
                                {matches.map((a) => (
                                    <button
                                        type="button"
                                        key={a.id}
                                        className="block w-full p-2 text-left hover:bg-muted"
                                        onClick={() => {
                                            setAdvance(a.id);
                                            setSearch(refNo(a) + ' ' + a.bank_reference);
                                        }}
                                    >
                                        {refNo(a)} · {a.bank_reference} · {date(a.entry_date)} · {money(a.balance)}
                                    </button>
                                ))}
                                {!matches.length && <p className="p-2">No available advances found.</p>}
                            </div>
                        )}
                    </div>
                    <div>
                        Available <strong>{money(selected?.balance || 0)}</strong>
                        {selected && (
                            <p className="text-xs text-muted-foreground">
                                Remaining after adjustment {money(selected.balance - net)}
                            </p>
                        )}
                    </div>
                </div>
            </fieldset>
            <fieldset className={box}>
                <legend className={legend}>CN / Bill details</legend>
                {kind === 'MISC' ? (
                    <div className="flex gap-2">
                        <Input
                            placeholder="Miscellaneous reference"
                            maxLength={100}
                            value={misc}
                            onChange={(e) => setMisc(e.target.value)}
                        />
                        <Button
                            variant="outline"
                            disabled={
                                !misc.trim() ||
                                lines.length >= 50 ||
                                lines.some((l) => l.ref.toLowerCase() === misc.trim().toLowerCase())
                            }
                            onClick={() => {
                                setLines([
                                    ...lines,
                                    {
                                        id: voucherId(),
                                        ref: misc.trim(),
                                        date: statement?.statement_date || '',
                                        charges: {},
                                        total: 0,
                                        due: 99999999,
                                        amount: 0,
                                    },
                                ]);
                                setMisc('');
                            }}
                        >
                            Add
                        </Button>
                    </div>
                ) : (
                    <fieldset disabled={!party || lines.length >= 50}>
                        <DocumentPicker
                            key={party + kind + lines.length}
                            type={kind}
                            branch={branch}
                            selected=""
                            onClear={() => setError('')}
                            onSelect={addDoc}
                        />
                    </fieldset>
                )}
                {error && (
                    <p role="alert" className="text-destructive">
                        {error}
                    </p>
                )}
                <Table>
                    <TableHeader>
                        <TableRow>
                            {[
                                'Branch',
                                'Document no.',
                                'Date',
                                'Freight',
                                'Outstanding',
                                'Adjust ₹',
                                'Remove',
                            ].map((h) => (
                                <TableHead key={h}>{h}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {lines.map((l) => (
                            <TableRow key={l.id}>
                                <TableCell>{branch}</TableCell>
                                <TableCell>{l.ref}</TableCell>
                                <TableCell>{date(l.date)}</TableCell>
                                <TableCell>{kind === 'MISC' ? '—' : money(l.total)}</TableCell>
                                <TableCell>{kind === 'MISC' ? '—' : money(l.due)}</TableCell>
                                <TableCell>
                                    <Amount
                                        label={'Adjust ' + l.ref}
                                        value={l.amount}
                                        change={(amount) =>
                                            setLines(lines.map((x) => (x === l ? { ...x, amount } : x)))
                                        }
                                    />
                                    {l.amount > l.due && (
                                        <span className="text-destructive">Above outstanding</span>
                                    )}
                                </TableCell>
                                <TableCell>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={'Remove ' + l.ref}
                                        onClick={() => setLines(lines.filter((x) => x !== l))}
                                    >
                                        <Trash2 />
                                    </Button>
                                </TableCell>
                            </TableRow>
                        ))}
                        {!lines.length && (
                            <TableRow>
                                <TableCell colSpan={7} className="text-center text-muted-foreground">
                                    Add a document to enter the adjustment.
                                </TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
            </fieldset>
            <div className="grid gap-3 lg:grid-cols-[3fr_2fr]">
                <fieldset className={box}>
                    <legend className={legend}>Collection details · document totals</legend>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {Object.entries(charges).map(([key, label]) => (
                            <div key={key} className="text-xs text-muted-foreground">
                                {label}
                                <div className="mt-1 font-semibold text-foreground">
                                    {money(lines.reduce((sum, l) => sum + Number(l.charges?.[key] || 0), 0))}
                                </div>
                            </div>
                        ))}
                    </div>
                </fieldset>
                <fieldset className={box}>
                    <legend className={legend}>Deduction details</legend>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {Object.entries(deductions).map(([key, v]) => (
                            <Label className="block space-y-1" key={key}>
                                {key}
                                <Amount
                                    label={key}
                                    value={v}
                                    change={(n) => setDeductions({ ...deductions, [key]: n })}
                                />
                            </Label>
                        ))}
                    </div>
                </fieldset>
            </div>
            <div className="flex flex-wrap gap-x-8 gap-y-2 rounded-md bg-muted p-3 font-medium">
                Gross {money(gross)} <span>Deductions {money(ded)}</span>
                <strong className="text-primary">Net adjustment {money(net)}</strong>
                <span>{net > 0 && numberToWords(net)}</span>
            </div>
            {gross > 0 && net <= 0 && <p role="alert">Deductions must be less than the gross amount.</p>}
            {selected && selected.balance < net && (
                <p role="alert" className="text-destructive">
                    Net adjustment exceeds this advance.
                </p>
            )}
            <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <Label className="block space-y-1">
                    Remarks
                    <Input maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                </Label>
                <Label className="block space-y-1">
                    Adjusted by
                    <Input readOnly value={data?.user || ''} />
                </Label>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
                <Button disabled={(!canEdit && !canPost) || invalid || busy} onClick={save}>
                    {canEdit ? 'Save' : 'Save Pending'}
                </Button>
                <Button variant="outline" onClick={reset}>
                    <RotateCcw />
                    Reset
                </Button>
                <Button variant="outline" onClick={showList}>
                    Back to list
                </Button>
            </div>
        </fieldset>
    );
}
