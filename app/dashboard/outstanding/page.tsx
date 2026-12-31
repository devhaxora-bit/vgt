'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertCircle,
    ChevronRight,
    Download,
    FileText,
    Loader2,
    Printer,
    RotateCcw,
    Search,
    X,
} from 'lucide-react';
import { useCurrentUserScope, defaultBranchFilterValue } from '@/lib/hooks/useCurrentUserScope';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    Table,
    TableBody,
    TableCell,
    TableFooter,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { TableLoader } from '@/components/ui/loader';

import { roundMoney, formatMoney } from '@/lib/money';
import { downloadOutstandingPdf } from '@/lib/outstandingPdf';
import type { OutstandingPartyRow, OutstandingBill } from '@/app/api/outstanding/route';

type PayStatusFilter = 'all' | 'unpaid' | 'due' | 'partial' | 'paid';

const PAY_STATUS_LABELS: Record<PayStatusFilter, string> = {
    all: 'All',
    unpaid: 'Unpaid',
    due: 'To be paid',
    partial: 'Partial',
    paid: 'Paid',
};

const fmt = (n: number) =>
    formatMoney(n);

const fmtDate = (dateStr: string | null) => {
    if (!dateStr) return '-';
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y}`;
};

const fmtDateInput = (dateStr: string) => {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y}`;
};

const billMatchesStatus = (bill: OutstandingBill, status: PayStatusFilter) => {
    if (status === 'all') return true;
    if (status === 'unpaid') return bill.pay_status === 'due' || bill.pay_status === 'partial' || bill.amount < 0;
    return bill.pay_status === status;
};

const filterPartyByStatus = (
    party: OutstandingPartyRow,
    status: PayStatusFilter,
): OutstandingPartyRow | null => {
    if (status === 'all') return party;
    const bills = party.bills.filter((bill) => billMatchesStatus(bill, status));
    if (bills.length === 0) return null;
    return {
        ...party,
        bills,
        total_billed: roundMoney(bills.reduce((sum, bill) => sum + bill.amount, 0)),
        total_paid: roundMoney(bills.reduce((sum, bill) => sum + bill.paid_amount, 0)),
        total_outstanding: roundMoney(bills.reduce((sum, bill) => sum + bill.outstanding, 0)),
    };
};

const payStatusBadge = (status: OutstandingBill['pay_status']) => {
    if (status === 'paid') {
        return <Badge className="h-5 px-1.5 text-[10px] font-bold bg-emerald-100 text-emerald-800 hover:bg-emerald-100">Paid</Badge>;
    }
    if (status === 'partial') {
        return <Badge className="h-5 px-1.5 text-[10px] font-bold bg-amber-100 text-amber-800 hover:bg-amber-100">Partial</Badge>;
    }
    return <Badge className="h-5 px-1.5 text-[10px] font-bold bg-red-100 text-red-800 hover:bg-red-100">To be paid</Badge>;
};

