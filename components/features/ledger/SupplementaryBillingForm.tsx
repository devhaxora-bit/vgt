'use client';

import { type ReactNode, Fragment, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { SUPPLEMENT_CHARGES, supplementDelta, type SupplementCharges } from '@/lib/supplementaryBilling';
import { formatMoney } from '@/lib/money';
import { notifyDocumentNumberChange } from '@/lib/documentNumberEvents';
import type { Party } from '@/lib/types/party.types';

type Parent = { branch_code?: string; id: string; bill_ref_no: string; billing_date: string; amount: number; covered_cn_nos: string[] | null };
type Context = { parent: Parent; charges: SupplementCharges; freight: number; revision: string;
    party: Party; supplements: Array<{ id: string; amount: number; status: string; bill_ref_no: string }> };
const newRequestId = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const s = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};
export function SupplementaryBillingForm({ onSuccess, onClose, billTypeField }: { onSuccess: () => void; onClose: () => void; billTypeField: ReactNode }) {
    const [search, setSearch] = useState('');
    const [matches, setMatches] = useState<Parent[]>([]);
    const [parentId, setParentId] = useState('');
    const [context, setContext] = useState<Context | null>(null);
    const [charges, setCharges] = useState<SupplementCharges | null>(null);
    const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const requestId = useRef('');
    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            if (!search.trim()) { setMatches([]); return; }
            void fetch(`/api/ledger/supplements?search=${encodeURIComponent(search)}`, { cache: 'no-store', signal: controller.signal })
                .then(async res => { const data = await res.json(); if (!res.ok) throw new Error(data.error); return data; })
                .then(data => { if (!controller.signal.aborted) setMatches(data); })
                .catch(e => { if (!controller.signal.aborted) setError(e.message); });
        }, 250);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [search]);
    useEffect(() => {
        setContext(null); setCharges(null); setError(''); requestId.current = '';
        if (!parentId) return;
        const controller = new AbortController(); setLoading(true);
        void (async () => {
            try {
                const res = await fetch(`/api/ledger/supplements?parent_id=${encodeURIComponent(parentId)}`, { cache: 'no-store', signal: controller.signal });
                const data = await res.json(); if (!res.ok) throw new Error(data.error);
                if (!controller.signal.aborted) { setContext(data); setCharges(data.charges); setDate(d => d < data.parent.billing_date ? data.parent.billing_date : d); }
            } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load original bill'); }
            finally { if (!controller.signal.aborted) setLoading(false); }
        })();
        return () => controller.abort();
    }, [parentId]);
    let change = 0; let validation = '';
    if (context && charges) { try { change = supplementDelta(context.charges, charges).amount; } catch (e) { validation = e instanceof Error ? e.message : 'Invalid charges'; } }
    const previous = context?.supplements.filter(s => s.status === 'ACTIVE').reduce((sum, s) => sum + Number(s.amount), 0) || 0;
    const submit = async (event: React.FormEvent) => {
        event.preventDefault(); if (!context || !charges || !change || validation || saving) return;
        setSaving(true); setError(''); requestId.current ||= newRequestId();
        try {
            const res = await fetch('/api/ledger/supplements', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ parent_id: parentId, revision: context.revision, charges, billing_date: date, request_id: requestId.current }) });
            const data = await res.json(); if (!res.ok) throw new Error(data.error || 'Unable to issue supplement');
            notifyDocumentNumberChange(); toast.success(`${data.bill_ref_no} created`); onSuccess(); onClose();
        } catch (e) { setError(e instanceof Error ? e.message : 'Unable to issue supplement'); }
        finally { setSaving(false); }
    };
    return <form onSubmit={submit} className="flex-1 overflow-y-auto">
        <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-[150px_minmax(0,1fr)]">
                    {billTypeField}
                    <div className="min-w-0 space-y-1.5"><Label>Original bill number</Label><Input value={search} disabled={saving} placeholder="Enter original bill number" onChange={e => { setSearch(e.target.value); setParentId(''); }} /></div>
                </div>
                {!parentId && <div className="max-h-56 space-y-1 overflow-auto">{matches.map(p => <Button key={p.id} type="button" variant="outline" className="h-auto w-full justify-start whitespace-normal text-left" onClick={() => setParentId(p.id)}>{p.bill_ref_no} · {p.billing_date} · {p.branch_code || ''} · ₹{formatMoney(p.amount)}</Button>)}</div>}
                {loading && <p className="text-sm text-muted-foreground">Loading original bill…</p>}
                {context && <>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md border bg-muted/10 p-3 text-sm">
                        <dt className="text-muted-foreground">Original bill</dt><dd>{context.parent.bill_ref_no}</dd>
                        <dt className="text-muted-foreground">Billing party</dt><dd>{context.party.name} ({context.party.code})</dd>
                        <dt className="text-muted-foreground">Address</dt><dd>{context.party.address || '—'}</dd>
                        <dt className="text-muted-foreground">GST</dt><dd>{context.party.gstin || '—'}</dd>
                        <dt className="text-muted-foreground">Original date</dt><dd>{context.parent.billing_date}</dd>
                        <dt className="text-muted-foreground">CNs</dt><dd className="break-words">{context.parent.covered_cn_nos?.join(', ') || '—'}</dd>
                    </dl>
                    <div className="space-y-1.5"><Label>Supplementary bill date</Label><Input type="date" required min={context.parent.billing_date} value={date} disabled={saving} onChange={e => { setDate(e.target.value); requestId.current = ''; }} /></div>
                    {context.supplements.length > 0 && <div className="space-y-1 text-sm"><p className="font-medium">Linked supplements</p>{context.supplements.map(s => <p key={s.id} className="text-muted-foreground">{s.bill_ref_no} · ₹{formatMoney(s.amount)} · {s.status}</p>)}</div>}
                </>}
                {(error || validation) && <p role="alert" className="text-sm text-destructive">{error || validation}</p>}
            </div>
            <div className="rounded-lg border bg-muted/10">
                <div className="border-b px-4 py-3"><div className="text-xs font-bold uppercase text-muted-foreground">Bill Breakup Preview</div><p className="mt-1 text-xs text-muted-foreground">Edit charge amounts directly. Only the difference is billed; CN freight stays unchanged.</p></div>
                <div className="space-y-3 p-4 text-sm">
                    <div className="flex items-center justify-between"><span className="text-muted-foreground">Basic Freight</span><span className="font-mono font-semibold">₹{formatMoney(context?.freight || 0)}</span></div>
                    {SUPPLEMENT_CHARGES.map(([key, label]) => <Fragment key={key}>{key === 'added_other' && <><div className="flex items-center justify-between border-t pt-3 font-semibold"><span>Total freight</span><span>₹{formatMoney(Number(context?.freight || 0) + SUPPLEMENT_CHARGES.filter(([k]) => k !== 'added_other' && k !== 'vehicle_cancel').reduce((sum, [k]) => sum + (Number(charges?.[k]) || 0), 0))}</span></div><div className="border-t pt-3 text-xs font-semibold text-muted-foreground">Bill adjustments</div></>}<div className="flex items-center justify-between gap-3"><Label htmlFor={`supp-${key}`} className="font-normal text-muted-foreground">{label}</Label><Input id={`supp-${key}`} type="number" min="0" step="1" className="h-8 w-32 text-right font-mono" disabled={!charges || saving} value={Number.isFinite(charges?.[key]) ? charges![key] : ''} onChange={e => { setCharges(c => c ? { ...c, [key]: e.target.value === '' ? NaN : Number(e.target.value) } : null); requestId.current = ''; }} /></div></Fragment>)}
                    <div className="flex justify-between border-t pt-3"><span>Original bill amount</span><span>₹{formatMoney(context?.parent.amount || 0)}</span></div>
                    <div className="flex justify-between"><span>Previous supplements</span><span>₹{formatMoney(previous)}</span></div>
                    <div className="flex justify-between font-bold"><span>{change < 0 ? 'Supplementary credit' : 'Supplementary bill amount'}</span><span>₹{formatMoney(change)}</span></div>
                    <div className="flex justify-between"><span>Combined billed total</span><span>₹{formatMoney(Number(context?.parent.amount || 0) + previous + change)}</span></div>
                </div>
            </div>
        </div>
        <div className="flex justify-end border-t bg-slate-50 px-6 py-4"><Button type="submit" disabled={!context || saving || change === 0 || !!validation}>{saving ? 'Saving…' : 'Generate Supplementary Bill'}</Button></div>
    </form>;
}
