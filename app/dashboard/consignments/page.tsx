'use client';

import { formatMoney } from '@/lib/money';

import React, { useState, useMemo, useEffect, type ComponentProps } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
    Search,
    Calendar as CalendarIcon,
    Plus,
    RotateCcw,
    MoreHorizontal,
    ArrowUpDown,
    Download,
    Package,
    Hash,
    Printer,
    Pencil,
    Link2,
    CheckCircle2,
    X,
} from 'lucide-react';
import { compareCnNo } from '@/lib/sortLinkedConsignments';
import { useCurrentUserScope, defaultBranchFilterValue } from '@/lib/hooks/useCurrentUserScope';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { format } from "date-fns";
import { ConsignmentDetailsDialog } from '@/components/features/consignments/ConsignmentDetailsDialog';
import {
    ConsignmentBillCell,
    type BillPartyPreview,
    type BillRecordPreview,
} from '@/components/features/consignments/ConsignmentBillCell';
import { BillingRecordViewDialog } from '@/components/features/ledger/BillingRecordDialogs';

const BRANCH_MAP: Record<string, string> = {
    'MRG': 'MRG - VERNA GOA',
    'PNJ': 'PNJ - PANAJI',
    'PTLG': 'PTLG - PATALGANGA',
    'NSK': 'NSK - NASHIK',
    'JGN': 'JGN - JALGAON',
    'TPR': 'TPR - TIRUPUR',
};

const getFullBranchName = (code?: string, options: {value: string; label: string}[] = []) => {
    if (!code) return '---';
    const upperCode = code.toUpperCase();
    const match = options.find(o => o.value === upperCode);
    if (match) return match.label;
    return BRANCH_MAP[upperCode] || upperCode;
};

const fmt = (n: number) =>
    formatMoney(n);

type ConsignmentSortField =
    | 'cn_no'
    | 'booking_branch'
    | 'bkg_date'
    | 'dest_branch'
    | 'consignor_name'
    | 'no_of_pkg'
    | 'actual_weight'
    | 'delivery_type'
    | 'bkg_basis'
    | 'total_freight';

type KpiFilter = 'none' | 'billed' | 'unbilled' | 'freight';

interface ConsignmentRow {
    id: string;
    cn_no: string;
    bkg_date?: string;
    booking_branch?: string;
    dest_branch?: string;
    delivery_point?: string;
    consignor_name?: string;
    consignee_name?: string;
    no_of_pkg?: number;
    total_qty?: number;
    actual_weight?: number;
    load_unit?: string;
    delivery_type?: string;
    bkg_basis?: string;
    total_freight?: number;
    freight_included?: boolean;
    parent_cn_id?: string | null;
}