export default function OutstandingPage() {
    const userScope = useCurrentUserScope();
    const [allParties, setAllParties] = useState<OutstandingPartyRow[]>([]);
    const [allPartiesLoaded, setAllPartiesLoaded] = useState(false);
    const [allPartiesLoading, setAllPartiesLoading] = useState(false);
    const [isPdfExporting, setIsPdfExporting] = useState(false);
    const [isPrinting, setIsPrinting] = useState(false);

    const [branchFilter, setBranchFilter] = useState<string | null>(null);
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [searchTerm, setSearchTerm] = useState('');
    const [payStatusFilter, setPayStatusFilter] = useState<PayStatusFilter>('unpaid');
    const [selectedPartyId, setSelectedPartyId] = useState<string | null>(null);
    const [listPage, setListPage] = useState(1);
    const [listRowsPerPage, setListRowsPerPage] = useState(25);
    const [detailPage, setDetailPage] = useState(1);
    const [detailRowsPerPage, setDetailRowsPerPage] = useState(25);
    const [branchOptions, setBranchOptions] = useState<{ value: string; label: string }[]>([]);
    const [fetchError, setFetchError] = useState<string | null>(null);

    const printFrameRef = useRef<HTMLIFrameElement | null>(null);

    // Sync selected party with URL ?party= so browser Back/Forward returns to the list
    useEffect(() => {
        const readPartyFromUrl = () => {
            const party = new URLSearchParams(window.location.search).get('party');
            setSelectedPartyId(party || null);
        };
        readPartyFromUrl();
        window.addEventListener('popstate', readPartyFromUrl);
        return () => window.removeEventListener('popstate', readPartyFromUrl);
    }, []);

    // Load branch list
    useEffect(() => {
        fetch('/api/references/branches')
            .then((r) => r.json())
            .then((branches: { code: string; name: string }[]) => {
                setBranchOptions(
                    branches.map((b) => ({
                        value: String(b.code || '').trim().toUpperCase(),
                        label: `${b.code} - ${b.name}`,
                    }))
                );
            })
            .catch(console.error);
    }, []);

    // Default branch from user scope
    useEffect(() => {
        if (!userScope.ready || branchFilter !== null) return;
        if (branchOptions.length === 0) return;
        setBranchFilter(defaultBranchFilterValue(userScope));
    }, [userScope.ready, userScope.branchCode, branchFilter, branchOptions.length]);

    const loadAllParties = useCallback(async () => {
        if (!branchFilter) return;
        setAllPartiesLoading(true);
        setFetchError(null);
        try {
            const params = new URLSearchParams();
            if (branchFilter !== 'all') params.set('branch', branchFilter);
            if (dateFrom) params.set('date_from', dateFrom);
            if (dateTo) params.set('date_to', dateTo);

            const res = await fetch(`/api/outstanding?${params.toString()}`);
            if (!res.ok) {
                const errBody = await res.json().catch(() => ({}));
                throw new Error(
                    (errBody as { error?: string }).error
                        ?? (res.status === 401 ? 'Session expired — refresh the page or sign in again' : 'Failed to fetch outstanding data'),
                );
            }
            const json: OutstandingPartyRow[] = await res.json();
            setAllParties(json);
            setAllPartiesLoaded(true);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to fetch outstanding data';
            console.error(err);
            setFetchError(msg);
        } finally {
            setAllPartiesLoading(false);
        }
    }, [branchFilter, dateFrom, dateTo]);

    useEffect(() => {
        if (!branchFilter) return;
        void loadAllParties();
    }, [branchFilter, dateFrom, dateTo, loadAllParties]);

    // Changing branch returns to the party list.
    const prevBranchRef = useRef<string | null>(null);
    useEffect(() => {
        if (prevBranchRef.current !== null && prevBranchRef.current !== branchFilter) {
            setSelectedPartyId(null);
            const url = new URL(window.location.href);
            if (url.searchParams.has('party')) {
                url.searchParams.delete('party');
                window.history.replaceState({}, '', url.toString());
            }
        }
        prevBranchRef.current = branchFilter;
    }, [branchFilter]);

    const filteredParties = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();
        return allParties
            .filter(
                (p) =>
                    !q ||
                    p.party_name.toLowerCase().includes(q) ||
                    (p.party_code ?? '').toLowerCase().includes(q),
            )
            .map((p) => filterPartyByStatus(p, payStatusFilter))
            .filter((p): p is OutstandingPartyRow => p !== null);
    }, [allParties, searchTerm, payStatusFilter]);

    // If status filter removes the selected party after data loads, return to the list.
    useEffect(() => {
        if (!allPartiesLoaded || !selectedPartyId) return;
        if (!filteredParties.some((p) => p.party_id === selectedPartyId)) {
            setSelectedPartyId(null);
            const url = new URL(window.location.href);
            if (url.searchParams.has('party')) {
                url.searchParams.delete('party');
                window.history.replaceState({}, '', url.toString());
            }
        }
    }, [allPartiesLoaded, filteredParties, selectedPartyId]);

    const displayedData = useMemo(() => {
        if (!selectedPartyId) return [];
        return filteredParties.filter((p) => p.party_id === selectedPartyId);
    }, [filteredParties, selectedPartyId]);

    /** PDF/Print: one selected/filtered party → statement; otherwise full list. */
    const exportRows = selectedPartyId && displayedData.length > 0 ? displayedData : filteredParties;
    const statementMode = exportRows.length === 1;
    const canExportPdf = exportRows.length > 0 && !allPartiesLoading;

    const grandTotals = useMemo(
        () =>
            displayedData.reduce(
                (acc, p) => ({
                    billed: acc.billed + p.total_billed,
                    paid: acc.paid + p.total_paid,
                    outstanding: acc.outstanding + p.total_outstanding,
                }),
                { billed: 0, paid: 0, outstanding: 0 }
            ),
        [displayedData]
    );

    const listTotals = useMemo(
        () =>
            filteredParties.reduce(
                (acc, p) => ({
                    billed: acc.billed + p.total_billed,
                    paid: acc.paid + p.total_paid,
                    outstanding: acc.outstanding + p.total_outstanding,
                    bills: acc.bills + p.bills.length,
                }),
                { billed: 0, paid: 0, outstanding: 0, bills: 0 }
            ),
        [filteredParties]
    );

    const selectParty = (partyId: string) => {
        const url = new URL(window.location.href);
        url.searchParams.set('party', partyId);
        window.history.pushState({ partyId }, '', url.toString());
        setSelectedPartyId(partyId);
    };

    const resetFilters = () => {
        setSearchTerm('');
        setPayStatusFilter('unpaid');
        setBranchFilter(defaultBranchFilterValue(userScope));
        setDateFrom('');
        setDateTo('');
        setSelectedPartyId(null);
        const url = new URL(window.location.href);
        if (url.searchParams.has('party')) {
            url.searchParams.delete('party');
            window.history.replaceState({}, '', url.toString());
        }
    };

    useEffect(() => {
        setListPage(1);
    }, [filteredParties, listRowsPerPage]);

    useEffect(() => {
        setDetailPage(1);
    }, [selectedPartyId, payStatusFilter, dateFrom, dateTo, detailRowsPerPage]);

    const getPageNumbers = (current: number, total: number) => {
        const pages: number[] = [];
        const maxVisible = 5;
        let start = Math.max(1, current - Math.floor(maxVisible / 2));
        const end = Math.min(total, start + maxVisible - 1);
        if (end - start + 1 < maxVisible) start = Math.max(1, end - maxVisible + 1);
        for (let i = start; i <= end; i++) pages.push(i);
        return pages;
    };

    const listTotalPages = Math.max(1, Math.ceil(filteredParties.length / listRowsPerPage));
    const safeListPage = Math.min(listPage, listTotalPages);
    const pagedParties = useMemo(
        () => filteredParties.slice((safeListPage - 1) * listRowsPerPage, safeListPage * listRowsPerPage),
        [filteredParties, safeListPage, listRowsPerPage],
    );

    const detailBills = useMemo(() => displayedData[0]?.bills || [], [displayedData]);
    const detailTotalPages = Math.max(1, Math.ceil(detailBills.length / detailRowsPerPage));
    const safeDetailPage = Math.min(detailPage, detailTotalPages);
    const pagedDetailBills = useMemo(
        () => detailBills.slice((safeDetailPage - 1) * detailRowsPerPage, safeDetailPage * detailRowsPerPage),
        [detailBills, safeDetailPage, detailRowsPerPage],
    );

    const branchNameByCode = useMemo(
        () =>
            new Map(
                branchOptions.map((b) => {
                    const sep = b.label.indexOf(' - ');
                    const name = sep >= 0 ? b.label.slice(sep + 3).trim() : b.label;
                    return [b.value, name];
                })
            ),
        [branchOptions]
    );

    const buildPeriodLabel = () => {
        const fmtD = (s: string) => fmtDateInput(s);
        if (dateFrom && dateTo) return `${fmtD(dateFrom)} - ${fmtD(dateTo)}`;
        if (dateFrom) return `From ${fmtD(dateFrom)}`;
        if (dateTo) return `Up to ${fmtD(dateTo)}`;
        return 'All Time';
    };

    const handleExportPdf = async () => {
        if (exportRows.length === 0) return;
        setIsPdfExporting(true);
        try {
            const now = new Date();
            const generatedAt = now.toLocaleString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
            });

            await downloadOutstandingPdf({
                rows: exportRows,
                periodLabel: buildPeriodLabel(),
                filters: {
                    branch: branchFilter && branchFilter !== 'all' ? branchFilter : undefined,
                    branchName:
                        branchFilter && branchFilter !== 'all'
                            ? branchNameByCode.get(branchFilter)
                            : undefined,
                    search: searchTerm.trim() || undefined,
                    status: PAY_STATUS_LABELS[payStatusFilter],
                },
                generatedAt,
                statementMode,
            });
        } catch (err) {
            console.error('PDF export failed:', err);
        } finally {
            setIsPdfExporting(false);
        }
    };

    const handlePrint = async () => {
        if (exportRows.length === 0) return;
        setIsPrinting(true);
        try {
            const now = new Date();
            const generatedAt = now.toLocaleString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
            });

            const { buildOutstandingHtml, loadPdfLogoForOutstanding } = await import('@/lib/outstandingPdf');
            const logoUrl = await loadPdfLogoForOutstanding();

            const iframe = document.createElement('iframe');
            iframe.setAttribute('aria-hidden', 'true');
            iframe.style.position = 'fixed';
            iframe.style.left = '-10000px';
            iframe.style.top = '0';
            iframe.style.width = '297mm';
            iframe.style.height = '210mm';
            document.body.appendChild(iframe);
            printFrameRef.current = iframe;

            const doc = iframe.contentDocument || iframe.contentWindow?.document;
            if (!doc) throw new Error('Failed to create print document');

            doc.open();
            doc.write(
                buildOutstandingHtml(
                    {
                        rows: exportRows,
                        periodLabel: buildPeriodLabel(),
                        filters: {
                            branch: branchFilter && branchFilter !== 'all' ? branchFilter : undefined,
                            branchName:
                                branchFilter && branchFilter !== 'all'
                                    ? branchNameByCode.get(branchFilter)
                                    : undefined,
                            search: searchTerm.trim() || undefined,
                            status: PAY_STATUS_LABELS[payStatusFilter],
                        },
                        generatedAt,
                        statementMode,
                    },
                    logoUrl
                )
            );
            doc.close();

            await Promise.all(
                Array.from(doc.images).map((img) => {
                    if (img.complete) return Promise.resolve();
                    return new Promise<void>((resolve) => {
                        img.onload = () => resolve();
                        img.onerror = () => resolve();
                    });
                })
            );
            await new Promise((resolve) => setTimeout(resolve, 200));

            iframe.contentWindow?.focus();
            iframe.contentWindow?.print();

            setTimeout(() => {
                iframe.remove();
                printFrameRef.current = null;
            }, 2000);
        } catch (err) {
            console.error('Print failed:', err);
        } finally {
            setIsPrinting(false);
        }
    };

    const activeFilterCount = [
        !!branchFilter && branchFilter !== defaultBranchFilterValue(userScope),
        !!dateFrom,
        !!dateTo,
        !!searchTerm.trim(),
        payStatusFilter !== 'unpaid',
    ].filter(Boolean).length;

    const showingPartyDetail = Boolean(selectedPartyId && displayedData.length > 0);
    const summaryStats = showingPartyDetail
        ? {
              parties: displayedData.length,
              bills: displayedData.reduce((s, p) => s + p.bills.length, 0),
              billed: grandTotals.billed,
              paid: grandTotals.paid,
              outstanding: grandTotals.outstanding,
          }
        : {
              parties: filteredParties.length,
              bills: listTotals.bills,
              billed: listTotals.billed,
              paid: listTotals.paid,
              outstanding: listTotals.outstanding,
          };

    return (
        <div className="space-y-2 p-2 md:px-4 animate-fadeIn">
            {/* Compact title + actions */}
            <div className="flex shrink-0 items-center justify-between gap-2">
                <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-bold tracking-tight">
                    <AlertCircle className="h-4 w-4 shrink-0 text-primary" />
                    Party Outstanding
                </h1>
                <div className="flex shrink-0 items-center gap-1">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void loadAllParties()}
                        disabled={allPartiesLoading || !branchFilter}
                        className="h-7 gap-1 px-2 text-[11px]"
                    >
                        <RotateCcw className="h-3 w-3" /> Refresh
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={handlePrint}
                        disabled={isPrinting || !canExportPdf}
                        className="h-7 gap-1 px-2 text-[11px]"
                    >
                        {isPrinting ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                            <Printer className="h-3 w-3" />
                        )}
                        Print
                    </Button>
                    <Button
                        size="sm"
                        onClick={handleExportPdf}
                        disabled={isPdfExporting || !canExportPdf}
                        className="h-7 gap-1 px-2 text-[11px]"
                    >
                        {isPdfExporting ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                            <Download className="h-3 w-3" />
                        )}
                        {isPdfExporting
                            ? 'Exporting…'
                            : selectedPartyId
                                ? 'Export PDF'
                                : `PDF (${filteredParties.length})`}
                    </Button>
                </div>
            </div>

            {showingPartyDetail ? (
                <div className="flex shrink-0 flex-col gap-1">
                    {/* Line 1: party details + date filters only */}
                    <div className="flex flex-wrap items-center gap-1.5">
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-xl font-bold leading-tight text-primary md:text-2xl">{displayedData[0].party_name}</p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1">
                                    <Badge variant="outline" className="h-4 font-mono text-[10px]">
                                        {displayedData[0].party_code}
                                    </Badge>
                                    {displayedData[0].branch_code ? (
                                        <Badge variant="secondary" className="h-4 text-[10px]">
                                            {displayedData[0].branch_name || displayedData[0].branch_code}
                                        </Badge>
                                    ) : null}
                                </div>
                            </div>
                            <Input
                                type="date"
                                value={dateFrom}
                                onChange={(e) => setDateFrom(e.target.value)}
                                className="h-7 w-[128px] px-1.5 text-[11px]"
                                title="From date"
                            />
                            <Input
                                type="date"
                                value={dateTo}
                                onChange={(e) => setDateTo(e.target.value)}
                                className="h-7 w-[128px] px-1.5 text-[11px]"
                                title="To date"
                            />
                            <Select
                                value={payStatusFilter}
                                onValueChange={(v) => setPayStatusFilter(v as PayStatusFilter)}
                            >
                                <SelectTrigger className="h-7 w-[110px] text-[11px]" title="Status">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All</SelectItem>
                                    <SelectItem value="unpaid">Unpaid</SelectItem>
                                    <SelectItem value="due">To be paid</SelectItem>
                                    <SelectItem value="partial">Partial</SelectItem>
                                    <SelectItem value="paid">Paid</SelectItem>
                                </SelectContent>
                            </Select>
                    </div>

                    {/* Line 2: compact detail boxes */}
                    <div className="grid grid-cols-4 gap-1">
                        <div className="rounded-md border bg-muted/40 px-2 py-1 leading-none">
                            <span className="text-[9px] font-semibold uppercase text-muted-foreground">Bills</span>
                            <p className="text-xs font-bold tabular-nums">{summaryStats.bills}</p>
                        </div>
                        <div className="rounded-md border bg-muted/40 px-2 py-1 leading-none">
                            <span className="text-[9px] font-semibold uppercase text-muted-foreground">Billed</span>
                            <p className="text-xs font-bold tabular-nums">₹{fmt(summaryStats.billed)}</p>
                        </div>
                        <div className="rounded-md border bg-muted/40 px-2 py-1 leading-none">
                            <span className="text-[9px] font-semibold uppercase text-muted-foreground">Paid</span>
                            <p className="text-xs font-bold tabular-nums text-indigo-700">₹{fmt(summaryStats.paid)}</p>
                        </div>
                        <div className="rounded-md border border-destructive/20 bg-destructive/5 px-2 py-1 leading-none">
                            <span className="text-[9px] font-semibold uppercase text-muted-foreground">Outstanding</span>
                            <p className="text-xs font-bold tabular-nums text-destructive">₹{fmt(summaryStats.outstanding)}</p>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="flex shrink-0 flex-col gap-1.5">
                        {/* Row 1: filters stretch full width */}
                        <div className="flex w-full min-w-0 items-center gap-1.5">
                                {userScope.isBranchScoped ? (
                                    <Input
                                        value={
                                            branchFilter && branchFilter !== 'all'
                                                ? branchNameByCode.get(branchFilter)
                                                    ? `${branchFilter} - ${branchNameByCode.get(branchFilter)}`
                                                    : branchFilter
                                                : 'All Branches'
                                        }
                                        readOnly
                                        disabled
                                        className="h-7 min-w-0 flex-[1.4] bg-muted/40 px-2 text-[11px]"
                                        title="Branch"
                                    />
                                ) : (
                                    <div className="min-w-0 flex-[1.4]">
                                    <Select
                                        value={branchFilter ?? 'all'}
                                        onValueChange={(v) => setBranchFilter(v)}
                                    >
                                        <SelectTrigger className="h-7 w-full text-[11px]" title="Branch">
                                            <SelectValue placeholder="Branch" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All Branches</SelectItem>
                                            {branchOptions.map((b) => (
                                                <SelectItem key={b.value} value={b.value}>
                                                    {b.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    </div>
                                )}

                                <Input
                                    type="date"
                                    value={dateFrom}
                                    onChange={(e) => setDateFrom(e.target.value)}
                                    className="h-7 min-w-0 flex-1 px-1.5 text-[11px]"
                                    title="From date"
                                />
                                <Input
                                    type="date"
                                    value={dateTo}
                                    onChange={(e) => setDateTo(e.target.value)}
                                    className="h-7 min-w-0 flex-1 px-1.5 text-[11px]"
                                    title="To date"
                                />

                                <div className="min-w-0 flex-1">
                                <Select
                                    value={payStatusFilter}
                                    onValueChange={(v) => setPayStatusFilter(v as PayStatusFilter)}
                                >
                                    <SelectTrigger className="h-7 w-full text-[11px]" title="Status">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">All</SelectItem>
                                        <SelectItem value="unpaid">Unpaid</SelectItem>
                                        <SelectItem value="due">To be paid</SelectItem>
                                        <SelectItem value="partial">Partial</SelectItem>
                                        <SelectItem value="paid">Paid</SelectItem>
                                    </SelectContent>
                                </Select>
                                </div>

                                <div className="relative min-w-0 flex-[1.6]">
                                    <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" />
                                    <Input
                                        placeholder="Party name or code…"
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        className="h-7 w-full pl-7 pr-6 text-[11px]"
                                    />
                                    {searchTerm ? (
                                        <button
                                            type="button"
                                            onClick={() => setSearchTerm('')}
                                            className="absolute right-1.5 top-1.5 text-muted-foreground hover:text-foreground"
                                        >
                                            <X className="h-3.5 w-3.5" />
                                        </button>
                                    ) : null}
                                </div>
                                {activeFilterCount > 0 ? (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={resetFilters}
                                        className="h-7 shrink-0 gap-1 px-1.5 text-[11px] text-muted-foreground"
                                    >
                                        <X className="h-3 w-3" />
                                        <Badge variant="secondary" className="h-4 px-1 text-[9px]">
                                            {activeFilterCount}
                                        </Badge>
                                    </Button>
                                ) : null}
                        </div>

                        {/* Row 2: summary totals */}
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                            <div className="rounded-md bg-muted/50 px-2.5 py-1.5 leading-tight">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Parties</span>
                                <p className="text-sm font-bold tabular-nums md:text-base">
                                    {summaryStats.parties}
                                    <span className="ml-1 text-xs font-semibold text-muted-foreground md:text-sm">
                                        / {summaryStats.bills} bills
                                    </span>
                                </p>
                            </div>
                            <div className="rounded-md bg-muted/50 px-2.5 py-1.5 leading-tight">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Billed</span>
                                <p className="text-sm font-bold tabular-nums md:text-base">₹{fmt(summaryStats.billed)}</p>
                            </div>
                            <div className="rounded-md bg-muted/50 px-2.5 py-1.5 leading-tight">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Paid</span>
                                <p className="text-sm font-bold tabular-nums text-indigo-700 md:text-base">₹{fmt(summaryStats.paid)}</p>
                            </div>
                            <div className="rounded-md border border-destructive/20 bg-destructive/5 px-2.5 py-1.5 leading-tight">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Due</span>
                                <p className="text-sm font-bold tabular-nums text-destructive md:text-base">₹{fmt(summaryStats.outstanding)}</p>
                            </div>
                        </div>
                </div>
            )}

            {showingPartyDetail ? (
                <Card className="gap-0 overflow-hidden rounded-md border py-0 shadow-sm">
                    <CardContent className="p-0">
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                                        <TableHead className="font-semibold">CNS No.</TableHead>
                                        <TableHead className="font-semibold">CNS Date</TableHead>
                                        <TableHead className="font-semibold">Bill No.</TableHead>
                                        <TableHead className="font-semibold">Bill Date</TableHead>
                                        <TableHead className="font-semibold">Status</TableHead>
                                        <TableHead className="font-semibold text-right">Bill Amount</TableHead>
                                        <TableHead className="font-semibold text-right">Paid</TableHead>
                                        <TableHead className="font-semibold text-right">Outstanding</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {pagedDetailBills.map((bill, idx) => {
                                        const cns = bill.covered_cns || [];
                                        const cnsNoLabel = cns.map((c) => c.cn_no).filter(Boolean).join(', ') || '—';
                                        const cnsDates = Array.from(
                                            new Set(
                                                cns
                                                    .map((c) => (c.bkg_date ? fmtDate(c.bkg_date) : null))
                                                    .filter((d): d is string => Boolean(d))
                                            )
                                        );
                                        const cnsDateLabel = cnsDates.join(', ') || '—';
                                        return (
                                            <TableRow
                                                key={bill.id}
                                                className={idx % 2 === 0 ? 'bg-background' : 'bg-[var(--table-row-even)]'}
                                            >
                                                <TableCell className="max-w-[220px] truncate font-mono text-xs text-foreground" title={cnsNoLabel}>
                                                    {cnsNoLabel}
                                                </TableCell>
                                                <TableCell className="max-w-[160px] truncate text-xs text-muted-foreground" title={cnsDateLabel}>
                                                    {cnsDateLabel}
                                                </TableCell>
                                                <TableCell>
                                                    <span className="font-medium text-xs font-mono">
                                                        {bill.bill_ref_no || '—'}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="text-xs text-muted-foreground">
                                                    {fmtDate(bill.billing_date)}
                                                </TableCell>
                                                <TableCell>
                                                    {bill.amount < 0 ? <Badge className="h-5 px-1.5 text-[10px]">Credit</Badge> : payStatusBadge(bill.pay_status)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">
                                                    ₹{fmt(bill.amount)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                                                    ₹{fmt(bill.paid_amount)}
                                                </TableCell>
                                                <TableCell className={`text-right tabular-nums text-xs font-semibold ${bill.outstanding > 0.005 ? 'text-destructive' : 'text-emerald-700'}`}>
                                                    ₹{fmt(bill.outstanding)}
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                                {detailBills.length > 0 && (
                                    <TableFooter>
                                        <TableRow className="bg-muted/60 font-bold hover:bg-muted/60">
                                            <TableCell colSpan={5} className="py-2 text-xs uppercase tracking-wide">
                                                Grand Total ({detailBills.length} bill{detailBills.length !== 1 ? 's' : ''})
                                            </TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums">
                                                ₹{fmt(grandTotals.billed)}
                                            </TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums text-muted-foreground">
                                                ₹{fmt(grandTotals.paid)}
                                            </TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums text-destructive">
                                                ₹{fmt(grandTotals.outstanding)}
                                            </TableCell>
                                        </TableRow>
                                    </TableFooter>
                                )}
                            </Table>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
                            <div className="flex items-center gap-3 text-xs text-muted-foreground font-medium">
                                <span>
                                    Showing{' '}
                                    <strong>{detailBills.length === 0 ? 0 : (safeDetailPage - 1) * detailRowsPerPage + 1}</strong>
                                    {' '}–{' '}
                                    <strong>{Math.min(safeDetailPage * detailRowsPerPage, detailBills.length)}</strong>
                                    {' '}of{' '}
                                    <strong>{detailBills.length}</strong> bills
                                </span>
                                <div className="h-4 w-[1px] bg-border" />
                                <div className="flex items-center gap-2">
                                    <span>Show</span>
                                    <Select value={String(detailRowsPerPage)} onValueChange={(val) => setDetailRowsPerPage(Number(val))}>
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
                                    disabled={safeDetailPage === 1}
                                    onClick={() => setDetailPage((p) => Math.max(1, p - 1))}
                                    className="h-7 px-2 text-xs"
                                >
                                    Previous
                                </Button>
                                <div className="hidden gap-1 sm:flex">
                                    {getPageNumbers(safeDetailPage, detailTotalPages).map((page) => (
                                        <Button
                                            key={page}
                                            variant={page === safeDetailPage ? 'default' : 'outline'}
                                            size="sm"
                                            onClick={() => setDetailPage(page)}
                                            className={`h-7 w-7 p-0 text-xs transition-colors ${
                                                page === safeDetailPage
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
                                    disabled={safeDetailPage >= detailTotalPages}
                                    onClick={() => setDetailPage((p) => Math.min(detailTotalPages, p + 1))}
                                    className="h-7 px-2 text-xs hover:border-primary hover:text-primary"
                                >
                                    Next
                                </Button>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            ) : (
                <Card className="gap-0 overflow-hidden rounded-md border py-0 shadow-sm">
                    <CardContent className="p-0">
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader className="bg-muted/40 border-b">
                                    <TableRow>
                                        <TableHead className="font-bold w-24">Code</TableHead>
                                        <TableHead className="font-bold">Party</TableHead>
                                        <TableHead className="font-bold w-28">Branch</TableHead>
                                        <TableHead className="font-bold text-right">Bills</TableHead>
                                        <TableHead className="font-bold text-right">Billed</TableHead>
                                        <TableHead className="font-bold text-right">Paid</TableHead>
                                        <TableHead className="font-bold text-right">Outstanding</TableHead>
                                        <TableHead className="text-right w-20"></TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {allPartiesLoading ? (
                                        <TableLoader colSpan={8} label="Loading outstanding parties…" />
                                    ) : fetchError ? (
                                        <TableRow>
                                            <TableCell colSpan={8} className="h-24 text-center">
                                                <div className="flex flex-col items-center gap-2 text-destructive">
                                                    <AlertCircle className="h-7 w-7" />
                                                    <p className="text-xs font-medium">{fetchError}</p>
                                                    <Button variant="outline" size="sm" onClick={() => void loadAllParties()}>
                                                        Retry
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ) : pagedParties.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={8} className="h-24 text-center">
                                                <div className="flex flex-col items-center gap-2 opacity-40">
                                                    <FileText className="h-8 w-8 text-muted-foreground" />
                                                    <p className="text-xs font-medium">
                                                        {allPartiesLoaded
                                                            ? searchTerm
                                                                ? `No parties found for "${searchTerm}"`
                                                                : `No ${PAY_STATUS_LABELS[payStatusFilter].toLowerCase()} bills found`
                                                            : 'Select a branch to view outstanding parties'}
                                                    </p>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        pagedParties.map((party) => (
                                            <TableRow
                                                key={party.party_id}
                                                className="transition-colors border-b last:border-0 group cursor-pointer"
                                                onClick={() => selectParty(party.party_id)}
                                            >
                                                <TableCell className="">
                                                    <span className="font-mono font-bold text-primary text-[11px]">{party.party_code}</span>
                                                </TableCell>
                                                <TableCell className="">
                                                    <div className="flex w-full min-w-0 flex-nowrap items-center gap-2">
                                                        <span className="min-w-0 flex-1 truncate font-semibold text-xs" title={party.party_name}>
                                                            {party.party_name}
                                                        </span>
                                                        <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-muted-foreground">
                                                            {party.bills.length} bill{party.bills.length !== 1 ? 's' : ''}
                                                        </span>
                                                    </div>
                                                </TableCell>
                                                <TableCell className="">
                                                    {party.branch_code ? (
                                                        <span className="font-mono text-[10px] font-semibold text-foreground bg-muted px-1.5 py-0 rounded">
                                                            {party.branch_name || party.branch_code}
                                                        </span>
                                                    ) : (
                                                        <span className="text-muted-foreground/40 text-[10px]">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell className=" text-right font-mono text-xs">{party.bills.length}</TableCell>
                                                <TableCell className=" text-right font-mono font-bold text-xs">₹{fmt(party.total_billed)}</TableCell>
                                                <TableCell className=" text-right font-mono font-bold text-xs text-indigo-700">₹{fmt(party.total_paid)}</TableCell>
                                                <TableCell className=" text-right">
                                                    <span className={`font-mono font-bold text-xs px-1.5 py-0 rounded ${party.total_outstanding > 0.005 ? 'text-red-700 bg-red-50' : 'text-emerald-700 bg-emerald-50'}`}>
                                                        ₹{fmt(party.total_outstanding)}
                                                    </span>
                                                </TableCell>
                                                <TableCell className=" text-right opacity-0 group-hover:opacity-100 transition-opacity">
                                                    <Button size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-[11px] text-primary hover:bg-primary/10">
                                                        Details <ChevronRight className="h-3 w-3" />
                                                    </Button>
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                                {filteredParties.length > 0 && !allPartiesLoading && (
                                    <TableFooter>
                                        <TableRow className="bg-muted/60 font-bold hover:bg-muted/60">
                                            <TableCell colSpan={3} className="py-2 text-xs uppercase tracking-wide">
                                                Grand Total · {filteredParties.length} parties · {PAY_STATUS_LABELS[payStatusFilter]}
                                            </TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums">{listTotals.bills}</TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums">₹{fmt(listTotals.billed)}</TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums text-indigo-700">₹{fmt(listTotals.paid)}</TableCell>
                                            <TableCell className="py-2 text-right font-mono text-xs tabular-nums text-destructive">₹{fmt(listTotals.outstanding)}</TableCell>
                                            <TableCell />
                                        </TableRow>
                                    </TableFooter>
                                )}
                            </Table>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
                            <div className="flex items-center gap-3 text-xs text-muted-foreground font-medium">
                                <span>
                                    Showing{' '}
                                    <strong>{filteredParties.length === 0 ? 0 : (safeListPage - 1) * listRowsPerPage + 1}</strong>
                                    {' '}–{' '}
                                    <strong>{Math.min(safeListPage * listRowsPerPage, filteredParties.length)}</strong>
                                    {' '}of{' '}
                                    <strong>{filteredParties.length}</strong> parties
                                </span>
                                <div className="h-4 w-[1px] bg-border" />
                                <div className="flex items-center gap-2">
                                    <span>Show</span>
                                    <Select value={String(listRowsPerPage)} onValueChange={(val) => setListRowsPerPage(Number(val))}>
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
                                    disabled={safeListPage === 1}
                                    onClick={() => setListPage((p) => Math.max(1, p - 1))}
                                    className="h-7 px-2 text-xs"
                                >
                                    Previous
                                </Button>
                                <div className="hidden gap-1 sm:flex">
                                    {getPageNumbers(safeListPage, listTotalPages).map((page) => (
                                        <Button
                                            key={page}
                                            variant={page === safeListPage ? 'default' : 'outline'}
                                            size="sm"
                                            onClick={() => setListPage(page)}
                                            className={`h-7 w-7 p-0 text-xs transition-colors ${
                                                page === safeListPage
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
                                    disabled={safeListPage >= listTotalPages}
                                    onClick={() => setListPage((p) => Math.min(listTotalPages, p + 1))}
                                    className="h-7 px-2 text-xs hover:border-primary hover:text-primary"
                                >
                                    Next
                                </Button>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            )}
        </div>
    );
}
