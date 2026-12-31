'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { Loader2, Pencil, Plus, RotateCcw, Search, Trash2, X, XCircle } from 'lucide-react';
import { toast } from 'sonner';

import { AddPaymentDialog } from '@/components/features/ledger/AddPaymentDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { DatePicker } from '@/components/ui/date-picker';
import {
    Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
    Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { TableLoader } from '@/components/ui/loader';
import { useDebounce } from '@/hooks/use-debounce';
import {
    fmtMoney,
    roundMoney,
    type BillingRecord,
    type PaymentReceipt,
} from '@/lib/ledgerUi';

type PaymentListRow = PaymentReceipt & {
    party_id: string;
    party_name: string;
    party_code: string;
    branch_code?: string;
};

type ListSummary = {
    count: number;
    active_count: number;
    total_settled: number;
    total_received: number;
};

const fmtDate = (d?: string | null) => {
    if (!d) return '—';
    try { return format(new Date(d), 'dd/MM/yyyy'); } catch { return d; }
};

const paymentStatusLabel = (status: string) => {
    if (status === 'REVERSED') return 'Deleted';
    return status;
};

export default function PaymentEntryPage() {
    const [payments, setPayments] = useState<PaymentListRow[]>([]);
    const [summary, setSummary] = useState<ListSummary>({
        count: 0, active_count: 0, total_settled: 0, total_received: 0,
    });
    const [loading, setLoading] = useState(false);
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search, 300);
    const [status, setStatus] = useState('ALL');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [isAdmin, setIsAdmin] = useState(false);

    const [currentPage, setCurrentPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(25);

    const [editing, setEditing] = useState<PaymentListRow | null>(null);
    const [billingRecords, setBillingRecords] = useState<BillingRecord[]>([]);
    const [paymentReceipts, setPaymentReceipts] = useState<PaymentReceipt[]>([]);
    const [editLoading, setEditLoading] = useState(false);

    const [deleteTarget, setDeleteTarget] = useState<PaymentListRow | null>(null);
    const [deleteReason, setDeleteReason] = useState('');
    const [deleting, setDeleting] = useState(false);

    const loadPayments = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({ limit: '500' });
            if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
            if (status !== 'ALL') params.set('status', status);
            if (dateFrom) params.set('date_from', dateFrom);
            if (dateTo) params.set('date_to', dateTo);
            const res = await fetch(`/api/ledger/payments?${params.toString()}`);
            if (!res.ok) throw new Error('Failed to load payments');
            const json = await res.json();
            setPayments(Array.isArray(json.data) ? json.data : []);
            setSummary(json.summary || { count: 0, active_count: 0, total_settled: 0, total_received: 0 });
        } catch (err) {
            console.error(err);
            toast.error('Failed to load payments list');
        } finally {
            setLoading(false);
        }
    }, [debouncedSearch, status, dateFrom, dateTo]);

    useEffect(() => {
        void loadPayments();
    }, [loadPayments]);

    useEffect(() => {
        fetch('/api/auth/me')
            .then((r) => r.json())
            .then((r) => setIsAdmin(r?.data?.role === 'admin'))
            .catch(console.error);
    }, []);

    useEffect(() => {
        setCurrentPage(1);
    }, [payments, rowsPerPage]);

    const totalPages = Math.max(1, Math.ceil(payments.length / rowsPerPage));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedPayments = useMemo(
        () => payments.slice((safePage - 1) * rowsPerPage, safePage * rowsPerPage),
        [payments, safePage, rowsPerPage],
    );

    const pageNumbers = useMemo(() => {
        const pages: number[] = [];
        const maxVisible = 5;
        let start = Math.max(1, safePage - Math.floor(maxVisible / 2));
        const end = Math.min(totalPages, start + maxVisible - 1);
        if (end - start + 1 < maxVisible) start = Math.max(1, end - maxVisible + 1);
        for (let i = start; i <= end; i++) pages.push(i);
        return pages;
    }, [safePage, totalPages]);

    const totals = useMemo(() => {
        let activeCount = 0;
        let deletedCount = 0;
        let settledTotal = 0;
        let receivedTotal = 0;
        for (const p of payments) {
            if (p.status === 'ACTIVE') {
                activeCount += 1;
                settledTotal += Number(p.amount || 0);
                receivedTotal += Number(p.actual_received_amount ?? p.amount ?? 0);
            } else {
                deletedCount += 1;
            }
        }
        return {
            activeCount,
            deletedCount,
            settledTotal: roundMoney(settledTotal),
            receivedTotal: roundMoney(receivedTotal),
        };
    }, [payments]);

    const openEdit = async (payment: PaymentListRow) => {
        if (payment.status !== 'ACTIVE') {
            toast.error('Only active payments can be edited');
            return;
        }
        setEditLoading(true);
        try {
            const res = await fetch(`/api/ledger/${payment.party_id}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Failed to load party ledger');
            const allPayments: PaymentReceipt[] = json.all_payment_receipts || json.payment_receipts || [];
            const fresh = allPayments.find((p) => p.id === payment.id) || payment;
            setBillingRecords(json.all_billing_records || json.billing_records || []);
            setPaymentReceipts(allPayments);
            setEditing({
                ...payment,
                ...fresh,
                party_id: payment.party_id,
                party_name: payment.party_name,
                party_code: payment.party_code,
            });
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to open edit');
            setEditing(null);
        } finally {
            setEditLoading(false);
        }
    };

    const handleSoftDelete = async () => {
        if (!deleteTarget) return;
        if (!deleteReason.trim()) {
            toast.error('Delete reason is required');
            return;
        }

        setDeleting(true);
        try {
            const res = await fetch(`/api/ledger/${deleteTarget.party_id}/payments/${deleteTarget.id}/reverse`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reversal_reason: deleteReason.trim() }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || 'Failed to delete payment');
            toast.success('Payment soft-deleted. It stays visible but is excluded from ledger totals.');
            setDeleteTarget(null);
            setDeleteReason('');
            void loadPayments();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to delete payment');
        } finally {
            setDeleting(false);
        }
    };

    const clearFilters = () => {
        setSearch('');
        setStatus('ALL');
        setDateFrom('');
        setDateTo('');
    };

    const hasActiveFilters = search !== '' || status !== 'ALL' || !!dateFrom || !!dateTo;
    const totalPaymentsShown = summary.count || payments.length;
    const activePaymentsCount = summary.active_count ?? totals.activeCount;
    const totalSettled = summary.total_settled ?? totals.settledTotal;
    const totalReceived = summary.total_received ?? totals.receivedTotal;

    return (
        <div className="space-y-2 p-2 md:px-4">
            <div className="flex flex-wrap items-center justify-between gap-1">
                <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Link href="/dashboard" className="hover:underline">Dashboard</Link>
                    <span className="hidden sm:inline">/ Finance &amp; Accounts</span>
                    / <h1 className="font-semibold text-foreground" aria-current="page">Payment Entry</h1>
                </nav>
                <div className="flex gap-1">
                    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" asChild>
                        <Link href="/dashboard/ledger">Party Ledger</Link>
                    </Button>
                    <Button size="sm" className="h-7 px-2 text-xs" asChild>
                        <Link href="/dashboard/payment-entry/new">
                            <Plus className="h-3.5 w-3.5" /> Create Payment
                        </Link>
                    </Button>
                </div>
            </div>

            <Card className="gap-0 rounded-md py-0 shadow-sm">
                <CardContent className="grid grid-cols-2 items-end gap-2 p-2 md:grid-cols-[2fr_1fr_1.7fr_auto_auto] [&>div]:min-w-0">
                    <div className="col-span-2 space-y-1 md:col-span-1">
                        <span className="text-xs font-medium text-muted-foreground">Search payments</span>
                        <div className="relative">
                            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                            <Input
                                aria-label="Search payments"
                                className="h-8 pl-8 pr-7 text-xs"
                                placeholder="Party / UTR / mode…"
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
                                <SelectItem value="REVERSED">Deleted</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="col-span-2 space-y-1 md:col-span-1">
                        <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                            <span>Payment dates</span>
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
                        onClick={() => void loadPayments()}
                        disabled={loading}
                        title="Refresh payments"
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
                        <Table className="min-w-[1000px] table-fixed" aria-label="Payments">
                            <TableHeader>
                                <TableRow className="hover:bg-transparent">
                                    <TableHead className="w-[100px]">Date</TableHead>
                                    <TableHead className="w-[220px]">Party</TableHead>
                                    <TableHead className="w-[95px]">Mode</TableHead>
                                    <TableHead className="w-[170px]">Reference</TableHead>
                                    <TableHead className="w-[115px] text-right">Settled</TableHead>
                                    <TableHead className="w-[115px] text-right">Received</TableHead>
                                    <TableHead className="w-[95px]">Status</TableHead>
                                    <TableHead className="w-[200px] text-right">Actions</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loading && payments.length === 0 ? (
                                    <TableLoader colSpan={8} label="Loading payments…" />
                                ) : paginatedPayments.length === 0 ? (
                                    <TableRow>
                                        <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                                            No payments found. Create a payment to get started.
                                        </TableCell>
                                    </TableRow>
                                ) : paginatedPayments.map((payment) => {
                                    const isDeleted = payment.status === 'REVERSED';
                                    return (
                                    <TableRow
                                        key={payment.id}
                                        className={isDeleted ? 'opacity-60 bg-muted/20' : undefined}
                                    >
                                        <TableCell className="whitespace-nowrap">{fmtDate(payment.receipt_date)}</TableCell>
                                        <TableCell className="vgt-table-cell-wrap min-w-0 overflow-hidden">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                                <span className="font-medium truncate" title={payment.party_name}>{payment.party_name}</span>
                                                {payment.party_code && (
                                                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{payment.party_code}</span>
                                                )}
                                            </div>
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{payment.payment_mode}</Badge>
                                        </TableCell>
                                        <TableCell className="vgt-table-cell-wrap min-w-0 overflow-hidden">
                                            <div className="font-mono text-xs truncate" title={payment.reference_no || undefined}>
                                                {payment.reference_no || '—'}
                                            </div>
                                            {payment.bank_name ? (
                                                <div className="text-muted-foreground text-[11px] truncate" title={payment.bank_name}>
                                                    {payment.bank_name}
                                                </div>
                                            ) : null}
                                            {isDeleted && payment.reversal_reason ? (
                                                <div className="text-[11px] text-destructive truncate" title={payment.reversal_reason}>
                                                    Reason: {payment.reversal_reason}
                                                </div>
                                            ) : null}
                                        </TableCell>
                                        <TableCell className="text-right font-mono font-semibold whitespace-nowrap">
                                            ₹{fmtMoney(payment.amount)}
                                        </TableCell>
                                        <TableCell className="text-right font-mono whitespace-nowrap">
                                            ₹{fmtMoney(payment.actual_received_amount ?? payment.amount)}
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            <Badge
                                                variant={payment.status === 'ACTIVE' ? 'default' : 'outline'}
                                                className={`h-5 px-1.5 text-[10px] ${isDeleted ? 'border-red-200 bg-red-50 text-red-700' : ''}`}
                                            >
                                                {paymentStatusLabel(payment.status)}
                                            </Badge>
                                        </TableCell>
                                        <TableCell className="text-right whitespace-nowrap">
                                            <div className="flex justify-end gap-1">
                                                {isAdmin && payment.status === 'ACTIVE' && (
                                                    <>
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-6 px-1.5 text-xs"
                                                            disabled={editLoading}
                                                            onClick={() => void openEdit(payment)}
                                                        >
                                                            <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-6 px-1.5 text-xs text-destructive hover:bg-destructive/10"
                                                            onClick={() => {
                                                                setDeleteTarget(payment);
                                                                setDeleteReason('');
                                                            }}
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete
                                                        </Button>
                                                    </>
                                                )}
                                                <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" asChild>
                                                    <Link href={`/dashboard/ledger/${payment.party_id}`}>Ledger</Link>
                                                </Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                    );
                                })}
                            </TableBody>
                            {payments.length > 0 && (
                                <TableFooter>
                                    <TableRow className="bg-muted/60 font-semibold hover:bg-muted/60">
                                        <TableCell colSpan={2} className="py-1.5 text-xs font-bold uppercase tracking-wide">
                                            Total ({totalPaymentsShown} payments)
                                        </TableCell>
                                        <TableCell colSpan={2} className="py-1.5 text-xs text-muted-foreground">
                                            {activePaymentsCount} Active
                                            {totals.deletedCount > 0 ? ` · ${totals.deletedCount} Deleted` : ''}
                                        </TableCell>
                                        <TableCell className="py-1.5 text-right font-mono text-xs font-bold whitespace-nowrap">
                                            ₹{fmtMoney(totalSettled)}
                                        </TableCell>
                                        <TableCell className="py-1.5 text-right font-mono text-xs font-bold text-primary whitespace-nowrap">
                                            ₹{fmtMoney(totalReceived)}
                                        </TableCell>
                                        <TableCell colSpan={2} />
                                    </TableRow>
                                </TableFooter>
                            )}
                        </Table>
                    </div>

                    {payments.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t bg-muted/20 px-3 py-1.5 text-xs">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                                <span>
                                    Payments Shown: <strong className="font-mono text-foreground">{totalPaymentsShown}</strong>
                                </span>
                                <span>
                                    Active Payments: <strong className="font-mono text-foreground">{activePaymentsCount}</strong>
                                </span>
                                {totals.deletedCount > 0 && (
                                    <span>
                                        Deleted: <strong className="font-mono text-foreground">{totals.deletedCount}</strong>
                                    </span>
                                )}
                                <span>
                                    Active Settled: <strong className="font-mono text-foreground">₹{fmtMoney(totalSettled)}</strong>
                                </span>
                            </div>
                            <div className="font-semibold">
                                Active Received:{' '}
                                <span className="font-mono text-sm font-bold text-primary">₹{fmtMoney(totalReceived)}</span>
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
                        <div className="flex items-center gap-3 text-xs text-muted-foreground font-medium">
                            <span>
                                Showing{' '}
                                <strong>{payments.length === 0 ? 0 : (safePage - 1) * rowsPerPage + 1}</strong>
                                {' '}–{' '}
                                <strong>{Math.min(safePage * rowsPerPage, payments.length)}</strong>
                                {' '}of{' '}
                                <strong>{payments.length}</strong> entries
                            </span>
                            <div className="h-4 w-[1px] bg-border" />
                            <div className="flex items-center gap-2">
                                <span>Show</span>
                                <Select value={String(rowsPerPage)} onValueChange={(val) => setRowsPerPage(Number(val))}>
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
                                            page === safePage ? '' : 'hover:border-primary hover:text-primary'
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

            <AddPaymentDialog
                open={!!editing}
                onClose={() => setEditing(null)}
                partyId={editing?.party_id || ''}
                partyLabel={editing ? `${editing.party_name}${editing.party_code ? ` (${editing.party_code})` : ''}` : undefined}
                billingRecords={billingRecords}
                paymentReceipts={paymentReceipts}
                record={editing}
                onSuccess={() => {
                    setEditing(null);
                    void loadPayments();
                }}
            />

            <Dialog
                open={!!deleteTarget}
                onOpenChange={(open) => {
                    if (!open) {
                        setDeleteTarget(null);
                        setDeleteReason('');
                    }
                }}
            >
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle className="text-destructive flex items-center gap-2">
                            <XCircle className="h-4 w-4" /> Soft Delete Payment
                        </DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 mt-2">
                        <p className="text-sm text-muted-foreground">
                            This marks the receipt as deleted. It remains visible in Payment Entry, but is excluded from party ledger paid totals and outstanding.
                        </p>
                        <div className="space-y-1.5">
                            <Label className="text-xs font-bold uppercase text-muted-foreground">Reason *</Label>
                            <Input
                                placeholder="Enter reason..."
                                value={deleteReason}
                                onChange={(e) => setDeleteReason(e.target.value)}
                                className="h-9"
                            />
                        </div>
                        <div className="flex justify-end gap-2">
                            <Button
                                variant="outline"
                                onClick={() => {
                                    setDeleteTarget(null);
                                    setDeleteReason('');
                                }}
                                disabled={deleting}
                            >
                                Back
                            </Button>
                            <Button
                                variant="destructive"
                                onClick={() => void handleSoftDelete()}
                                disabled={deleting || !deleteReason.trim()}
                                className="gap-2"
                            >
                                {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
                                Confirm Delete
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