export default function ConsignmentsPage() {
    const router = useRouter();
    const userScope = useCurrentUserScope();
    const [consignments, setConsignments] = useState<ConsignmentRow[]>([]);
    const [billingRecords, setBillingRecords] = useState<BillRecordPreview[]>([]);
    const [partiesById, setPartiesById] = useState<Record<string, BillPartyPreview>>({});
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [isAdmin, setIsAdmin] = useState(false);
    const [sortField, setSortField] = useState<ConsignmentSortField>('cn_no');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
    const [kpiFilter, setKpiFilter] = useState<KpiFilter>('none');

    const [searchTerm, setSearchTerm] = useState('');
    const [cnNoFilter, setCnNoFilter] = useState('');
    const [selectedConsignment, setSelectedConsignment] = useState<ConsignmentRow | null>(null);
    const [isDetailsOpen, setIsDetailsOpen] = useState(false);
    const [selectedBillingRecord, setSelectedBillingRecord] = useState<BillRecordPreview | null>(null);
    const [selectedBillParty, setSelectedBillParty] = useState<BillPartyPreview | null>(null);

    // Pagination state
    const [currentPage, setCurrentPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(25);

    // Fetch active billing records on mount
    const fetchBillingRecords = async () => {
        try {
            const res = await fetch('/api/consignments/bill-previews');
            if (!res.ok) return;
            const json = await res.json() as { records: BillRecordPreview[]; parties: BillPartyPreview[] };

            setBillingRecords(json.records || []);

            const nextParties: Record<string, BillPartyPreview> = {};
            (json.parties || []).forEach((party) => {
                nextParties[party.id] = party;
            });
            setPartiesById(nextParties);
        } catch (err) {
            console.error('Failed to fetch billing records:', err);
        }
    };

    const fetchConsignments = async (branch: string) => {
        setIsLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams();
            if (branch && branch !== 'all') params.set('branch', branch);
            const res = await fetch(`/api/consignments?${params.toString()}`);
            if (!res.ok) throw new Error('Failed to fetch consignments');
            const data = await res.json();
            setConsignments(data);
        } catch (err) {
            console.error(err);
            setError(err instanceof Error ? err.message : 'Failed to fetch consignments');
        } finally {
            setIsLoading(false);
        }
    };

    React.useEffect(() => {
        const loadCurrentUser = async () => {
            try {
                const response = await fetch('/api/auth/me');
                if (!response.ok) return;
                const result = await response.json();
                setIsAdmin(result?.data?.role === 'admin');
            } catch (err) {
                console.error('Failed to load current user', err);
            }
        };

        void loadCurrentUser();
    }, []);

    const [branchOptions, setBranchOptions] = useState<{value: string, label: string}[]>([]);

    React.useEffect(() => {
        const fetchBranches = async () => {
            try {
                const res = await fetch('/api/references/branches');
                if (res.ok) {
                    const data = await res.json();
                    const options = data.map((b: { code: string; name: string }) => ({
                        value: b.code.toUpperCase(),
                        label: `${b.code} - ${b.name}`.toUpperCase()
                    }));
                    setBranchOptions(options);
                }
            } catch (err) {
                console.error('Failed to fetch branches:', err);
            }
        };
        fetchBranches();
    }, []);

    // New Filters from Image
    const [bkgBranch, setBkgBranch] = useState<string | null>(null);
    const [deliveryBranch, setDeliveryBranch] = useState<string | null>(null);
    const [bookingType, setBookingType] = useState<string>('all');
    const [deliveryType, setDeliveryType] = useState<string>('all');
    const [dateFrom, setDateFrom] = useState<Date | undefined>(undefined);
    const [dateTo, setDateTo] = useState<Date | undefined>(undefined);
    const [filtersInitialized, setFiltersInitialized] = useState(false);

    // Applied Filters State (updates only on Search click). Dates optional = show all.
    const [appliedFilters, setAppliedFilters] = useState<{
        cnNo: string;
        bkgBranch: string;
        deliveryBranch: string;
        bookingType: string;
        deliveryType: string;
        dateFrom: Date | undefined;
        dateTo: Date | undefined;
    }>({
        cnNo: '',
        bkgBranch: 'all',
        deliveryBranch: 'all',
        bookingType: 'all',
        deliveryType: 'all',
        dateFrom: undefined,
        dateTo: undefined,
    });

    // Default booking branch filter to logged-in user's branch
    // Wait for branchOptions so the Select can immediately show the correct label
    useEffect(() => {
        if (!userScope.ready || filtersInitialized) return;
        if (branchOptions.length === 0) return;
        const code = defaultBranchFilterValue(userScope);
        setBkgBranch(code);
        setAppliedFilters((prev) => ({ ...prev, bkgBranch: code }));
        setFiltersInitialized(true);
    }, [userScope.ready, userScope.branchCode, filtersInitialized, branchOptions.length]);

    useEffect(() => {
        if (!filtersInitialized) return;
        void fetchConsignments(appliedFilters.bkgBranch);
        void fetchBillingRecords();
    }, [filtersInitialized, appliedFilters.bkgBranch]);

    const billingRecordsById = useMemo(() => {
        const map = new Map<string, BillRecordPreview>();
        (billingRecords || []).forEach((record) => {
            map.set(record.id, record);
        });
        return map;
    }, [billingRecords]);

    const consignmentBillingMap = useMemo(() => {
        const recordsByCn = new Map<string, { status: 'BILLED' | 'CANCELLED'; billRef: string; recordId: string }>();

        (billingRecords || []).forEach((record) => {
            (record.covered_cn_nos || []).forEach((cnNo: string) => {
                const normalizedCnNo = cnNo.trim();
                if (!normalizedCnNo) return;

                const billRef = record.bill_ref_no || record.id.slice(0, 8).toUpperCase();
                if (record.status === 'ACTIVE') {
                    recordsByCn.set(normalizedCnNo, { status: 'BILLED', billRef, recordId: record.id });
                } else if (!recordsByCn.has(normalizedCnNo)) {
                    recordsByCn.set(normalizedCnNo, { status: 'CANCELLED', billRef, recordId: record.id });
                }
            });
        });

        return recordsByCn;
    }, [billingRecords]);

    const handleOpenBill = (record: BillRecordPreview, party: BillPartyPreview | null) => {
        setSelectedBillingRecord(record);
        setSelectedBillParty(party);
    };

    const parentMap = useMemo(() => {
        const map = new Map<string, string[]>();
        (consignments || []).forEach((item) => {
            if (item.parent_cn_id) {
                const parentId = item.parent_cn_id;
                if (!map.has(parentId)) {
                    map.set(parentId, []);
                }
                map.get(parentId)?.push(item.cn_no);
            }
        });
        return map;
    }, [consignments]);

    const getDestLabel = (item: ConsignmentRow) =>
        item.dest_branch || item.delivery_point || '';

    const getSortValue = (item: ConsignmentRow, field: ConsignmentSortField): string | number => {
        switch (field) {
            case 'cn_no':
                return item.cn_no || '';
            case 'booking_branch':
                return item.booking_branch || '';
            case 'bkg_date':
                return item.bkg_date || '';
            case 'dest_branch':
                return getDestLabel(item).toLowerCase();
            case 'consignor_name':
                return (item.consignor_name || '').toLowerCase();
            case 'no_of_pkg':
                return Number(item.no_of_pkg) || 0;
            case 'actual_weight':
                return Number(item.actual_weight) || 0;
            case 'delivery_type':
                return (item.delivery_type || '').toLowerCase();
            case 'bkg_basis':
                return (item.bkg_basis || '').toLowerCase();
            case 'total_freight':
                return Number(item.total_freight) || 0;
            default:
                return '';
        }
    };

    const compareConsignments = (a: ConsignmentRow, b: ConsignmentRow) => {
        if (sortField === 'cn_no') {
            const cmp = compareCnNo(a.cn_no || '', b.cn_no || '');
            return sortDir === 'asc' ? cmp : -cmp;
        }

        const va = getSortValue(a, sortField);
        const vb = getSortValue(b, sortField);

        if (typeof va === 'number' && typeof vb === 'number') {
            return sortDir === 'asc' ? va - vb : vb - va;
        }

        const sa = String(va);
        const sb = String(vb);
        const cmp = sa.localeCompare(sb);
        return sortDir === 'asc' ? cmp : -cmp;
    };

    const filteredList = useMemo(() => {
        return (consignments || []).filter((item) => {
            const matchesSearch =
                item.cn_no.toLowerCase().includes(searchTerm.toLowerCase()) ||
                getDestLabel(item).toLowerCase().includes(searchTerm.toLowerCase()) ||
                (item.consignor_name || '').toLowerCase().includes(searchTerm.toLowerCase());

            const { cnNo, bkgBranch: ab, deliveryBranch: ad, bookingType: at, deliveryType: adt, dateFrom: df, dateTo: dt } = appliedFilters;

            const matchesCn = cnNo === '' || item.cn_no?.toLowerCase().includes(cnNo.toLowerCase());
            const matchesBkgBranch = ab === 'all' || item.booking_branch === ab;
            const matchesDestBranch = ad === 'all' || getDestLabel(item).includes(ad);
            const matchesBkgBasis = at === 'all' || item.bkg_basis === at;
            const matchesDelType = adt === 'all' || item.delivery_type === adt;

            const itemDateStr = item.bkg_date || '';
            const fromStr = df ? format(df, 'yyyy-MM-dd') : null;
            const toStr = dt ? format(dt, 'yyyy-MM-dd') : null;
            const matchesDateFrom = !fromStr || itemDateStr >= fromStr;
            const matchesDateTo = !toStr || itemDateStr <= toStr;

            return matchesSearch && matchesCn && matchesBkgBranch && matchesDestBranch &&
                matchesBkgBasis && matchesDelType && matchesDateFrom && matchesDateTo;
        });
    }, [searchTerm, appliedFilters, consignments]);

    const groupedList = useMemo(() => {
        const sortedBase = [...filteredList].sort((a, b) => compareCnNo(b.cn_no || '', a.cn_no || ''));
        const processed = new Set<string>();
        const grouped: ConsignmentRow[] = [];

        sortedBase.forEach((c) => {
            if (processed.has(c.cn_no)) return;

            grouped.push(c);
            processed.add(c.cn_no);

            const billing = consignmentBillingMap.get(c.cn_no);
            const isBilled = billing?.status === 'BILLED' && billing.billRef;

            if (isBilled) {
                const billRef = billing.billRef;
                sortedBase.forEach((item) => {
                    if (!processed.has(item.cn_no)) {
                        const itemBilling = consignmentBillingMap.get(item.cn_no);
                        if (itemBilling?.status === 'BILLED' && itemBilling.billRef === billRef) {
                            grouped.push(item);
                            processed.add(item.cn_no);
                        }
                    }
                });
            }
        });

        return grouped;
    }, [filteredList, consignmentBillingMap]);

    const filteredData = useMemo(() => {
        let list = [...groupedList];

        if (kpiFilter === 'billed') {
            list = list.filter((item) => consignmentBillingMap.get(item.cn_no)?.status === 'BILLED');
        } else if (kpiFilter === 'unbilled') {
            list = list.filter((item) => consignmentBillingMap.get(item.cn_no)?.status !== 'BILLED');
        } else if (kpiFilter === 'freight') {
            list = list.filter((item) => Number(item.total_freight || 0) > 0);
        }

        list.sort(compareConsignments);
        return list;
    }, [groupedList, kpiFilter, consignmentBillingMap, sortField, sortDir]);

    const totals = useMemo(() => {
        let totalFreight = 0;
        let billedFreight = 0;
        let unbilledFreight = 0;
        let billedCount = 0;

        filteredData.forEach((item) => {
            const freight = Number(item.total_freight) || 0;
            totalFreight += freight;
            if (consignmentBillingMap.get(item.cn_no)?.status === 'BILLED') {
                billedFreight += freight;
                billedCount += 1;
            } else {
                unbilledFreight += freight;
            }
        });

        return {
            count: filteredData.length,
            totalFreight,
            billedFreight,
            unbilledFreight,
            billedCount,
            unbilledCount: filteredData.length - billedCount,
        };
    }, [filteredData, consignmentBillingMap]);

    const toggleSort = (field: ConsignmentSortField) => {
        if (sortField === field) {
            setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortField(field);
            setSortDir(field === 'cn_no' || field === 'bkg_date' ? 'asc' : 'desc');
        }
    };

    const SortIcon = ({ field }: { field: ConsignmentSortField }) => {
        if (sortField !== field) {
            return <ArrowUpDown className="h-3.5 w-3.5 ml-1 inline text-muted-foreground/40" />;
        }
        return sortDir === 'asc'
            ? <ArrowUpDown className="h-3.5 w-3.5 ml-1 inline text-primary" />
            : <ArrowUpDown className="h-3.5 w-3.5 ml-1 inline text-primary rotate-180" />;
    };

    const toggleKpiFilter = (next: KpiFilter) => {
        setKpiFilter((prev) => (prev === next ? 'none' : next));
    };

    // Reset to page 1 whenever filters or rows-per-page change
    useEffect(() => {
        setCurrentPage(1);
    }, [filteredData, rowsPerPage]);

    const totalPages = Math.max(1, Math.ceil(filteredData.length / rowsPerPage));
    const paginatedData = filteredData.slice(
        (currentPage - 1) * rowsPerPage,
        currentPage * rowsPerPage
    );

    const getPageNumbers = () => {
        const pages: number[] = [];
        const maxVisible = 5;
        let start = Math.max(1, currentPage - Math.floor(maxVisible / 2));
        const end = Math.min(totalPages, start + maxVisible - 1);
        if (end - start + 1 < maxVisible) {
            start = Math.max(1, end - maxVisible + 1);
        }
        for (let i = start; i <= end; i++) pages.push(i);
        return pages;
    };

    const handleSearch = () => {
        setAppliedFilters({
            cnNo: cnNoFilter,
            bkgBranch: bkgBranch ?? 'all',
            deliveryBranch: deliveryBranch ?? 'all',
            bookingType: bookingType,
            deliveryType: deliveryType,
            dateFrom: dateFrom,
            dateTo: dateTo,
        });
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            handleSearch();
        }
    };

    const clearDateFilters = () => {
        setDateFrom(undefined);
        setDateTo(undefined);
        setAppliedFilters((prev) => ({ ...prev, dateFrom: undefined, dateTo: undefined }));
    };

    const resetFilters = () => {
        const defaultBranch = defaultBranchFilterValue(userScope);
        setSearchTerm('');
        setCnNoFilter('');
        setBkgBranch(defaultBranch);
        setDeliveryBranch('all');
        setBookingType('all');
        setDeliveryType('all');
        setDateFrom(undefined);
        setDateTo(undefined);
        setAppliedFilters({
            cnNo: '',
            bkgBranch: defaultBranch,
            deliveryBranch: 'all',
            bookingType: 'all',
            deliveryType: 'all',
            dateFrom: undefined,
            dateTo: undefined,
        });
        setKpiFilter('none');
    };

    const handleExportCSV = () => {
        const columns: {header: string; key: keyof ConsignmentRow}[] = [
            { header: 'CNs No',          key: 'cn_no' },
            { header: 'Booking Branch',  key: 'booking_branch' },
            { header: 'Booking Date',    key: 'bkg_date' },
            { header: 'Dest Branch',     key: 'dest_branch' },
            { header: 'Delivery Point',  key: 'delivery_point' },
            { header: 'Pkg',             key: 'total_qty' },
            { header: 'Actual Weight',   key: 'actual_weight' },
            { header: 'Load Unit',       key: 'load_unit' },
            { header: 'Delivery Type',   key: 'delivery_type' },
            { header: 'Bkg Basis',       key: 'bkg_basis' },
            { header: 'Total Freight',   key: 'total_freight' },
            { header: 'Consignor',       key: 'consignor_name' },
            { header: 'Consignee',       key: 'consignee_name' },
        ];

        const escape = (val: unknown) => {
            if (val === null || val === undefined) return '';
            const str = String(val);
            // Wrap in quotes if it contains comma, quote, or newline
            if (str.includes(',') || str.includes('"') || str.includes('\n')) {
                return `"${str.replace(/"/g, '""')}"`;
            }
            return str;
        };

        const header = columns.map(c => escape(c.header)).join(',');
        const rows = filteredData.map(item =>
            columns.map(c => escape(c.key === 'total_freight' ? fmt(Number(item.total_freight || 0)) : item[c.key])).join(',')
        );

        const csvContent = [header, ...rows].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const fileName = `consignments_${format(new Date(), 'yyyyMMdd_HHmmss')}.csv`;
        link.setAttribute('href', url);
        link.setAttribute('download', fileName);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    };

    return (
        <div className="space-y-2 p-2 md:px-4">
            <div className="flex flex-wrap items-center justify-between gap-1">
                <nav aria-label="Breadcrumb" className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
                    <Link href="/dashboard" className="hover:underline">Dashboard</Link> <span className="hidden sm:inline">/ Operation</span> / <span className="font-semibold text-foreground" aria-current="page">CNS Entry</span>
                </nav>
                <div className="relative order-last w-full sm:order-none sm:ml-auto sm:w-60">
                    <Search className="pointer-events-none absolute left-2 top-1.5 size-4 text-muted-foreground" />
                    <Input aria-label="Filter CNS list" placeholder="Filter CN, destination or consignor" className="h-7 bg-background pl-8 text-xs" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
                </div>
                <div className="flex gap-1">
                    <Button size="sm" variant="outline" className="h-7 px-2 text-xs" aria-label="Export CSV" onClick={handleExportCSV} disabled={!filteredData.length}><Download /><span className="hidden sm:inline">Export</span></Button>
                    <Button size="sm" className="h-7 text-xs" asChild><Link href="/dashboard/consignments/new"><Plus />New CN</Link></Button>
                </div>
            </div>
            <Card className="gap-0 rounded-md p-2 shadow-sm">
                <div className="grid grid-cols-2 items-end gap-2 md:grid-cols-3 xl:grid-cols-[1.3fr_1fr_220px_1.3fr_1fr_1fr_auto] [&>div]:min-w-0">
                        {/* Row 1: Branch, No, Range */}
                        <div className="space-y-1">
                            <Label className="text-xs font-medium text-muted-foreground tracking-tight">Booking Branch</Label>
                            <Select
                                value={bkgBranch ?? undefined}
                                onValueChange={setBkgBranch}
                                disabled={!userScope.ready || userScope.isBranchScoped}
                            >
                                <SelectTrigger size="sm" className="w-full min-w-0 px-2 [&>span]:truncate bg-background/80 focus:ring-primary h-8 text-xs">
                                    <SelectValue placeholder={userScope.ready ? 'Select Branch' : 'Loading...'} />
                                </SelectTrigger>
                                <SelectContent>
                                    {!userScope.isBranchScoped && (
                                        <SelectItem value="all">All Branches</SelectItem>
                                    )}
                                    {bkgBranch && bkgBranch !== 'all' && !branchOptions.find(b => b.value === bkgBranch) && (
                                        <SelectItem value={bkgBranch}>{bkgBranch}</SelectItem>
                                    )}
                                    {branchOptions.map(b => (
                                        <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-1">
                            <Label className="text-xs font-medium text-muted-foreground tracking-tight">CN No.</Label>
                            <div className="relative">
                                <div className="absolute left-0 top-0 h-full px-3 flex items-center border-r bg-muted/30 rounded-l-md pointer-events-none">
                                    <Hash className="h-3.5 w-3.5 text-muted-foreground" />
                                </div>
                                <Input
                                    placeholder="Enter CN No..."
                                    className="pl-12 bg-background/80 h-8 text-xs"
                                    value={cnNoFilter}
                                    onChange={(e) => setCnNoFilter(e.target.value)}
                                    onKeyDown={handleKeyDown}
                                />
                            </div>
                        </div>

                        <div className="col-span-2 space-y-1 md:col-span-1">
                            <div className="flex items-center justify-between gap-2">
                                <Label className="text-xs font-medium text-muted-foreground tracking-tight">Booking dates</Label>
                                {(dateFrom || dateTo) && (
                                    <button
                                        type="button"
                                        onClick={clearDateFilters}
                                        className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                                    >
                                        <X className="h-3 w-3" /> Clear dates
                                    </button>
                                )}
                            </div>
                            <div className="flex items-center gap-2 bg-background/80 rounded-md border h-8 text-xs px-1.5 overflow-hidden group focus-within:ring-2 focus-within:ring-primary/20">
                                <CalendarIcon className="h-4 w-4 text-muted-foreground shrink-0" />
                                <Popover>
                                    <PopoverTrigger asChild>
                                        <button className="text-xs focus:outline-none flex-1 text-left truncate">
                                            {dateFrom ? format(dateFrom, "dd/MM/yyyy") : "From"}
                                        </button>
                                    </PopoverTrigger>
                                    <PopoverContent className="w-auto p-0" align="start">
                                        <Calendar mode="single" selected={dateFrom} onSelect={setDateFrom} initialFocus />
                                    </PopoverContent>
                                </Popover>
                                <span className="text-muted-foreground/20 px-1">|</span>
                                <Popover>
                                    <PopoverTrigger asChild>
                                        <button className="text-xs focus:outline-none flex-1 text-left truncate">
                                            {dateTo ? format(dateTo, "dd/MM/yyyy") : "To"}
                                        </button>
                                    </PopoverTrigger>
                                    <PopoverContent className="w-auto p-0" align="start">
                                        <Calendar mode="single" selected={dateTo} onSelect={setDateTo} initialFocus />
                                    </PopoverContent>
                                </Popover>
                            </div>
                        </div>

                        {/* Row 2: Delivery Branch, Bkg Type, Del Type */}
                        <div className="space-y-1">
                            <Label className="text-xs font-medium text-muted-foreground tracking-tight">Delivery Branch</Label>
                            <Select
                                value={deliveryBranch ?? undefined}
                                onValueChange={setDeliveryBranch}
                                disabled={!userScope.ready}
                            >
                                <SelectTrigger size="sm" className="w-full min-w-0 px-2 [&>span]:truncate bg-background/80 h-8 text-xs">
                                    <SelectValue placeholder={userScope.ready ? 'Delivery Branch' : 'Loading...'} />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All Branches</SelectItem>
                                    {deliveryBranch && deliveryBranch !== 'all' && !branchOptions.find(b => b.value === deliveryBranch) && (
                                        <SelectItem value={deliveryBranch}>{deliveryBranch}</SelectItem>
                                    )}
                                    {branchOptions.map(b => (
                                        <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-1">
                            <Label className="text-xs font-medium text-muted-foreground tracking-tight">Booking Type</Label>
                            <Select value={bookingType} onValueChange={setBookingType}>
                                <SelectTrigger size="sm" className="w-full min-w-0 px-2 [&>span]:truncate bg-background/80 h-8 text-xs">
                                    <SelectValue placeholder="Booking Type" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All Types</SelectItem>
                                    <SelectItem value="TO BE BILLED">TO BE BILLED</SelectItem>
                                    <SelectItem value="TOPAY">TOPAY</SelectItem>
                                    <SelectItem value="PAID">PAID</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-1">
                            <Label className="text-xs font-medium text-muted-foreground tracking-tight">Delivery Type</Label>
                            <Select value={deliveryType} onValueChange={setDeliveryType}>
                                <SelectTrigger size="sm" className="w-full min-w-0 px-2 [&>span]:truncate bg-background/80 h-8 text-xs">
                                    <SelectValue placeholder="Delivery Type" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All Types</SelectItem>
                                    <SelectItem value="DDLY-WITH CC">DDLY-WITH CC</SelectItem>
                                    <SelectItem value="GDN DLY WITH CC">GDN DLY WITH CC</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex gap-1">
                        <Button size="sm" className="h-8 text-xs" onClick={handleSearch}><Search /> Search</Button>
                        <Button variant="outline" className="size-8" title="Reset filters" aria-label="Reset filters" onClick={resetFilters}><RotateCcw /></Button>
                    </div>
                </div>
            </Card>

            <div role="group" aria-label="CNS totals and billing filters" className="grid grid-cols-2 gap-1 rounded-md border bg-card p-1 text-xs md:grid-cols-4">
                {([
                    ['none', 'All CNS', totals.count, null],
                    ['billed', 'Billed', totals.billedCount, totals.billedFreight],
                    ['unbilled', 'Unbilled', totals.unbilledCount, totals.unbilledFreight],
                    ['freight', 'Total freight', null, totals.totalFreight],
                ] as const).map(([filter, label, count, freight]) => (
                    <button
                        key={filter}
                        type="button"
                        aria-pressed={kpiFilter === filter}
                        title={filter === 'freight' ? 'Show CNS with freight' : label}
                        onClick={() => toggleKpiFilter(filter)}
                        className="flex min-h-8 flex-wrap items-center gap-x-2 rounded px-2 py-1 text-left hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
                    >
                        {label}
                        {count !== null && <strong>{count}</strong>}
                        {freight !== null && <span className="ml-auto font-semibold tabular-nums">₹{fmt(freight)}</span>}
                    </button>
                ))}
            </div>

            {/* CNS Table — ledger style */}
            <Card className="rounded-md py-0 gap-0 border shadow-sm overflow-hidden bg-card/60 backdrop-blur-xl border-border/40">
                <CardContent className="p-0">
                    <div className="overflow-x-auto">
                        <Table aria-label="CNS list">
                            <TableHeader className="bg-muted/40 border-b">
                                <TableRow className="hover:bg-transparent">
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('booking_branch')}>
                                        Bkg Branch <SortIcon field="booking_branch" />
                                    </TableHead>
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('cn_no')}>
                                        CNS No <SortIcon field="cn_no" />
                                    </TableHead>
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('bkg_date')}>
                                        Bkg Date <SortIcon field="bkg_date" />
                                    </TableHead>
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('dest_branch')}>
                                        Dest Branch <SortIcon field="dest_branch" />
                                    </TableHead>
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('consignor_name')}>
                                        Consignor <SortIcon field="consignor_name" />
                                    </TableHead>
                                    <TableHead className="font-bold text-center cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('no_of_pkg')}>
                                        Pkgs <SortIcon field="no_of_pkg" />
                                    </TableHead>
                                    <TableHead className="font-bold text-right cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('actual_weight')}>
                                        Weight <SortIcon field="actual_weight" />
                                    </TableHead>
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('delivery_type')}>
                                        Del. Type <SortIcon field="delivery_type" />
                                    </TableHead>
                                    <TableHead className="font-bold cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('bkg_basis')}>
                                        Basis <SortIcon field="bkg_basis" />
                                    </TableHead>
                                    <TableHead className="font-bold text-right cursor-pointer select-none hover:bg-muted/60 transition-colors" onClick={() => toggleSort('total_freight')}>
                                        Freight <SortIcon field="total_freight" />
                                    </TableHead>
                                    <TableHead className="font-bold min-w-[100px]">Bill No</TableHead>
                                    <TableHead className="text-right" />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading ? (
                                    <TableRow>
                                        <TableCell colSpan={12} className="h-32 text-center text-muted-foreground">
                                            Loading consignments...
                                        </TableCell>
                                    </TableRow>
                                ) : paginatedData.length > 0 ? (
                                    paginatedData.map((item) => (
                                        <TableRow key={item.id || item.cn_no} className="transition-colors border-b last:border-0 group">
                                            <TableCell>
                                                <span className="font-mono text-xs font-semibold text-foreground bg-muted px-2 py-0.5 rounded">
                                                    {item.booking_branch || '—'}
                                                </span>
                                            </TableCell>
                                            <TableCell className="max-w-[200px]">
                                                <div className="flex min-w-0 items-center gap-1 overflow-hidden">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setSelectedConsignment(item);
                                                            setIsDetailsOpen(true);
                                                        }}
                                                        className="shrink-0 font-mono font-bold text-primary text-xs hover:underline underline-offset-2"
                                                    >
                                                        {item.cn_no}
                                                    </button>
                                                    {item.freight_included && (
                                                        (() => {
                                                            const parentCnNo = item.parent_cn_id ? (consignments || []).find(c => c.id === item.parent_cn_id)?.cn_no : null;
                                                            return (
                                                                <Badge variant="outline" className="h-4 shrink-0 text-[9px] bg-blue-50 text-blue-700 border-blue-200 px-1 py-0 font-bold" title={parentCnNo ? `Included in main CN ${parentCnNo}` : 'Included in main CN'}>
                                                                    <Link2 className="h-2 w-2 mr-0.5 inline-block shrink-0" />
                                                                    Incl.
                                                                </Badge>
                                                            );
                                                        })()
                                                    )}
                                                    {(() => {
                                                        const children = parentMap.get(item.id) || [];
                                                        if (children.length > 0) {
                                                            return (
                                                                <Badge variant="outline" className="h-4 shrink-0 text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 px-1 py-0 font-bold" title={`Included CNs: ${children.join(', ')}`}>
                                                                    Main ({children.length})
                                                                </Badge>
                                                            );
                                                        }
                                                        return null;
                                                    })()}
                                                </div>
                                            </TableCell>
                                            <TableCell className="text-xs font-medium">{item.bkg_date || '—'}</TableCell>
                                            <TableCell className="text-xs font-semibold max-w-[140px] truncate" title={getDestLabel(item)}>
                                                {item.dest_branch ? getFullBranchName(item.dest_branch, branchOptions) : (item.delivery_point?.toUpperCase() || '—')}
                                            </TableCell>
                                            <TableCell className="text-xs max-w-[140px] truncate" title={item.consignor_name || ''}>
                                                {item.consignor_name || '—'}
                                            </TableCell>
                                            <TableCell className="text-center">
                                                <span className="font-mono text-xs font-bold">{item.total_qty == null ? 0 : item.total_qty}</span>
                                            </TableCell>
                                            <TableCell className="text-right font-mono text-xs font-bold">
                                                {Number(item.actual_weight || 0).toLocaleString()} {item.load_unit?.toLowerCase() || 'kg'}
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant="outline" className="h-4 text-[9px] bg-indigo-50 text-indigo-700 border-indigo-200 px-1.5 py-0">
                                                    {item.delivery_type || '—'}
                                                </Badge>
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant="outline" className="h-4 text-[9px] font-mono px-1.5 py-0">
                                                    {item.bkg_basis || '—'}
                                                </Badge>
                                            </TableCell>
                                            <TableCell className="text-right">
                                                {Number(item.total_freight || 0) > 0 ? (
                                                    <span className="font-mono font-bold text-xs text-primary">₹{fmt(Number(item.total_freight))}</span>
                                                ) : (
                                                    <span className="text-[10px] font-medium text-muted-foreground bg-muted px-1.5 py-0.5 rounded">No Freight</span>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                {(() => {
                                                    const billing = consignmentBillingMap.get(item.cn_no);
                                                    if (billing?.status !== 'BILLED') {
                                                        return <span className="text-xs text-muted-foreground">—</span>;
                                                    }
                                                    const record = billingRecordsById.get(billing.recordId);
                                                    const party = record?.party_id ? partiesById[record.party_id] : undefined;
                                                    return (
                                                        <ConsignmentBillCell
                                                            record={record}
                                                            party={party}
                                                            onOpenBill={handleOpenBill}
                                                        />
                                                    );
                                                })()}
                                            </TableCell>
                                            <TableCell className="text-right opacity-0 group-hover:opacity-100 transition-opacity flex justify-end gap-1">
                                                <Button 
                                                    variant="ghost" 
                                                    size="icon" 
                                                    className="h-8 w-8 text-primary hover:bg-primary/10 hover:text-primary"
                                                    onClick={() => {
                                                        setSelectedConsignment(item);
                                                        setIsDetailsOpen(true);
                                                    }}
                                                    title="View & Print"
                                                >
                                                    <Printer className="h-4 w-4" />
                                                </Button>
                                                {isAdmin && (
                                                    <Link href={`/dashboard/consignments/new?edit=${item.id}`}>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-8 w-8 text-amber-700 hover:bg-amber-50 hover:text-amber-800"
                                                            title="Edit CNS"
                                                        >
                                                            <Pencil className="h-4 w-4" />
                                                        </Button>
                                                    </Link>
                                                )}
                                                <Button variant="ghost" size="icon" className="h-8 w-8 hover:bg-primary/10 hover:text-primary">
                                                    <MoreHorizontal className="h-4 w-4" />
                                                </Button>
                                            </TableCell>
                                        </TableRow>
                                    ))
                                ) : (
                                    <TableRow>
                                        <TableCell colSpan={12} className="h-64 text-center">
                                            <div className="flex flex-col items-center justify-center space-y-3 opacity-40">
                                                <Package className="h-12 w-12 text-muted-foreground" />
                                                <div className="text-sm font-medium">No results found matching your criteria.</div>
                                                <Button variant="link" onClick={resetFilters} className="text-primary p-0 h-auto">Clear all filters</Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                )}
                            </TableBody>
                        </Table>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
                        <div className="flex items-center gap-4 text-xs text-muted-foreground font-medium">
                            <span>
                                Showing{' '}
                                <strong>{filteredData.length === 0 ? 0 : (currentPage - 1) * rowsPerPage + 1}</strong>
                                {' '}–{' '}
                                <strong>{Math.min(currentPage * rowsPerPage, filteredData.length)}</strong>
                                {' '}of{' '}
                                <strong>{filteredData.length}</strong> entries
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
                        <div className="flex gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={currentPage === 1}
                                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                                className="h-8 px-2 text-xs"
                            >
                                Previous
                            </Button>
                            <div className="hidden gap-1 sm:flex">
                                {getPageNumbers().map((page) => (
                                    <Button
                                        key={page}
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setCurrentPage(page)}
                                        className={`h-8 w-8 p-0 transition-colors ${
                                            page === currentPage
                                                ? 'bg-primary text-primary-foreground border-primary hover:bg-primary/90'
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
                                disabled={currentPage >= totalPages}
                                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                                className="h-8 px-2 text-xs hover:border-primary hover:text-primary"
                            >
                                Next
                            </Button>
                        </div>
                    </div>
                </CardContent>
            </Card>

            {/* Details Modal */}
            <ConsignmentDetailsDialog
                isOpen={isDetailsOpen}
                onClose={() => setIsDetailsOpen(false)}
                consignment={selectedConsignment}
                isAdmin={isAdmin}
            />

            <BillingRecordViewDialog
                open={!!selectedBillingRecord}
                onClose={() => {
                    setSelectedBillingRecord(null);
                    setSelectedBillParty(null);
                }}
                party={selectedBillParty as ComponentProps<typeof BillingRecordViewDialog>['party']}
                record={selectedBillingRecord as ComponentProps<typeof BillingRecordViewDialog>['record']}
                consignments={consignments as ComponentProps<typeof BillingRecordViewDialog>['consignments']}
                isAdmin={isAdmin}
                onEdit={() => {
                    if (!selectedBillParty?.id) return;
                    const partyId = selectedBillParty.id;
                    setSelectedBillingRecord(null);
                    setSelectedBillParty(null);
                    router.push(`/dashboard/ledger/${partyId}`);
                }}
            />
        </div>
    );
}
