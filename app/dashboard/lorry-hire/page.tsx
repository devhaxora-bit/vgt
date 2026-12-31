'use client';

import { useRouter } from 'next/navigation';
import { DatePicker } from '@/components/ui/date-picker';
import { formatMoney } from '@/lib/money';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DataLoader } from '@/components/ui/loader';
import { ChallanDetailsDialog } from '@/components/features/challans/ChallanDetailsDialog';
import { ChallanLinkedCnsCell, type LinkedCnPreview } from '@/components/features/challans/ChallanLinkedCnsCell';
import { ConsignmentDetailsDialog } from '@/components/features/consignments/ConsignmentDetailsDialog';
import { LorryHirePaymentForm } from '@/components/features/lorry-hire/LorryHirePaymentForm';
import { QueryRefLink } from '@/components/features/query/QueryDocDialogs';
import type { LorryHireChallan, LorryHireData } from '@/lib/types/lorryHire.types';

const fmtDate = (value?: string | null) => {
    if (!value) return '—';
    const day = value.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return value;
    const [year, month, date] = day.split('-');
    return `${date}/${month}/${year}`;
};

const money = (v: number) => `₹${formatMoney(v)}`;
const emptyChallan: LorryHireChallan = {
    id: '', challan_no: '', vehicle_no: '', date_from: '', origin_branch_code: '',
    owner_name: null, broker_name: null, total_hire_amount: 0, extra_hire_amount: 0,
    advance_amount: 0, less_tds: 0, recorded_advance: 0, paid_amount: 0, remaining: 0,
};

