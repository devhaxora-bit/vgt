'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { Eye, Loader2, Pencil, Plus, RotateCcw, Search, X } from 'lucide-react';
import { toast } from 'sonner';

import { BillingRecordViewDialog, EditBillingDialog } from '@/components/features/ledger/BillingRecordDialogs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
    Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { TableLoader } from '@/components/ui/loader';
import { useDebounce } from '@/hooks/use-debounce';
import {
    compareBillsBySerialDesc,
    fmtMoney,
    roundMoney,
    type BillingRecord,
    type LedgerConsignment,
    type LedgerParty,
} from '@/lib/ledgerUi';
import { normalizeCnKey } from '@/lib/utils/cnKey';
import { makeInvalidCoveredCnStub } from '@/lib/utils/invalidCoveredCn';

type BillListRow = BillingRecord & {
    party_id: string;
    party_name: string;
    party_code: string;
    branch_code?: string;
};

type ListSummary = {
    count: number;
    active_count: number;
    total_amount: number;
};

const fmtDate = (d?: string | null) => {
    if (!d) return '—';
    try { return format(new Date(d), 'dd/MM/yyyy'); } catch { return d; }
};

export default function BillEntryPage() {
    const [bills, setBills] = useState<BillListRow[]>([]);
    const [summary, setSummary] = useState<ListSummary>({ count: 0, active_count: 0, total_amount: 0 });
    const [loading, setLoading] = useState(false);
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search, 300);
    const [status, setStatus] = useState('ALL');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [isAdmin, setIsAdmin] = useState(false);

    const [currentPage, setCurrentPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(25);

    const [viewing, setViewing] = useState<BillListRow | null>(null);
    const [editing, setEditing] = useState<BillListRow | null>(null);
    const [editConsignments, setEditConsignments] = useState<LedgerConsignment[]>([]);
    const [editParty, setEditParty] = useState<LedgerParty | null>(null);
    const [editLoading, setEditLoading] = useState(false);

    const loadBills = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({ limit: '500' });
            if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
            if (status !== 'ALL') params.set('status', status);
            if (dateFrom) params.set('date_from', dateFrom);
            if (dateTo) params.set('date_to', dateTo);
            const res = await fetch(`/api/ledger/bills?${params.toString()}`);
            if (!res.ok) throw new Error('Failed to load bills');
            const json = await res.json();
            setBills((Array.isArray(json.data) ? json.data : []).slice().sort(compareBillsBySerialDesc));
            setSummary(json.summary || { count: 0, active_count: 0, total_amount: 0 });
        } catch (err) {
            console.error(err);
            toast.error('Failed to load bills list');
        } finally {
            setLoading(false);
        }
    }, [debouncedSearch, status, dateFrom, dateTo]);

    useEffect(() => {
        void loadBills();
    }, [loadBills]);

    useEffect(() => {
        fetch('/api/auth/me')
            .then((r) => r.json())
            .then((r) => setIsAdmin(r?.data?.role === 'admin'))
            .catch(console.error);
    }, []);

    useEffect(() => {
        setCurrentPage(1);
    }, [bills, rowsPerPage]);

    const totalPages = Math.max(1, Math.ceil(bills.length / rowsPerPage));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedBills = useMemo(
        () => bills.slice((safePage - 1) * rowsPerPage, safePage * rowsPerPage),
        [bills, safePage, rowsPerPage],
    );

    const pageNumbers = useMemo(() => {
        const pages: number[] = [];
        const maxVisible = 5;
        let start = Math.max(1, safePage - Math.floor(maxVisible / 2));
        const end = Math.min(totalPages, start + maxVisible - 1);
        if (end - start + 1 < maxVisible) {
            start = Math.max(1, end - maxVisible + 1);
        }
        for (let i = start; i <= end; i++) pages.push(i);
        return pages;
    }, [safePage, totalPages]);

    const totals = useMemo(() => {
        let activeCount = 0;
        let cancelledCount = 0;
        let activeAmount = 0;
        let cancelledAmount = 0;
        let cnTotal = 0;
        let otherCharges = 0;
        let vehicleCancel = 0;
        let coveredCnCount = 0;
        let activeCnCount = 0;

        for (const bill of bills) {
            const cnCount = (bill.covered_cn_nos || []).length;
            coveredCnCount += cnCount;
            const amount = Number(bill.amount || 0);
            if (bill.status === 'ACTIVE') {
                activeCount += 1;
                activeAmount += amount;
                cnTotal += Number(bill.cn_total_amount || 0);
                otherCharges += Number(bill.added_other_charges_amount || 0);
                vehicleCancel += Number(bill.vehicle_cancel_charges_total || 0);
                activeCnCount += cnCount;
            } else {
                cancelledCount += 1;
                cancelledAmount += amount;
            }
        }

        const pageActiveAmount = paginatedBills
            .filter((b) => b.status === 'ACTIVE')
            .reduce((sum, b) => sum + Number(b.amount || 0), 0);

        return {
            activeCount,
            cancelledCount,
            activeAmount: roundMoney(activeAmount),
            cancelledAmount: roundMoney(cancelledAmount),
            cnTotal: roundMoney(cnTotal),
            otherCharges: roundMoney(otherCharges),
            vehicleCancel: roundMoney(vehicleCancel),
            coveredCnCount,
            activeCnCount,
            pageActiveAmount: roundMoney(pageActiveAmount),
        };
    }, [bills, paginatedBills]);

    const openView = async (bill: BillListRow) => {
        setViewing(bill);
        setEditing(null);
        setEditLoading(true);
        try {
            const res = await fetch(`/api/ledger/${bill.party_id}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Failed to load party ledger');
            setEditParty(json.party || null);
            setEditConsignments(json.all_consignments || json.consignments || []);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to load bill details');
            setEditConsignments([]);
            setEditParty(null);
        } finally {
            setEditLoading(false);
        }
    };

    const openEdit = async (bill: BillListRow) => {
        if (bill.bill_type === 'SUPPLEMENTARY') { toast.error('Cancel and reissue a supplementary bill to change charges.'); return; }
        if (bill.status !== 'ACTIVE') {
            toast.error('Only active bills can be edited');
            return;
        }
        setEditing(bill);
        setViewing(null);
        setEditLoading(true);
        try {
            const res = await fetch(`/api/ledger/${bill.party_id}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Failed to load party ledger');
            setEditParty(json.party || null);
            const allBilling: BillingRecord[] = json.all_billing_records || [];
            const editingId = bill.id;
            const coverageCounts = new Map<string, number>(
                Object.entries(json.global_cn_coverage_counts || {}).map(([cnNo, count]) => [
                    normalizeCnKey(cnNo),
                    Number(count) || 0,
                ]),
            );
            if (!json.global_cn_coverage_counts) {
                allBilling.forEach((record) => {
                    if (record.status !== 'ACTIVE') return;
                    new Set((record.covered_cn_nos || []).map(normalizeCnKey)).forEach((key) => {
                        coverageCounts.set(key, (coverageCounts.get(key) || 0) + 1);
                    });
                });
            }
            const fresh = allBilling.find((record) => record.id === editingId);
            ((fresh || bill).covered_cn_nos || []).forEach((cnNo) => {
                const key = normalizeCnKey(cnNo);
                coverageCounts.set(key, Math.max((coverageCounts.get(key) || 0) - 1, 0));
            });
            const allCns: LedgerConsignment[] = json.all_consignments || json.consignments || [];
            const availableCns = allCns.filter(
                (cn) => (coverageCounts.get(normalizeCnKey(cn.cn_no)) || 0) === 0,
            );
            const editingCoveredCnKeys = new Set(
                ((fresh || bill).covered_cn_nos || []).map(normalizeCnKey),
            );
            const availableCnKeys = new Set(availableCns.map((cn) => normalizeCnKey(cn.cn_no)));
            const relevantGhosts: LedgerConsignment[] = (json.ghost_consignments || []).filter(
                (cn: LedgerConsignment) => editingCoveredCnKeys.has(normalizeCnKey(cn.cn_no))
                    && !availableCnKeys.has(normalizeCnKey(cn.cn_no)),
            ).map((cn: LedgerConsignment) => ({ ...cn, _ghost: true }));
            const ghostKeys = new Set(relevantGhosts.map((cn) => normalizeCnKey(cn.cn_no)));
            const orphanRows = ((fresh || bill).covered_cn_nos || [])
                .filter((cnNo) => {
                    const key = normalizeCnKey(cnNo);
                    return Boolean(key) && !availableCnKeys.has(key) && !ghostKeys.has(key);
                })
                .map((cnNo) => makeInvalidCoveredCnStub(cnNo) as LedgerConsignment);
            setEditConsignments([...orphanRows, ...relevantGhosts, ...availableCns]);
            if (fresh) {
                setEditing({
                    ...bill,
                    ...fresh,
                    party_id: bill.party_id,
                    party_name: bill.party_name,
                    party_code: bill.party_code,
                });
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to open edit');
            setEditing(null);
        } finally {
            setEditLoading(false);
        }
    };

    const clearFilters = () => {
        setSearch('');
        setStatus('ALL');
        setDateFrom('');
        setDateTo('');
    };

    const hasActiveFilters = search !== '' || status !== 'ALL' || !!dateFrom || !!dateTo;
    const totalBillsShown = summary.count || bills.length;
    const activeBillsCount = summary.active_count ?? totals.activeCount;
    const totalBillAmount = summary.total_amount ?? totals.activeAmount;

    return (
        <div className="space-y-2 p-2 md:px-4">
            <div className="flex flex-wrap items-center justify-between gap-1">
                <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Link href="/dashboard" className="hover:underline">Dashboard</Link>
                    <span className="hidden sm:inline">/ Finance &amp; Accounts</span>
                    / <h1 className="font-semibold text-foreground" aria-current="page">Bill Entry</h1>
                </nav>
                <div className="flex gap-1">
                    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" asChild>
                        <Link href="/dashboard/ledger">Party Ledger</Link>
                    </Button>
                    <Button size="sm" className="h-7 px-2 text-xs" asChild>
                        <Link href="/dashboard/invoicing/new">
                            <Plus className="h-3.5 w-3.5" /> Create Bill
                        </Link>
                    </Button>
                </div>
            </div>

            <Card className="gap-0 rounded-md py-0 shadow-sm">
                <CardContent className="grid grid-cols-2 items-end gap-2 p-2 md:grid-cols-[2fr_1fr_1.7fr_auto_auto] [&>div]:min-w-0">
                    <div className="col-span-2 space-y-1 md:col-span-1">
                        <span className="text-xs font-medium text-muted-foreground">Search bills</span>
                        <div className="relative">
                            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                            <Input
                                aria-label="Search bills"
                                className="h-8 pl-8 pr-7 text-xs"
                                placeholder="Bill no / party / CN…"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                            />
                            {search && (
                                <button
                                    type="button"
                                    aria-label="Clear search"
                                    onClick={() => setSearch('')}
                                    className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
                                >
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            )}
                        </div>
                    </div>
                    <div className="space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">Status</span>
                        <Select value={status} onValueChange={setStatus}>
                            <SelectTrigger size="sm" className="w-full min-w-0 px-2 text-xs [&>span]:truncate">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="ALL">All</SelectItem>
                                <SelectItem value="ACTIVE">Active</SelectItem>
                                <SelectItem value="CANCELLED">Cancelled</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="col-span-2 space-y-1 md:col-span-1">
                        <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                            <span>Bill dates</span>
                            {(dateFrom || dateTo) && (
                                <button
                                    type="button"
                                    onClick={() => { setDateFrom(''); setDateTo(''); }}
                                    className="flex items-center gap-1 hover:text-foreground"
                                >
                                    <X className="size-3" />Clear dates
                                </button>
                            )}
                        </div>
                        <div className="grid grid-cols-2 gap-1">
                            <DatePicker
                                className="h-8 w-full min-w-0 gap-1 px-2 text-xs [&_svg]:mr-0"
                                placeholder="From"
                                value={dateFrom}
                                onChange={setDateFrom}
                            />
                            <DatePicker
                                className="h-8 w-full min-w-0 gap-1 px-2 text-xs [&_svg]:mr-0"
                                placeholder="To"
                                value={dateTo}
                                onChange={setDateTo}
                            />
                        </div>
                    </div>
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-8 px-2 text-xs"
                        onClick={() => void loadBills()}
                        disabled={loading}
                        title="Refresh bills"
                    >
                        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                        <span className="hidden lg:inline">Refresh</span>
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!hasActiveFilters}
                        className="h-8 px-2 text-xs md:size-8 md:p-0"
                        aria-label="Reset filters"
                        title="Reset filters"
                        onClick={clearFilters}
                    >
                        <X className="h-3.5 w-3.5" />
                        <span className="md:hidden">Reset</span>
                    </Button>
                </CardContent>
            </Card>

            <Card className="gap-0 overflow-hidden rounded-md border py-0 shadow-sm">
                <CardContent className="p-0">
                    <div className="overflow-x-auto">
                        <Table className="min-w-[1040px] table-fixed" aria-label="Bills">
                            <TableHeader>
                                <TableRow className="hover:bg-transparent">
                                    <TableHead className="w-[150px]">Bill No</TableHead>
                                    <TableHead className="w-[140px]">Bill Type</TableHead>
                                    <TableHead className="w-[95px]">Date</TableHead>
                                    <TableHead className="w-[220px]">Party</TableHead>
                                    <TableHead className="w-[260px]">Covered CNs</TableHead>
                                    <TableHead className="w-[120px] text-right">Amount</TableHead>
                                    <TableHead className="w-[95px]">Status</TableHead>
                                    <TableHead className="w-[190px] text-right">Actions</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loading && bills.length === 0 ? (
                                    <TableLoader colSpan={8} label="Loading bills…" />
                                ) : paginatedBills.length === 0 ? (
                                    <TableRow>
                                        <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                                            No bills found. Create a bill to get started.
                                        </TableCell>
                                    </TableRow>
                                ) : paginatedBills.map((bill) => {
                                    const covered = bill.covered_cn_nos || [];
                                    const coveredLabel = covered.join(', ') || '—';
                                    const billRef = bill.bill_ref_no || bill.id.slice(0, 8).toUpperCase();
                                    return (
                                        <TableRow key={bill.id}>
                                            <TableCell className="font-mono font-semibold text-primary whitespace-nowrap">
                                                <button
                                                    type="button"
                                                    className="hover:underline"
                                                    onClick={() => void openView(bill)}
                                                >
                                                    {billRef}
                                                </button>
                                            </TableCell>
                                            <TableCell className="text-xs">
                                                {bill.bill_type === 'SUPPLEMENTARY' ? (
                                                    <div className="leading-tight">
                                                        <span>Supplementary {bill.amount < 0 ? 'credit' : ''}</span>
                                                        <div className="text-[11px] text-muted-foreground truncate" title={bill.parent_bill_ref_no || undefined}>
                                                            Against {bill.parent_bill_ref_no || '—'}
                                                        </div>
                                                    </div>
                                                ) : 'Main Bill'}
                                            </TableCell>
                                            <TableCell className="whitespace-nowrap">{fmtDate(bill.billing_date)}</TableCell>
                                            <TableCell className="vgt-table-cell-wrap min-w-0 overflow-hidden">
                                                <div className="flex items-center gap-1.5 min-w-0">
                                                    <span className="font-medium truncate" title={bill.party_name}>{bill.party_name}</span>
                                                    {bill.party_code && (
                                                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                                                            {bill.party_code}
                                                        </span>
                                                    )}
                                                </div>
                                            </TableCell>
                                            <TableCell className="vgt-table-cell-wrap min-w-0 overflow-hidden">
                                                <div className="flex items-start gap-1.5 min-w-0">
                                                    {covered.length > 0 && (
                                                        <Badge variant="outline" className="h-4 shrink-0 px-1 font-mono text-[10px]">
                                                            {covered.length}
                                                        </Badge>
                                                    )}
                                                    <div
                                                        className="text-xs font-mono text-muted-foreground line-clamp-2 break-all"
                                                        title={coveredLabel}
                                                    >
                                                        {coveredLabel}
                                                    </div>
                                                </div>
                                            </TableCell>
                                            <TableCell className="text-right font-mono font-semibold whitespace-nowrap">
                                                ₹{fmtMoney(bill.amount)}
                                            </TableCell>
                                            <TableCell className="whitespace-nowrap">
                                                <Badge
                                                    variant={bill.status === 'ACTIVE' ? 'default' : 'secondary'}
                                                    className="h-5 px-1.5 text-[10px]"
                                                >
                                                    {bill.status}
                                                </Badge>
                                            </TableCell>
                                            <TableCell className="text-right whitespace-nowrap">
                                                <div className="flex justify-end gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-6 px-1.5 text-xs"
                                                        onClick={() => void openView(bill)}
                                                    >
                                                        <Eye className="h-3.5 w-3.5 mr-1" /> View
                                                    </Button>
                                                    {bill.status === 'ACTIVE' && bill.bill_type !== 'SUPPLEMENTARY' && (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-6 px-1.5 text-xs"
                                                            disabled={editLoading}
                                                            onClick={() => void openEdit(bill)}
                                                        >
                                                            <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                                                        </Button>
                                                    )}
                                                    <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" asChild>
                                                        <Link href={`/dashboard/ledger/${bill.party_id}`}>Ledger</Link>
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                            {bills.length > 0 && (
                                <TableFooter>
                                    <TableRow className="bg-muted/60 font-semibold hover:bg-muted/60">
                                        <TableCell colSpan={3} className="py-1.5 text-xs font-bold uppercase tracking-wide">
                                            Total ({totalBillsShown} bills)
                                        </TableCell>
                                        <TableCell className="py-1.5 text-xs text-muted-foreground">
                                            {activeBillsCount} Active
                                            {totals.cancelledCount > 0 ? ` · ${totals.cancelledCount} Cancelled` : ''}
                                        </TableCell>
                                        <TableCell className="py-1.5 text-xs font-mono text-muted-foreground">
                                            {totals.coveredCnCount} CNs
                                            {totals.cancelledCount > 0 ? ` (${totals.activeCnCount} active)` : ''}
                                        </TableCell>
                                        <TableCell className="py-1.5 text-right font-mono text-xs font-bold text-primary whitespace-nowrap">
                                            ₹{fmtMoney(totalBillAmount)}
                                        </TableCell>
                                        <TableCell colSpan={2} className="py-1.5 text-right text-[11px] text-muted-foreground">
                                            {totalPages > 1 ? `Page active: ₹${fmtMoney(totals.pageActiveAmount)}` : ''}
                                        </TableCell>
                                    </TableRow>
                                </TableFooter>
                            )}
                        </Table>
                    </div>

                    {bills.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t bg-muted/20 px-3 py-1.5 text-xs">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                                <span>
                                    Bills Shown: <strong className="font-mono text-foreground">{totalBillsShown}</strong>
                                </span>
                                <span>
                                    Active Bills: <strong className="font-mono text-foreground">{activeBillsCount}</strong>
                                </span>
                                {totals.cancelledCount > 0 && (
                                    <span>
                                        Cancelled: <strong className="font-mono text-foreground">{totals.cancelledCount}</strong>
                                        {' '}(₹{fmtMoney(totals.cancelledAmount)})
                                    </span>
                                )}
                                <span>
                                    Covered CNs: <strong className="font-mono text-foreground">{totals.coveredCnCount}</strong>
                                </span>
                                <span>
                                    CN Freight: <strong className="font-mono text-foreground">₹{fmtMoney(totals.cnTotal)}</strong>
                                </span>
                                <span>
                                    Other Charges: <strong className="font-mono text-foreground">₹{fmtMoney(totals.otherCharges)}</strong>
                                </span>
                                {totals.vehicleCancel > 0 && (
                                    <span>
                                        Cancel Charges: <strong className="font-mono text-foreground">₹{fmtMoney(totals.vehicleCancel)}</strong>
                                    </span>
                                )}
                            </div>
                            <div className="font-semibold">
                                Total Bill Amount:{' '}
                                <span className="font-mono text-sm font-bold text-primary">₹{fmtMoney(totalBillAmount)}</span>
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
                        <div className="flex items-center gap-3 text-xs text-muted-foreground font-medium">
                            <span>
                                Showing{' '}
                                <strong>{bills.length === 0 ? 0 : (safePage - 1) * rowsPerPage + 1}</strong>
                                {' '}–{' '}
                                <strong>{Math.min(safePage * rowsPerPage, bills.length)}</strong>
                                {' '}of{' '}
                                <strong>{bills.length}</strong> entries
                            </span>
                            <div className="h-4 w-[1px] bg-border" />
                            <div className="flex items-center gap-2">
                                <span>Show</span>
                                <Select
                                    value={String(rowsPerPage)}
                                    onValueChange={(val) => setRowsPerPage(Number(val))}
                                >
                                    <SelectTrigger size="sm" className="w-16 bg-background">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="10">10</SelectItem>
                                        <SelectItem value="25">25</SelectItem>
                                        <SelectItem value="50">50</SelectItem>
                                        <SelectItem value="100">100</SelectItem>
                                    </SelectContent>
                                </Select>
                                <span>rows</span>
                            </div>
                        </div>
                        <div className="flex gap-1.5">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={safePage === 1}
                                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                                className="h-7 px-2 text-xs"
                            >
                                Previous
                            </Button>
                            <div className="hidden gap-1 sm:flex">
                                {pageNumbers.map((page) => (
                                    <Button
                                        key={page}
                                        variant={page === safePage ? 'default' : 'outline'}
                                        size="sm"
                                        onClick={() => setCurrentPage(page)}
                                        className={`h-7 w-7 p-0 text-xs transition-colors ${
                                            page === safePage
                                                ? ''
                                                : 'hover:border-primary hover:text-primary'
                                        }`}
                                    >
                                        {page}
                                    </Button>
                                ))}
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={safePage >= totalPages}
                                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                                className="h-7 px-2 text-xs hover:border-primary hover:text-primary"
                            >
                                Next
                            </Button>
                        </div>
                    </div>
                </CardContent>
            </Card>

            <BillingRecordViewDialog
                open={!!viewing}
                onClose={() => setViewing(null)}
                party={editParty}
                record={viewing}
                consignments={editConsignments}
                isAdmin={isAdmin}
                onEdit={() => {
                    if (!viewing) return;
                    void openEdit(viewing);
                }}
            />

            <EditBillingDialog
                open={!!editing}
                onClose={() => setEditing(null)}
                partyId={editing?.party_id || ''}
                record={editing}
                consignments={editConsignments}
                onSuccess={() => {
                    setEditing(null);
                    void loadBills();
                }}
            />
        </div>
    );
}
