'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney } from '@/lib/money';

type Statement = { id: string; branch_code: string; sequence_no: number; status: string; statement_date: string };
type Advance = { entry_id: string; advance_no: number; branch_code: string; cbs_entries: {
    entry_date: string; amount: number; bank_reference: string; cbs_statements: Statement;
} };
type Receipt = { id: string; receipt_date: string; amount: number; actual_received_amount: number;
    cbs_voucher_no: string; cbs_mr_id: string | null; cbs_adjustment_id: string | null;
    cbs_documents: { ref: string; received?: number; amount?: number; kind?: string }[];
    cbs_statements: Statement;
};
type Data = { advances: Advance[]; adjustments: { advance_id: string; net: number }[]; receipts: Receipt[] };
const money = (value: number) => '₹' + formatMoney(value);
const date = (value: string) => value?.slice(0, 10).split('-').reverse().join('/') || '—';
const statementLink = (s: Statement) => '/dashboard/cbs?branch=' + encodeURIComponent(s.branch_code) + '&statement=' + s.id;

export function PartyCbsActivity({ partyId }: { partyId: string }) {
    const [data, setData] = useState<Data>();
    const [error, setError] = useState('');
    const [reload, setReload] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            setError('');
            try {
                const res = await fetch('/api/ledger/' + partyId + '/cbs', { signal: controller.signal, cache: 'no-store' });
                const value = await res.json();
                if (!res.ok) throw Error(value.error);
                setData(value);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load CBS activity');
            }
        }
        void load();
        return () => controller.abort();
    }, [partyId, reload]);
    const advances = (data?.advances || []).map((a) => ({
        ...a, used: (data?.adjustments || []).filter((r) => r.advance_id === a.entry_id)
            .reduce((n, r) => n + Number(r.net), 0),
    }));
    return <section className="space-y-3 rounded-md border bg-background p-3">
        <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">CBS receipts and advances</h2>
            <Button size="sm" variant="outline" onClick={() => setReload((r) => r + 1)}>Refresh</Button>
        </div>
        <p className="text-xs text-muted-foreground">All-time source history. Advance allocations use earlier collections and do not receive money again. The ledger Payments tab includes the corresponding settlements.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!data && !error && <p className="text-sm">Loading CBS activity…</p>}
        {data && <>
            <div className="flex flex-wrap gap-6 border-y py-2 text-sm">
                <span>Advances received <strong>{money(advances.reduce((n,a) => n + Number(a.cbs_entries.amount),0))}</strong></span>
                <span>Advance used <strong>{money(advances.reduce((n,a) => n + a.used,0))}</strong></span>
                <span>Available advance <strong>{money(advances.reduce((n,a) => n + Number(a.cbs_entries.amount) - a.used,0))}</strong></span>
            </div>
            <h3 className="text-sm font-medium">Advance receipts</h3>
            <Table><TableHeader><TableRow>{['Receipt','Date','Branch','Received','Applied','Available','CBS'].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
                <TableBody>{advances.map((a) => <TableRow key={a.entry_id}>
                    <TableCell>ADV-{a.advance_no}</TableCell><TableCell>{date(a.cbs_entries.entry_date)}</TableCell><TableCell>{a.branch_code}</TableCell>
                    <TableCell>{money(Number(a.cbs_entries.amount))}</TableCell><TableCell>{money(a.used)}</TableCell>
                    <TableCell>{money(Number(a.cbs_entries.amount)-a.used)}</TableCell>
                    <TableCell><Link className="text-primary underline" href={statementLink({ ...a.cbs_entries.cbs_statements, branch_code: a.branch_code })}>
                        #{a.cbs_entries.cbs_statements.sequence_no} · {a.cbs_entries.cbs_statements.status}
                    </Link></TableCell>
                </TableRow>)}
                {!advances.length && <TableRow><TableCell colSpan={7}>No advance receipts.</TableCell></TableRow>}</TableBody>
            </Table>
            <h3 className="text-sm font-medium">Collections and adjustments</h3>
            <Table><TableHeader><TableRow>{['Voucher','Date','CNs / bills','Recorded amount','New cash / bank received','CBS date / statement'].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
                <TableBody>{data.receipts.map((r) => <TableRow key={r.id}>
                    <TableCell>{r.cbs_voucher_no}</TableCell><TableCell>{date(r.receipt_date)}</TableCell>
                    <TableCell>{r.cbs_documents.map((d) => d.ref).join(', ')}</TableCell>
                    <TableCell>{money(Number(r.amount))}</TableCell><TableCell>{money(Number(r.actual_received_amount))}</TableCell>
                    <TableCell><Link className="text-primary underline" href={statementLink(r.cbs_statements)}>
                        {date(r.cbs_statements.statement_date)} · #{r.cbs_statements.sequence_no} · {r.cbs_statements.status}
                    </Link></TableCell>
                </TableRow>)}
                {!data.receipts.length && <TableRow><TableCell colSpan={6}>No CBS collections or adjustments.</TableCell></TableRow>}</TableBody>
            </Table>
        </>}
    </section>;
}