export default function LorryHirePage() {
    const router = useRouter();
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [branchFilter, setBranchFilter] = useState('all');
    const [data, setData] = useState<LorryHireData>({ challans: [], payments: [], can_pay: false });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const [selectedId, setSelectedId] = useState('');
    const [isPaymentDialogOpen, setIsPaymentDialogOpen] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(25);
    const [viewingChallan, setViewingChallan] = useState<Record<string, unknown> | null>(null);
    const [isChallanModalOpen, setIsChallanModalOpen] = useState(false);
    const [openingChallanId, setOpeningChallanId] = useState<string | null>(null);
    const [viewingCn, setViewingCn] = useState<LinkedCnPreview | null>(null);
    const [isAdmin, setIsAdmin] = useState(false);
    const [payTab, setPayTab] = useState<'advance' | 'balance' | 'payments'>('balance');

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const response = await fetch('/api/lorry-hire', { cache: 'no-store' });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Could not load CBS');
            setData(result);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not load CBS');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        const branch = new URLSearchParams(window.location.search).get('branch');
        if (branch) setBranchFilter(branch);
    }, []);

    useEffect(() => {
        void fetch('/api/auth/me')
            .then((res) => res.ok ? res.json() : null)
            .then((json) => {
                const role = String(json?.data?.role || json?.user?.role || '').toLowerCase();
                setIsAdmin(role === 'admin');
            })
            .catch(() => undefined);
    }, []);

    const selected = data.challans.find((ch) => ch.id === selectedId);
    const filtered = useMemo(() => {
        const query = search.trim().toLowerCase();
        return data.challans.filter((ch) =>
            (branchFilter === 'all' || ch.origin_branch_code === branchFilter) &&
            (!from || ch.date_from.slice(0,10) >= from) && (!to || ch.date_from.slice(0,10) <= to) &&
            `${ch.challan_no} ${ch.vehicle_no} ${ch.owner_name || ''} ${ch.broker_name || ''} ${ch.origin_branch_code} ${(ch.linked_cn_nos || []).join(' ')}`
                .toLowerCase()
                .includes(query),
        );
    }, [data.challans, search, branchFilter, from, to]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / rowsPerPage));
    const page = Math.min(currentPage, totalPages);
    const paged = filtered.slice((page - 1) * rowsPerPage, page * rowsPerPage);
    const history = data.payments.filter((p) => p.challan_id === selectedId);

    useEffect(() => {
        setCurrentPage(1);
    }, [search, rowsPerPage, branchFilter, from, to]);

    const pageNumbers = useMemo(() => {
        const pages: number[] = [];
        const maxVisible = 5;
        let start = Math.max(1, page - Math.floor(maxVisible / 2));
        const end = Math.min(totalPages, start + maxVisible - 1);
        if (end - start + 1 < maxVisible) start = Math.max(1, end - maxVisible + 1);
        for (let i = start; i <= end; i++) pages.push(i);
        return pages;
    }, [page, totalPages]);

    const selectChallan = (challan: LorryHireChallan, tab: 'advance' | 'balance' | 'payments') => {
        if (tab !== 'payments') {
            router.push('/dashboard/lorry-hire/' + challan.id + '/payment?type=' + tab);
            return;
        }
        setSelectedId(challan.id);
        setPayTab(tab);
        setIsPaymentDialogOpen(true);
    };

    const openChallanDetails = async (challan: LorryHireChallan) => {
        setOpeningChallanId(challan.id);
        try {
            const response = await fetch(`/api/challans/${challan.id}`);
            if (!response.ok) throw new Error('Could not open challan');
            const payload = await response.json();
            setViewingChallan(payload && typeof payload === 'object' ? payload : challan);
            setIsChallanModalOpen(true);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'Could not open challan');
        } finally {
            setOpeningChallanId(null);
        }
    };

    return (
        <main className="space-y-2 p-2 sm:px-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="text-muted-foreground">Finance &amp; Accounts / CBS /</span>
                <h1 className="text-sm font-semibold">Lorry hire payment entry</h1>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-2 py-2 text-sm">
            <div className="relative flex min-w-0 flex-1 items-center gap-2 sm:max-w-lg">
                <label htmlFor="challan-search" className="shrink-0 text-xs font-medium">Challan no.</label>
                <Input id="challan-search" className="h-8 min-w-0 text-sm" autoComplete="off" placeholder="Search challan, vehicle or owner" value={search} onChange={(e) => { setSearch(e.target.value); setSelectedId(''); }} />
                {search.trim() && !selected && <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border bg-background shadow-sm" role="listbox" aria-label="Matching challans">
                    {filtered.slice(0, 20).map((ch) => <button type="button" role="option" aria-selected={false} key={ch.id} className="block w-full border-b px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { setSelectedId(ch.id); setSearch(ch.challan_no); }}>
                        <strong>{ch.challan_no}</strong> · {ch.vehicle_no} · {ch.owner_name || ch.broker_name || '—'} · {ch.origin_branch_code} · {money(ch.remaining)} left
                    </button>)}
                    {!filtered.length && !loading && <p className="p-3 text-sm text-muted-foreground">No matching challan found.</p>}
                </div>}
            </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="font-medium">Payment</span>
                    <label className="flex items-center gap-1.5"><input type="radio" name="hire-payment-type" checked={payTab === 'advance'} onChange={() => setPayTab('advance')} /> Advance</label>
                    <label className="flex items-center gap-1.5"><input type="radio" name="hire-payment-type" checked={payTab !== 'advance'} onChange={() => setPayTab('balance')} /> Balance</label>
                    {selected && <Button className="h-8 px-2 text-xs" size="sm" type="button" variant="outline" onClick={() => { setSelectedId(''); setSearch(''); }}>Change challan</Button>}
                </div>
            </div>
            {loading && <DataLoader size="sm" inline label="Loading challans…" className="justify-start" />}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <>
                <fieldset disabled={!selected || !data.can_pay} className="min-w-0">
                    <LorryHirePaymentForm key={`${selected?.id || 'empty'}-${payTab}-${data.payments.length}`} challan={selected || emptyChallan} empty={!selected} paymentType={payTab === 'advance' ? 'ADVANCE' : 'BALANCE'} onSaved={async () => { toast.success('Lorry hire payment posted to CBS'); await load(); }} />
                </fieldset>
                {selected && !data.can_pay && <p className="text-sm text-muted-foreground">An administrator can record hire payments.</p>}
                {history.length > 0 && <section className="space-y-2 rounded-md border p-3 text-sm"><h2 className="font-semibold">Payments recorded</h2>{history.map((payment) => <div key={payment.id} className="flex flex-wrap gap-4 border-t py-2"><span>{payment.payment_type}</span><span>{payment.payment_date?.slice(0, 10)}</span><strong>{money(Number(payment.amount || 0))}</strong><span>{payment.payment_mode}</span></div>)}</section>}
            </>
        </main>
    );
}
