'use client';

import React, { useState, useEffect, useMemo, use, useCallback } from 'react';
import Link from 'next/link';
import { PartyCbsActivity } from '@/components/features/ledger/PartyCbsActivity';
import { format } from 'date-fns';
import {
    applyLedgerCnsFilter,
    downloadPartyLedgerReportPdf,
    type LedgerCnsFilter,
    type PartyLedgerReportPayload,
} from '@/lib/ledgerReportPdf';
import {
    ArrowLeft, Package, TrendingUp, AlertCircle, DollarSign,
    Search, RotateCcw, Plus, FileText, Download,
    Truck, CheckCircle2, XCircle, CreditCard, Banknote, Building2,
    Loader2, Eye, Pencil, History
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageLoader } from '@/components/ui/loader';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
    Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { BillingRecordViewDialog, EditBillingDialog } from '@/components/features/ledger/BillingRecordDialogs';
import { AddBillingDialog } from '@/components/features/ledger/AddBillingDialog';
import { AddPaymentDialog } from '@/components/features/ledger/AddPaymentDialog';
import { ReassignPartyDialog } from '@/components/features/ledger/ReassignPartyDialog';
import {
    normalizeVehicleCancelItems,
    type BillingVehicleCancelItem,
} from '@/lib/billingVehicleCancel';
import { compareBillsBySerialDesc } from '@/lib/ledgerUi';
import { parseMoney, roundMoney, formatMoney } from '@/lib/money';
import { normalizeCnKey } from '@/lib/utils/cnKey';
import { makeInvalidCoveredCnStub } from '@/lib/utils/invalidCoveredCn';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Party {
    id: string; name: string; code: string; type: string;
    phone?: string; gstin?: string; address?: string; pincode?: string | null;
    branch_code?: string; branch_name?: string | null;
}

interface LedgerAccount {
    id: string; opening_balance: number; credit_limit: number;
    credit_days: number; notes?: string; opening_balance_note?: string;
    opening_balance_date?: string;
}

interface Summary {
    total_cns_amount: number;
    total_cns_count: number;
    total_extra_amount?: number;
    total_billed: number;
    total_paid: number;
    unbilled_amount: number;
    overbilled_amount?: number;
    outstanding: number;
    opening_balance: number;
    total_bills_count?: number;
}

interface Consignment {
    id: string; cn_no: string; bkg_date: string;
    invoice_no?: string;
    booking_branch: string; loading_point?: string; dest_branch: string; delivery_point?: string;
    no_of_pkg: number; total_qty?: number; is_loose?: boolean;
    actual_weight: number; charged_weight: number;
    load_unit: string; total_freight: number; basic_freight?: number; freight_rate?: number;
    unload_charges?: number; retention_charges?: number; extra_km_charges?: number;
    mhc_charges?: number; door_coll_charges?: number; door_del_charges?: number;
    traffic_challan_charges?: number;
    other_charges?: number; vehicle_no?: string; bkg_basis: string;
    goods_desc?: string; delivery_type?: string;
    /** True when this CN is cancelled/deleted/reassigned but still referenced by a bill */
    cancel_cn?: boolean;
    _ghost?: boolean;
    _invalid?: boolean;
}

interface BillingExtraChargeItem {
    label: string;
    amount: number;
}

interface BillingRecord {
    bill_type?: 'STANDARD' | 'SUPPLEMENTARY';
    parent_billing_record_id?: string;
    parent_bill_ref_no?: string;
    parent_bill_snapshot?: Record<string, unknown>;
    supplement_before?: Record<string, number>;
    supplement_after?: Record<string, number>;
    supplement_delta?: Record<string, number>;
    credited_amount?: number;
    credit_used_amount?: number;
    id: string; billing_date: string; billing_period_from?: string;
    billing_period_to?: string; amount: number; bill_ref_no?: string;
    narration: string; covered_cn_nos?: string[]; status: string;
    cn_total_amount?: number;
    added_other_charges_amount?: number;
    vehicle_cancel_items?: BillingVehicleCancelItem[];
    vehicle_cancel_charges_total?: number;
    consignment_snapshot?: Array<Record<string, unknown>>;
    extra_charge_items?: BillingExtraChargeItem[];
    settled_amount?: number;
    remaining_amount?: number;
    cancel_reason?: string; cancelled_at?: string;
    created_at?: string;
}

interface PaymentDeductionItem {
    label: string;
    amount: number;
}

interface PaymentBillAllocation {
    billing_record_id: string;
    settled_amount: number;
    received_amount: number;
    advance_amount?: number;
    deduction_items?: PaymentDeductionItem[];
}

interface PaymentReceipt {
    cbs_statement_id?: string;
    cbs_voucher_no?: string;
    id: string; receipt_date: string; amount: number;
    actual_received_amount?: number;
    payment_mode: string; reference_no?: string; bank_name?: string;
    narration?: string; status: string; reversal_reason?: string;
    reversed_at?: string;
    related_billing_record_ids?: string[];
    bill_allocations?: PaymentBillAllocation[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fmt = (n: number) =>
    formatMoney(n);

const fmtDate = (d?: string | null) => {
    if (!d) return '—';
    try { return format(new Date(d), 'dd/MM/yyyy'); } catch { return d; }
};

const BASIS_BADGE: Record<string, string> = {
    'TOPAY':       'bg-orange-50 text-orange-700 border-orange-200',
    'PAID':        'bg-emerald-50 text-emerald-700 border-emerald-200',
    'TO BE BILLED':'bg-blue-50 text-blue-700 border-blue-200',
};

const MODE_BADGE: Record<string, string> = {
    CASH:       'bg-emerald-50 text-emerald-700',
    CHEQUE:     'bg-blue-50 text-blue-700',
    NEFT:       'bg-indigo-50 text-indigo-700',
    RTGS:       'bg-purple-50 text-purple-700',
    UPI:        'bg-violet-50 text-violet-700',
    ADJUSTMENT: 'bg-slate-100 text-slate-700',
};

const getConsignmentExtraCharges = (
    consignment: Pick<Consignment, 'unload_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
) : number => {
    const chargeValues: Array<number | undefined> = [
        consignment.unload_charges,
        consignment.extra_km_charges,
        consignment.mhc_charges,
        consignment.door_coll_charges,
        consignment.door_del_charges,
        consignment.traffic_challan_charges,
        consignment.other_charges,
    ];

    return chargeValues.reduce<number>((sum, value) => sum + parseMoney(value), 0);
};

const getConsignmentBaseFreight = (
    consignment: Pick<Consignment, 'basic_freight' | 'total_freight' | 'retention_charges' | 'unload_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
) : number => {
    const baseFreight = parseMoney(consignment.basic_freight);
    if (baseFreight > 0) return baseFreight;

    const totalFreight = parseMoney(consignment.total_freight);
    const detention = parseMoney(consignment.retention_charges);
    const extraCharges = getConsignmentExtraCharges(consignment);
    // Never fall back to total_freight — that double-counts Extra KM / other charges
    // when basic_freight is 0 (e.g. extra-only CN lines).
    return Math.max(0, totalFreight - detention - extraCharges);
};

const getConsignmentChargeBreakdown = (
    consignment: Pick<Consignment, 'basic_freight' | 'total_freight' | 'unload_charges' | 'retention_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
) => {
    const freight = getConsignmentBaseFreight(consignment);
    const unloading = parseMoney(consignment.unload_charges);
    const detention = parseMoney(consignment.retention_charges);
    const extraKm = parseMoney(consignment.extra_km_charges);
    const loading = parseMoney(consignment.mhc_charges);
    const doorCollection = parseMoney(consignment.door_coll_charges);
    const doorDelivery = parseMoney(consignment.door_del_charges);
    const trafficChallan = parseMoney(consignment.traffic_challan_charges);
    const other = parseMoney(consignment.other_charges);
    const total = parseMoney(consignment.total_freight) || (
        freight
        + unloading
        + detention
        + extraKm
        + loading
        + doorCollection
        + doorDelivery
        + trafficChallan
        + other
    );

    return {
        freight,
        unloading,
        detention,
        extraKm,
        loading,
        doorCollection,
        doorDelivery,
        trafficChallan,
        other,
        total,
    };
};


const buildSettledBillAmountMap = (paymentReceipts: PaymentReceipt[]) => {
    const billSettledMap = new Map<string, number>();

    paymentReceipts
        .filter((receipt) => receipt.status === 'ACTIVE')
        .forEach((receipt) => {
            if ((receipt.bill_allocations || []).length > 0) {
                receipt.bill_allocations?.forEach((allocation) => {
                    billSettledMap.set(
                        allocation.billing_record_id,
                        roundMoney((billSettledMap.get(allocation.billing_record_id) || 0) + parseMoney(allocation.settled_amount))
                    );
                });
                return;
            }

            if ((receipt.related_billing_record_ids || []).length === 1) {
                const billId = receipt.related_billing_record_ids?.[0];
                if (!billId) return;
                billSettledMap.set(
                    billId,
                    roundMoney((billSettledMap.get(billId) || 0) + parseMoney(receipt.amount))
                );
            }
        });

    return billSettledMap;
};

const toDateInputValue = (value: Date) => format(value, 'yyyy-MM-dd');

const getCurrentFinancialYearStart = (value = new Date()) => (
    value.getMonth() >= 3 ? value.getFullYear() : value.getFullYear() - 1
);

const getMonthlyDateRange = (year: number, month: number) => {
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0);

    return {
        from: toDateInputValue(startDate),
        to: toDateInputValue(endDate),
        label: `${format(startDate, 'MMMM yyyy')}`,
    };
};

const getQuarterDateRange = (financialYearStart: number, quarter: number) => {
    const quarterOffsets = {
        1: { startMonth: 3, endMonth: 5, yearOffset: 0, label: 'Q1 (Apr-Jun)' },
        2: { startMonth: 6, endMonth: 8, yearOffset: 0, label: 'Q2 (Jul-Sep)' },
        3: { startMonth: 9, endMonth: 11, yearOffset: 0, label: 'Q3 (Oct-Dec)' },
        4: { startMonth: 0, endMonth: 2, yearOffset: 1, label: 'Q4 (Jan-Mar)' },
    } as const;

    const config = quarterOffsets[quarter as keyof typeof quarterOffsets] || quarterOffsets[1];
    const startDate = new Date(financialYearStart + config.yearOffset, config.startMonth, 1);
    const endDate = new Date(financialYearStart + config.yearOffset, config.endMonth + 1, 0);

    return {
        from: toDateInputValue(startDate),
        to: toDateInputValue(endDate),
        label: `${config.label} FY ${financialYearStart}-${String(financialYearStart + 1).slice(-2)}`,
    };
};

const getFinancialYearDateRange = (financialYearStart: number) => {
    const startDate = new Date(financialYearStart, 3, 1);
    const endDate = new Date(financialYearStart + 1, 3, 0);

    return {
        from: toDateInputValue(startDate),
        to: toDateInputValue(endDate),
        label: `FY ${financialYearStart}-${String(financialYearStart + 1).slice(-2)}`,
    };
};

// ─── KPI Card ─────────────────────────────────────────────────────────────────

function KpiCard({
    label, value, icon: Icon, iconBg, iconActiveBg, valueClass, sub, onClick, active, activeSub, activeRingClass,
}: {
    label: string; value: string; icon: React.ComponentType<{ className?: string }>; iconBg: string;
    iconActiveBg?: string; valueClass?: string; sub?: string; onClick?: () => void;
    active?: boolean; activeSub?: string; activeRingClass?: string;
}) {
    const isClickable = !!onClick;
    const ringClass = activeRingClass || 'ring-primary/20 border-primary';
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={!isClickable}
            className={[
                'text-left w-full rounded-xl bg-white shadow-md transition-all duration-150 border-2 focus:outline-none',
                isClickable ? 'cursor-pointer hover:shadow-lg hover:-translate-y-0.5' : 'cursor-default',
                active ? `${ringClass} ring-2` : 'border-transparent',
            ].join(' ')}
        >
            <div className="p-4">
                <div className="flex items-start gap-3">
                    <div className={`h-10 w-10 rounded-lg flex items-center justify-center shrink-0 transition-colors ${active && iconActiveBg ? iconActiveBg : iconBg}`}>
                        <Icon className={`h-5 w-5 ${active && iconActiveBg ? 'text-white' : ''}`} />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-wide leading-tight">{label}</p>
                        <p className={`text-xl font-black mt-0.5 leading-tight ${valueClass || 'text-foreground'}`}>{value}</p>
                        {active && activeSub
                            ? <p className="text-[10px] font-semibold mt-0.5 text-primary">● {activeSub}</p>
                            : sub && <p className="text-[10px] text-muted-foreground mt-0.5">{sub}</p>}
                    </div>
                </div>
            </div>
        </button>
    );
}

function LedgerReportDownloadDialog({
    open,
    onClose,
    reportPayload,
    isDownloading,
    onDownload,
}: {
    open: boolean;
    onClose: () => void;
    reportPayload: PartyLedgerReportPayload | null;
    isDownloading: boolean;
    onDownload: (filter: LedgerCnsFilter) => Promise<void>;
}) {
    const [filter, setFilter] = useState<LedgerCnsFilter>('all');

    const counts = useMemo(() => {
        if (!reportPayload) {
            return { all: 0, billed: 0, unbilled: 0 };
        }
        const billed = reportPayload.cnsRows.filter((row) => row.billStatus === 'BILLED').length;
        return {
            all: reportPayload.cnsRows.length,
            billed,
            unbilled: reportPayload.cnsRows.length - billed,
        };
    }, [reportPayload]);

    const filteredCount = filter === 'all' ? counts.all : filter === 'billed' ? counts.billed : counts.unbilled;

    const handleDownload = async () => {
        if (filteredCount === 0) {
            toast.error(`No ${filter === 'billed' ? 'billed' : filter === 'unbilled' ? 'unbilled' : ''} CNS entries for the selected period`);
            return;
        }
        await onDownload(filter);
    };

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next && !isDownloading) onClose(); }}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Download className="h-4 w-4" /> Download Ledger Report
                    </DialogTitle>
                    <DialogDescription>
                        Choose which consignments to include in the PDF for this period.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 mt-2">
                    <div className="space-y-1.5">
                        <Label className="text-xs font-bold uppercase text-muted-foreground">CNS entries</Label>
                        <Select
                            value={filter}
                            onValueChange={(value: LedgerCnsFilter) => setFilter(value)}
                            disabled={isDownloading}
                        >
                            <SelectTrigger className="h-9">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="billed">Billed CNS ({counts.billed})</SelectItem>
                                <SelectItem value="unbilled">Unbilled CNS ({counts.unbilled})</SelectItem>
                                <SelectItem value="all">All CNS ({counts.all})</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        {filteredCount} consignment{filteredCount === 1 ? '' : 's'} will be included.
                    </p>
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={onClose} disabled={isDownloading}>Cancel</Button>
                        <Button onClick={() => void handleDownload()} disabled={isDownloading || filteredCount === 0} className="gap-2">
                            {isDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                            Download PDF
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

// ─── CancelDialog ─────────────────────────────────────────────────────────────

function CancelDialog({
    open, onClose, title, onConfirm, requireReason = true,
}: { open: boolean; onClose: () => void; title: string; onConfirm: (reason: string) => Promise<void>; requireReason?: boolean }) {
    const [reason, setReason] = useState('');
    const [loading, setLoading] = useState(false);

    const handle = async () => {
        if (requireReason && !reason.trim()) { toast.error('Reason is required'); return; }
        setLoading(true);
        await onConfirm(reason.trim());
        setLoading(false);
        setReason('');
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle className="text-destructive flex items-center gap-2">
                        <XCircle className="h-4 w-4" /> {title}
                    </DialogTitle>
                </DialogHeader>
                <div className="space-y-4 mt-2">
                    {requireReason && <div className="space-y-1.5">
                        <Label className="text-xs font-bold uppercase text-muted-foreground">Reason *</Label>
                        <Input placeholder="Enter reason..." value={reason} onChange={e => setReason(e.target.value)} className="h-9" />
                    </div>}
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={onClose} disabled={loading}>Back</Button>
                        <Button variant="destructive" onClick={handle} disabled={loading || (requireReason && !reason.trim())} className="gap-2">
                            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                            Confirm
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function PartyLedgerPage({ params }: { params: Promise<{ partyId: string }> }) {
    const { partyId } = use(params);
    const currentDate = useMemo(() => new Date(), []);
    const currentFinancialYearStart = useMemo(() => getCurrentFinancialYearStart(currentDate), [currentDate]);

    const [data, setData] = useState<{
        party: Party | null;
        account: LedgerAccount | null;
        summary: Summary;
        consignments: Consignment[];
        all_consignments: Consignment[];
        /** Live CNs not covered by any active bill, including bills hidden by branch RLS. */
        billable_consignments: Consignment[];
        global_cn_coverage_counts?: Record<string, number>;
        /** CNs that are covered by active bills of this party but are no longer in the live CN list (cancelled/deleted/reassigned). */
        ghost_consignments: Consignment[];
        billing_records: BillingRecord[];
        payment_receipts: PaymentReceipt[];
        all_billing_records: BillingRecord[];
        all_payment_receipts: PaymentReceipt[];
    }>({
        party: null, account: null,
        summary: { total_cns_amount: 0, total_cns_count: 0, total_extra_amount: 0, total_billed: 0, total_paid: 0, unbilled_amount: 0, overbilled_amount: 0, outstanding: 0, opening_balance: 0, total_bills_count: 0 },
        consignments: [], all_consignments: [], billable_consignments: [], ghost_consignments: [], billing_records: [], payment_receipts: [], all_billing_records: [], all_payment_receipts: [],
    });
    const [isLoading, setIsLoading] = useState(true);
    const [isAdmin, setIsAdmin] = useState(false);

    // Filters
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [reportPreset, setReportPreset] = useState<'custom' | 'monthly' | 'quarterly' | 'yearly'>('custom');
    const [reportYear, setReportYear] = useState(currentDate.getFullYear());
    const [reportQuarterYear, setReportQuarterYear] = useState(currentFinancialYearStart);
    const [reportMonth, setReportMonth] = useState(currentDate.getMonth() + 1);
    const [reportQuarter, setReportQuarter] = useState(currentDate.getMonth() >= 3 ? Math.floor((currentDate.getMonth() - 3) / 3) + 1 : 4);
    const [cnsSearch, setCnsSearch] = useState('');
    const [billingSearch, setBillingSearch] = useState('');
    const [billingDateFrom, setBillingDateFrom] = useState('');
    const [billingDateTo, setBillingDateTo] = useState('');
    const [isDownloadingReport, setIsDownloadingReport] = useState(false);
    const [showLedgerDownloadDialog, setShowLedgerDownloadDialog] = useState(false);
    const [activeTab, setActiveTab] = useState<'cns' | 'billing' | 'payments' | 'cbs' | 'monthly' | 'vehicle-cancellations'>('cns');
    const [cnsBillFilter, setCnsBillFilter] = useState<'all' | 'billed' | 'unbilled'>('all');

    const handleKpiClick = (kpi: 'cns' | 'billed' | 'unbilled' | 'paid' | 'outstanding') => {
        switch (kpi) {
            case 'cns':
                if (activeTab === 'cns' && cnsBillFilter === 'all') { setCnsBillFilter('all'); }
                else { setActiveTab('cns'); setCnsBillFilter('all'); }
                break;
            case 'billed':
                setActiveTab('billing');
                break;
            case 'unbilled':
                if (activeTab === 'cns' && cnsBillFilter === 'unbilled') { setCnsBillFilter('all'); setActiveTab('cns'); }
                else { setActiveTab('cns'); setCnsBillFilter('unbilled'); }
                break;
            case 'paid':
                setActiveTab('payments');
                break;
            case 'outstanding':
                setActiveTab('billing');
                break;
        }
    };

    // Dialogs
    const [showBillingDialog, setShowBillingDialog] = useState(false);
    const [showPaymentDialog, setShowPaymentDialog] = useState(false);
    const [cancelTarget, setCancelTarget] = useState<{ type: 'billing' | 'payment'; id: string } | null>(null);
    const [selectedBillingRecord, setSelectedBillingRecord] = useState<BillingRecord | null>(null);
    const [editingBillingRecord, setEditingBillingRecord] = useState<BillingRecord | null>(null);
    const [editingPaymentReceipt, setEditingPaymentReceipt] = useState<PaymentReceipt | null>(null);
    const [reassignBillingTarget, setReassignBillingTarget] = useState<BillingRecord | null>(null);
    const [reassignPaymentTarget, setReassignPaymentTarget] = useState<PaymentReceipt | null>(null);

    const fetchData = useCallback(async () => {
        setIsLoading(true);
        try {
            const params = new URLSearchParams();
            if (dateFrom) params.set('dateFrom', dateFrom);
            if (dateTo) params.set('dateTo', dateTo);

            const res = await fetch(`/api/ledger/${partyId}?${params.toString()}`);
            if (!res.ok) throw new Error('Failed to fetch');
            const json = await res.json();
            // Mark ghost CNs so the UI can show a warning indicator on them
            if (Array.isArray(json.ghost_consignments)) {
                json.ghost_consignments = json.ghost_consignments.map((c: Consignment) => ({ ...c, _ghost: true }));
            }
            setData(json);
        } catch (err) {
            console.error(err);
            // Do not leave a stale billable list available when global coverage
            // verification fails. The database guard still blocks duplicates,
            // but the create picker should also fail closed.
            setData((current) => ({ ...current, billable_consignments: [] }));
            toast.error('Failed to load ledger data');
        } finally {
            setIsLoading(false);
        }
    }, [partyId, dateFrom, dateTo]);

    useEffect(() => { void fetchData(); }, [fetchData]);

    useEffect(() => {
        fetch('/api/auth/me')
            .then(r => r.json())
            .then(r => setIsAdmin(r?.data?.role === 'admin'))
            .catch(console.error);
    }, []);

    useEffect(() => {
        if (reportPreset === 'custom') return;

        const range = reportPreset === 'monthly'
            ? getMonthlyDateRange(reportYear, reportMonth)
            : reportPreset === 'quarterly'
                ? getQuarterDateRange(reportQuarterYear, reportQuarter)
                : getFinancialYearDateRange(reportQuarterYear);

        setDateFrom(range.from);
        setDateTo(range.to);
    }, [reportMonth, reportPreset, reportQuarter, reportQuarterYear, reportYear]);

    const reportPeriodLabel = useMemo(() => {
        if (reportPreset === 'monthly') {
            return getMonthlyDateRange(reportYear, reportMonth).label;
        }

        if (reportPreset === 'quarterly') {
            return getQuarterDateRange(reportQuarterYear, reportQuarter).label;
        }

        if (reportPreset === 'yearly') {
            return getFinancialYearDateRange(reportQuarterYear).label;
        }

        if (dateFrom || dateTo) {
            const fmtPeriodDate = (d: string) => { const [y, m, dd] = d.split('-'); return `${dd}-${m}-${y}`; };
            const from = dateFrom ? fmtPeriodDate(dateFrom) : 'Start';
            const to = dateTo ? fmtPeriodDate(dateTo) : 'End';
            return `${from} to ${to}`;
        }

        return 'All Dates';
    }, [dateFrom, dateTo, reportMonth, reportPreset, reportQuarter, reportQuarterYear, reportYear]);

    const monthOptions = useMemo(
        () => Array.from({ length: 12 }, (_, index) => ({
            value: String(index + 1),
            label: format(new Date(2026, index, 1), 'MMMM'),
        })),
        []
    );

    const reportYearOptions = useMemo(
        () => Array.from({ length: 6 }, (_, index) => currentDate.getFullYear() - 3 + index),
        [currentDate]
    );

    const financialYearOptions = useMemo(
        () => Array.from({ length: 6 }, (_, index) => currentFinancialYearStart - 3 + index),
        [currentFinancialYearStart]
    );

    const handleCancelBilling = async (reason: string) => {
        if (!cancelTarget) return;
        try {
            const res = await fetch(`/api/ledger/${partyId}/billing/${cancelTarget.id}/cancel`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cancel_reason: reason }),
            });
            if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
            toast.success('Billing record cancelled');
            fetchData();
        } catch (err: unknown) { toast.error(err instanceof Error ? err.message : 'Failed to cancel billing record'); }
        setCancelTarget(null);
    };

    const handleReversePayment = async (reason: string) => {
        if (!cancelTarget) return;
        try {
            const res = await fetch(`/api/ledger/${partyId}/payments/${cancelTarget.id}/reverse`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reversal_reason: reason }),
            });
            if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
            toast.success('Payment soft-deleted. Excluded from ledger totals.');
            fetchData();
        } catch (err: unknown) { toast.error(err instanceof Error ? err.message : 'Failed to delete payment'); }
        setCancelTarget(null);
    };

    // Monthly summary (computed client-side from CNS + billing records + payments)
    const monthlySummary = useMemo(() => {
        const map: Record<string, { month: string; cns_count: number; cns_amount: number; billed: number; cn_billed: number; paid: number }> = {};

        data.consignments.forEach(c => {
            const m = c.bkg_date?.slice(0, 7) || 'unknown';
            if (!map[m]) map[m] = { month: m, cns_count: 0, cns_amount: 0, billed: 0, cn_billed: 0, paid: 0 };
            map[m].cns_count += 1;
            map[m].cns_amount += parseFloat(String(c.total_freight)) || 0;
        });

        data.billing_records.forEach(b => {
            const m = b.billing_date?.slice(0, 7) || 'unknown';
            if (!map[m]) map[m] = { month: m, cns_count: 0, cns_amount: 0, billed: 0, cn_billed: 0, paid: 0 };
            map[m].billed += parseFloat(String(b.amount)) || 0;
            map[m].cn_billed += parseFloat(String(b.cn_total_amount == null ? b.amount : b.cn_total_amount)) || 0;
        });

        data.payment_receipts.forEach(p => {
            const m = p.receipt_date?.slice(0, 7) || 'unknown';
            if (!map[m]) map[m] = { month: m, cns_count: 0, cns_amount: 0, billed: 0, cn_billed: 0, paid: 0 };
            map[m].paid += parseFloat(String(p.amount)) || 0;
        });

        return Object.values(map).sort((a, b) => b.month.localeCompare(a.month));
    }, [data]);

    const vehicleCancellationRows = useMemo(() => (
        data.billing_records.flatMap((record) => {
            const items = normalizeVehicleCancelItems(record.vehicle_cancel_items);
            return items.map((item, index) => ({
                id: `${record.id}-${index}`,
                billRef: record.bill_ref_no || '—',
                billDate: record.billing_date,
                billStatus: record.status,
                vehicleNo: item.vehicle_no,
                fromStation: item.from_station || '—',
                toStation: item.to_station || '—',
                cancellationDate: item.cancellation_date,
                charges: item.charges,
            }));
        })
    ), [data.billing_records]);

    const reportPayload = useMemo(() => {
        if (!data.party) return null;

        // Use API-filtered CNS (by bkg_date). Bill/payment rows in the PDF table
        // also use the date-filtered arrays, but the SUMMARY TOTALS are based on
        // bills that actually cover the period's CNS (regardless of billing_date).
        const reportConsignments = data.consignments;
        const reportBillingRecords = data.billing_records;
        const reportPaymentReceipts = data.payment_receipts;

        const totalCnsAmount = roundMoney(reportConsignments.reduce((sum, record) => sum + parseMoney(record.total_freight), 0));
        const openingBalance = roundMoney(parseMoney(data.account?.opening_balance));
        const billingLookup = new Map(
            data.all_billing_records
                .filter((record) => record.status === 'ACTIVE')
                .map((record) => [record.id, record])
        );
        const settledBillAmountMap = buildSettledBillAmountMap(
            data.all_payment_receipts.filter((record) => record.status === 'ACTIVE')
        );
        const activeBillByCn = new Map<string, BillingRecord>();

        data.all_billing_records.forEach((record) => {
            if (record.status !== 'ACTIVE') return;
            (record.covered_cn_nos || []).forEach((cnNo) => {
                const normalizedCnNo = normalizeCnKey(cnNo);
                if (!normalizedCnNo) return;
                activeBillByCn.set(normalizedCnNo, record);
            });
        });

        const cnsRows = reportConsignments.map((record) => {
            const activeBill = activeBillByCn.get(normalizeCnKey(record.cn_no));
            const billPaidAmount = roundMoney(activeBill ? settledBillAmountMap.get(activeBill.id) || 0 : 0);
            const billAmount = roundMoney(parseMoney(activeBill?.amount));
            const charges = getConsignmentChargeBreakdown(record);
            const chargedWeight = parseMoney(record.charged_weight) || parseMoney(record.actual_weight);

            return {
                cnNo: record.cn_no,
                date: fmtDate(record.bkg_date),
                bkgDateIso: (record.bkg_date || '').slice(0, 10),
                invoiceNo: record.invoice_no || record.cn_no,
                vehicleNo: record.vehicle_no || '—',
                route: `${record.loading_point || record.booking_branch || '—'} -> ${record.delivery_point || record.dest_branch || '—'}`,
                loadingStation: record.loading_point || record.booking_branch || '—',
                destination: record.delivery_point || record.dest_branch || '—',
                chargeWeight: chargedWeight > 0 ? `${fmt(chargedWeight)} ${record.load_unit || ''}`.trim() : '—',
                rate: roundMoney(parseMoney(record.freight_rate)),
                basis: record.bkg_basis,
                freight: roundMoney(charges.freight),
                detention: roundMoney(charges.detention),
                loading: roundMoney(charges.loading),
                unloading: roundMoney(charges.unloading),
                extraKm: roundMoney(charges.extraKm),
                trafficChallan: roundMoney(charges.trafficChallan),
                otherCharges: roundMoney(charges.other + charges.doorCollection + charges.doorDelivery),
                totalAmount: roundMoney(charges.total),
                billedOnBill: activeBill?.bill_ref_no || null,
                billDateIso: (activeBill?.billing_date || '').slice(0, 10) || undefined,
                billStatus: activeBill ? 'BILLED' as const : 'UNBILLED' as const,
                billAmount,
                billPaidAmount,
                billBalance: roundMoney(Math.max(billAmount - billPaidAmount, 0)),
            };
        });

        // Total Billed / Paid are computed from cnsRows by deduplicating bills the
        // same way the PDF table renders them (each bill cell appears once via
        // rowspan). This guarantees the on-screen KPI tiles, the PDF tiles, and the
        // TOTAL row at the bottom of the CNS table always add up to the same number
        // as the visible Bill Amt / Received columns above them.
        const distinctBillTotals = (() => {
            const bills = new Map<string, { billed: number; paid: number }>();
            cnsRows.forEach((row, index) => {
                if (row.billStatus !== 'BILLED') return;
                const refKey = String(row.billedOnBill == null ? '' : row.billedOnBill).trim();
                const dedupKey = refKey || `__row_${index}`;
                if (bills.has(dedupKey)) return;
                bills.set(dedupKey, {
                    billed: row.billAmount,
                    paid: row.billPaidAmount,
                });
            });

            let billed = 0;
            let paid = 0;
            bills.forEach((entry) => {
                billed += entry.billed;
                paid += entry.paid;
            });

            return {
                billed: roundMoney(billed),
                paid: roundMoney(paid),
            };
        })();

        const totalBilled = distinctBillTotals.billed;
        const totalPaid = distinctBillTotals.paid;
        const totalExtraAmount = roundMoney(
            reportBillingRecords.reduce((sum, record) => {
                const explicit =
                    parseMoney(record.added_other_charges_amount)
                    + parseMoney(record.vehicle_cancel_charges_total);
                if (explicit > 0) return sum + explicit;
                const inferred = parseMoney(record.amount) - parseMoney(record.cn_total_amount);
                return sum + (inferred > 0 ? inferred : 0);
            }, 0),
        );
        const gap = roundMoney(totalCnsAmount + totalExtraAmount - totalBilled);

        const billRows = reportBillingRecords.map((record) => {
            const billedAmount = roundMoney(parseMoney(record.amount));
            const paidAmount = roundMoney(settledBillAmountMap.get(record.id) || 0);

            return {
                billNo: record.bill_ref_no || '—',
                date: fmtDate(record.billing_date),
                coveredCns: (record.covered_cn_nos || []).join(', ') || '—',
                cnCount: (record.covered_cn_nos || []).length,
                cnTotal: roundMoney(parseMoney(record.cn_total_amount)),
                billedAmount,
                paidAmount,
                balance: roundMoney(Math.max(billedAmount - paidAmount, 0)),
                status: record.status,
            };
        });

        const paymentRows = reportPaymentReceipts.map((record) => ({
            date: fmtDate(record.receipt_date),
            mode: record.payment_mode || '—',
            reference: record.reference_no || '—',
            linkedBills: ((record.bill_allocations || []).length > 0
                ? (record.bill_allocations || [])
                    .map((allocation) => billingLookup.get(allocation.billing_record_id)?.bill_ref_no || billingLookup.get(allocation.billing_record_id)?.id.slice(0, 8).toUpperCase() || '—')
                    .join(', ')
                : (record.related_billing_record_ids || [])
                    .map((id) => billingLookup.get(id)?.bill_ref_no || billingLookup.get(id)?.id.slice(0, 8).toUpperCase() || '—')
                    .join(', ')) || '—',
            amount: roundMoney(parseMoney(record.cbs_statement_id ? record.amount : (record.actual_received_amount == null ? record.amount : record.actual_received_amount))),
            status: record.status,
        }));
        const billedRows = cnsRows.filter((record) => record.billStatus === 'BILLED');
        const unbilledRows = cnsRows.filter((record) => record.billStatus !== 'BILLED');
        const billedCnsAmount = roundMoney(billedRows.reduce((sum, row) => sum + row.totalAmount, 0));
        const unbilledCnsAmount = roundMoney(unbilledRows.reduce((sum, row) => sum + row.totalAmount, 0));

        return {
            party: data.party,
            periodLabel: reportPeriodLabel,
            summary: {
                openingBalance,
                totalCnsAmount,
                totalCnsCount: reportConsignments.length,
                billedCnsCount: billedRows.length,
                billedCnsAmount,
                unbilledCnsCount: unbilledRows.length,
                unbilledCnsAmount,
                totalBilledAmount: totalBilled,
                totalPaid,
                outstanding: roundMoney(openingBalance + totalBilled - totalPaid),
                overbilledAmount: Math.max(-gap, 0),
            },
            cnsRows,
            billRows,
            paymentRows,
        };
    }, [data.account?.opening_balance, data.all_billing_records, data.all_payment_receipts, data.billing_records, data.consignments, data.party, data.payment_receipts, reportPeriodLabel]);

    const filteredBillingRecords = useMemo(() => {
        const query = billingSearch.trim().toLowerCase();
        return data.billing_records.filter((record) => {
            const billingDate = record.billing_date?.slice(0, 10) || '';
            if (billingDateFrom && billingDate < billingDateFrom) {
                return false;
            }
            if (billingDateTo && billingDate > billingDateTo) {
                return false;
            }

            if (!query) return true;

            const haystack = [
                record.bill_ref_no || '',
                record.narration || '',
                (record.covered_cn_nos || []).join(' '),
                data.party?.name || '',
                data.party?.code || '',
            ].join(' ').toLowerCase();

            return haystack.includes(query);
        }).sort(compareBillsBySerialDesc);
    }, [billingSearch, billingDateFrom, billingDateTo, data.billing_records, data.party?.code, data.party?.name]);

    const billableConsignments = useMemo(() => {
        if (Array.isArray(data.billable_consignments)) {
            return data.billable_consignments;
        }

        // Compatibility fallback for an older API response.
        // Build the set of billed CN nos from ALL billing records (not date-filtered).
        // Normalize both sides to uppercase+trim to guard against any casing differences.
        const billedCnNos = new Set<string>();
        data.all_billing_records.forEach((record) => {
            if (record.status !== 'ACTIVE') return;
            (record.covered_cn_nos || []).forEach((cnNo) => {
                const normalized = normalizeCnKey(cnNo);
                if (normalized) billedCnNos.add(normalized);
            });
        });
        // Use all_consignments (not the date-filtered list) so unbilled CNs from
        // any period are available for billing, regardless of the current date filter.
        return data.all_consignments.filter(
            (consignment) => !billedCnNos.has(normalizeCnKey(consignment.cn_no)),
        );
    }, [data.all_billing_records, data.all_consignments, data.billable_consignments]);

    // For editing a specific bill, the picker should show:
    //   • This bill's own covered CNs (so the user can add/remove them)
    //   • Any other unbilled party CNs (so the user can expand coverage)
    //   • Ghost CNs: covered by this bill but no longer in the live CN list (cancelled/deleted/reassigned)
    // It must NOT show CNs already covered by a *different* active bill.
    const editableBillingConsignments = useMemo(() => {
        if (!editingBillingRecord) return data.all_consignments;
        const editingId = editingBillingRecord.id;
        const coverageCounts = new Map(
            Object.entries(data.global_cn_coverage_counts || {}).map(([cnNo, count]) => [
                normalizeCnKey(cnNo),
                Number(count) || 0,
            ]),
        );
        if (!data.global_cn_coverage_counts) {
            data.all_billing_records.forEach((record) => {
                if (record.status !== 'ACTIVE') return;
                new Set((record.covered_cn_nos || []).map(normalizeCnKey)).forEach((key) => {
                    coverageCounts.set(key, (coverageCounts.get(key) || 0) + 1);
                });
            });
        }
        const editingRecord = data.all_billing_records.find((record) => record.id === editingId)
            || editingBillingRecord;
        (editingRecord.covered_cn_nos || []).forEach((cnNo) => {
            const key = normalizeCnKey(cnNo);
            coverageCounts.set(key, Math.max((coverageCounts.get(key) || 0) - 1, 0));
        });
        const liveCns = data.all_consignments.filter(
            (consignment) => (coverageCounts.get(normalizeCnKey(consignment.cn_no)) || 0) === 0,
        );

        // Also include ghost CNs that are covered by this specific bill so the
        // user can see and deselect them (they are cancelled/deleted/reassigned).
        const editingCoveredCnNos = new Set(
            (editingBillingRecord.covered_cn_nos || []).map(normalizeCnKey),
        );
        const liveCnNoSet = new Set(liveCns.map((c) => normalizeCnKey(c.cn_no)));
        const relevantGhosts = data.ghost_consignments.filter(
            (c) => editingCoveredCnNos.has(normalizeCnKey(c.cn_no))
                && !liveCnNoSet.has(normalizeCnKey(c.cn_no)),
        );
        const ghostKeys = new Set(relevantGhosts.map((c) => normalizeCnKey(c.cn_no)));
        const orphanRows = (editingBillingRecord.covered_cn_nos || [])
            .filter((cnNo) => {
                const key = normalizeCnKey(cnNo);
                return Boolean(key) && !liveCnNoSet.has(key) && !ghostKeys.has(key);
            })
            .map((cnNo) => makeInvalidCoveredCnStub(cnNo) as Consignment);

        const extraRows = [...orphanRows, ...relevantGhosts];
        return extraRows.length > 0 ? [...extraRows, ...liveCns] : liveCns;
    }, [data.all_billing_records, data.all_consignments, data.ghost_consignments, data.global_cn_coverage_counts, editingBillingRecord]);

    const consignmentBillingMap = useMemo(() => {
        const recordsByCn = new Map<string, { status: 'BILLED'; billRef: string }>();

        data.all_billing_records.forEach((record) => {
            if (record.status !== 'ACTIVE') return;
            (record.covered_cn_nos || []).forEach((cnNo) => {
                const normalizedCnNo = normalizeCnKey(cnNo);
                if (!normalizedCnNo) return;

                const billRef = record.bill_ref_no || record.id.slice(0, 8).toUpperCase();
                recordsByCn.set(normalizedCnNo, { status: 'BILLED', billRef });
            });
        });

        Object.entries(data.global_cn_coverage_counts || {}).forEach(([cnNo, count]) => {
            const normalizedCnNo = normalizeCnKey(cnNo);
            if (Number(count) > 0 && !recordsByCn.has(normalizedCnNo)) {
                recordsByCn.set(normalizedCnNo, { status: 'BILLED', billRef: 'Active bill' });
            }
        });

        return recordsByCn;
    }, [data.all_billing_records, data.global_cn_coverage_counts]);

    const filteredConsignments = useMemo(() => {
        const query = cnsSearch.trim().toLowerCase();
        let list = data.consignments;

        if (cnsBillFilter !== 'all') {
            const billedCns = new Set(
                Object.entries(data.global_cn_coverage_counts || {})
                    .filter(([, count]) => Number(count) > 0)
                    .map(([cnNo]) => normalizeCnKey(cnNo)),
            );
            if (!data.global_cn_coverage_counts) {
                data.all_billing_records.forEach((record) => {
                    if (record.status !== 'ACTIVE') return;
                    (record.covered_cn_nos || []).forEach((cnNo) => billedCns.add(normalizeCnKey(cnNo)));
                });
            }
            if (cnsBillFilter === 'billed') list = list.filter(c => billedCns.has(normalizeCnKey(c.cn_no)));
            if (cnsBillFilter === 'unbilled') list = list.filter(c => !billedCns.has(normalizeCnKey(c.cn_no)));
        }

        if (query) {
            list = list.filter((c) =>
                String(c.cn_no || '').toLowerCase().includes(query) ||
                String(c.goods_desc || '').toLowerCase().includes(query)
            );
        }

        // Base stable chronological sort (booking date descending, then CN no descending)
        const sortedBase = [...list].sort((a, b) => {
            const dateA = a.bkg_date || '';
            const dateB = b.bkg_date || '';
            if (dateA !== dateB) return dateB.localeCompare(dateA);
            return String(b.cn_no).localeCompare(String(a.cn_no));
        });

        // Group consecutive rows sharing the same active bill number
        const processed = new Set<string>();
        const groupedList: typeof list = [];

        sortedBase.forEach((c) => {
            if (processed.has(c.cn_no)) return;

            groupedList.push(c);
            processed.add(c.cn_no);

            const billing = consignmentBillingMap.get(normalizeCnKey(c.cn_no));
            const isBilled = billing?.status === 'BILLED' && billing.billRef;

            if (isBilled) {
                const billRef = billing.billRef;
                sortedBase.forEach((item) => {
                    if (!processed.has(item.cn_no)) {
                        const itemBilling = consignmentBillingMap.get(normalizeCnKey(item.cn_no));
                        if (itemBilling?.status === 'BILLED' && itemBilling.billRef === billRef) {
                            groupedList.push(item);
                            processed.add(item.cn_no);
                        }
                    }
                });
            }
        });

        return groupedList;
    }, [cnsSearch, cnsBillFilter, data.consignments, data.all_billing_records, data.global_cn_coverage_counts, consignmentBillingMap]);

    const billCellMeta = useMemo(() => {
        const meta = filteredConsignments.map(() => ({ showMerged: true, rowSpan: 1 }));
        let index = 0;

        while (index < filteredConsignments.length) {
            const current = filteredConsignments[index];
            const billing = consignmentBillingMap.get(normalizeCnKey(current.cn_no));
            const isBilled = billing?.status === 'BILLED' && billing.billRef;

            if (!isBilled) {
                index += 1;
                continue;
            }

            const billRef = billing.billRef;
            let end = index + 1;
            while (end < filteredConsignments.length) {
                const next = filteredConsignments[end];
                const nextBilling = consignmentBillingMap.get(normalizeCnKey(next.cn_no));
                if (nextBilling?.status === 'BILLED' && nextBilling.billRef === billRef) {
                    end += 1;
                } else {
                    break;
                }
            }

            const span = end - index;
            meta[index] = { showMerged: true, rowSpan: span };
            for (let follow = index + 1; follow < end; follow++) {
                meta[follow] = { showMerged: false, rowSpan: 0 };
            }

            index = end;
        }

        return meta;
    }, [filteredConsignments, consignmentBillingMap]);

    const billingSettledAmountMap = useMemo(
        () => buildSettledBillAmountMap(
            data.all_payment_receipts.filter((record) => record.status === 'ACTIVE')
        ),
        [data.all_payment_receipts]
    );

    const billingRecordMap = useMemo(
        () => new Map(data.billing_records.map((record) => [record.id, record])),
        [data.billing_records]
    );

    const { party, summary } = data;

    const buildLedgerDownloadPayload = useCallback((): PartyLedgerReportPayload | null => {
        if (!reportPayload || !party) return null;

        return {
            party: {
                name: party.name,
                code: party.code,
                gstin: party.gstin,
                address: party.address,
                branch_code: party.branch_code,
                branch_name: party.branch_name,
            },
            periodLabel: reportPayload.periodLabel,
            generatedAt: format(new Date(), 'dd/MM/yyyy HH:mm'),
            summary: reportPayload.summary,
            cnsRows: reportPayload.cnsRows,
            billRows: reportPayload.billRows,
            paymentRows: reportPayload.paymentRows,
        };
    }, [party, reportPayload]);

    const handleDownloadLedgerReport = useCallback(async (cnsFilter: LedgerCnsFilter) => {
        const basePayload = buildLedgerDownloadPayload();
        if (!basePayload) return;

        const filteredPayload = applyLedgerCnsFilter(basePayload, cnsFilter);
        if (filteredPayload.cnsRows.length === 0) {
            toast.error('No ledger entries found for the selected filter');
            return;
        }

        setIsDownloadingReport(true);
        try {
            await downloadPartyLedgerReportPdf(basePayload, cnsFilter);
            toast.success('Ledger report downloaded');
            setShowLedgerDownloadDialog(false);
        } catch (error: unknown) {
            toast.error(error instanceof Error ? error.message : 'Failed to download ledger report');
        } finally {
            setIsDownloadingReport(false);
        }
    }, [buildLedgerDownloadPayload]);

    const openLedgerDownloadDialog = useCallback(() => {
        if (!reportPayload || reportPayload.cnsRows.length === 0) {
            toast.error('No ledger entries found for the selected period');
            return;
        }
        setShowLedgerDownloadDialog(true);
    }, [reportPayload]);

    if (isLoading && !party) {
        return <PageLoader label="Loading party ledger…" className="min-h-64" />;
    }

    if (!party) {
        return (
            <div className="p-6 text-center text-muted-foreground">
                Party not found. <Link href="/dashboard/ledger" className="text-primary hover:underline">Back to Ledger</Link>
            </div>
        );
    }

    return (
        <div className="flex flex-col min-h-screen bg-[#f8f9fa] animate-fadeIn">
            {/* Sticky Header */}
            <div className="sticky top-0 z-40 bg-background/90 backdrop-blur-md border-b">
                <div className="max-w-[1920px] mx-auto px-6 py-3 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <Link href="/dashboard/ledger">
                            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full hover:bg-primary/10">
                                <ArrowLeft className="h-4 w-4 text-primary" />
                            </Button>
                        </Link>
                        <div>
                            <div className="flex items-center gap-2">
                                <h1 className="text-lg font-bold">{party.name}</h1>
                                <Badge variant="outline" className="font-mono text-xs">{party.code}</Badge>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                {party.phone && <span>{party.phone} · </span>}
                                {party.gstin && <span className="font-mono">{party.gstin}</span>}
                            </p>
                        </div>
                    </div>
                    {isAdmin && (
                        <div className="flex gap-2">
                            <Button size="sm" variant="outline" className="gap-2 h-8" onClick={() => {
                                setEditingPaymentReceipt(null);
                                setShowPaymentDialog(true);
                            }}>
                                <Banknote className="h-3.5 w-3.5 text-emerald-600" /> Record Payment
                            </Button>
                            <Button size="sm" className="gap-2 h-8 shadow-md shadow-primary/20" onClick={() => setShowBillingDialog(true)}>
                                <FileText className="h-3.5 w-3.5" /> Add Billing
                            </Button>
                        </div>
                    )}
                </div>
            </div>

            <div className="flex-1 p-6 max-w-[1920px] mx-auto w-full space-y-6">

                {/* KPI Summary — click to navigate/filter */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                    <KpiCard
                        label="Total CNS Amount"
                        value={`₹${fmt(summary.total_cns_amount)}`}
                        sub={`${summary.total_cns_count} consignments`}
                        icon={Package}
                        iconBg="bg-primary/10"
                        iconActiveBg="bg-primary"
                        activeRingClass="ring-primary/20 border-primary"
                        valueClass="text-primary"
                        active={activeTab === 'cns' && cnsBillFilter === 'all'}
                        activeSub="Showing all CNS"
                        onClick={() => handleKpiClick('cns')}
                    />
                    <KpiCard
                        label="Total Billed"
                        value={`₹${fmt(summary.total_billed)}`}
                        sub={`${summary.total_bills_count || 0} bills`}
                        icon={TrendingUp}
                        iconBg="bg-emerald-50"
                        iconActiveBg="bg-emerald-500"
                        activeRingClass="ring-emerald-200 border-emerald-500"
                        valueClass="text-emerald-700"
                        active={activeTab === 'billing'}
                        activeSub="Viewing billing"
                        onClick={() => handleKpiClick('billed')}
                    />
                    <KpiCard
                        label="Unbilled Amount"
                        value={`₹${fmt(summary.unbilled_amount)}`}
                        sub={
                            (summary.overbilled_amount || 0) > 0
                                ? `Overbilled ₹${fmt(summary.overbilled_amount || 0)}`
                                : (summary.total_extra_amount || 0) > 0
                                    ? `Extra on bills ₹${fmt(summary.total_extra_amount || 0)}`
                                    : undefined
                        }
                        icon={AlertCircle}
                        iconBg="bg-amber-50"
                        iconActiveBg="bg-amber-500"
                        activeRingClass="ring-amber-200 border-amber-500"
                        valueClass="text-amber-700"
                        active={activeTab === 'cns' && cnsBillFilter === 'unbilled'}
                        activeSub="Filtered: unbilled CNS"
                        onClick={() => handleKpiClick('unbilled')}
                    />
                    <KpiCard
                        label="Total Paid"
                        value={`₹${fmt(summary.total_paid)}`}
                        icon={CheckCircle2}
                        iconBg="bg-indigo-50"
                        iconActiveBg="bg-indigo-500"
                        activeRingClass="ring-indigo-200 border-indigo-500"
                        valueClass="text-indigo-700"
                        active={activeTab === 'payments'}
                        activeSub="Viewing payments"
                        onClick={() => handleKpiClick('paid')}
                    />
                    <KpiCard
                        label="Outstanding"
                        value={`₹${fmt(summary.outstanding)}`}
                        icon={DollarSign}
                        iconBg={summary.outstanding > 0 ? 'bg-red-50' : 'bg-emerald-50'}
                        iconActiveBg={summary.outstanding > 0 ? 'bg-red-500' : 'bg-emerald-500'}
                        activeRingClass={summary.outstanding > 0 ? 'ring-red-200 border-red-500' : 'ring-emerald-200 border-emerald-500'}
                        valueClass={summary.outstanding > 0 ? 'text-red-700' : 'text-emerald-700'}
                        sub={summary.outstanding > 0 ? 'Amount Due' : 'Cleared'}
                        active={activeTab === 'billing' && false}
                        onClick={() => handleKpiClick('outstanding')}
                    />
                </div>
                <p className="text-[11px] text-muted-foreground/60 -mt-2 px-1">💡 Click any card above to jump to that section</p>

                {/* Date Filter Bar */}
                <Card className="border shadow-sm bg-card/60 backdrop-blur-xl border-border/40">
                    <CardContent className="p-4">
                        <div className="flex flex-wrap items-center gap-4">
                            <Label className="text-xs font-bold uppercase text-muted-foreground shrink-0">Date Filter</Label>
                            <Select value={reportPreset} onValueChange={(value: 'custom' | 'monthly' | 'quarterly' | 'yearly') => setReportPreset(value)}>
                                <SelectTrigger className="h-8 w-40 text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="custom">Custom Range</SelectItem>
                                    <SelectItem value="monthly">Monthly</SelectItem>
                                    <SelectItem value="quarterly">Quarterly</SelectItem>
                                    <SelectItem value="yearly">Yearly</SelectItem>
                                </SelectContent>
                            </Select>

                            {reportPreset === 'monthly' && (
                                <>
                                    <Select value={String(reportMonth)} onValueChange={(value) => setReportMonth(Number(value))}>
                                        <SelectTrigger className="h-8 w-36 text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {monthOptions.map((option) => (
                                                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <Select value={String(reportYear)} onValueChange={(value) => setReportYear(Number(value))}>
                                        <SelectTrigger className="h-8 w-28 text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {reportYearOptions.map((year) => (
                                                <SelectItem key={year} value={String(year)}>{year}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </>
                            )}

                            {reportPreset === 'quarterly' && (
                                <>
                                    <Select value={String(reportQuarter)} onValueChange={(value) => setReportQuarter(Number(value))}>
                                        <SelectTrigger className="h-8 w-40 text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="1">Q1 (Apr-Jun)</SelectItem>
                                            <SelectItem value="2">Q2 (Jul-Sep)</SelectItem>
                                            <SelectItem value="3">Q3 (Oct-Dec)</SelectItem>
                                            <SelectItem value="4">Q4 (Jan-Mar)</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    <Select value={String(reportQuarterYear)} onValueChange={(value) => setReportQuarterYear(Number(value))}>
                                        <SelectTrigger className="h-8 w-32 text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {financialYearOptions.map((year) => (
                                                <SelectItem key={year} value={String(year)}>
                                                    FY {year}-{String(year + 1).slice(-2)}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </>
                            )}

                            {reportPreset === 'yearly' && (
                                <Select value={String(reportQuarterYear)} onValueChange={(value) => setReportQuarterYear(Number(value))}>
                                    <SelectTrigger className="h-8 w-32 text-xs">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {financialYearOptions.map((year) => (
                                            <SelectItem key={year} value={String(year)}>
                                                FY {year}-{String(year + 1).slice(-2)}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            )}

                            <div className="flex items-center gap-2">
                                <Input
                                    type="date"
                                    value={dateFrom}
                                    onChange={e => {
                                        setReportPreset('custom');
                                        setDateFrom(e.target.value);
                                    }}
                                    className="h-8 w-36 text-xs"
                                    placeholder="From"
                                />
                                <span className="text-muted-foreground text-xs">to</span>
                                <Input
                                    type="date"
                                    value={dateTo}
                                    onChange={e => {
                                        setReportPreset('custom');
                                        setDateTo(e.target.value);
                                    }}
                                    className="h-8 w-36 text-xs"
                                    placeholder="To"
                                />
                            </div>
                            <div className="text-[11px] font-medium text-muted-foreground">
                                {reportPeriodLabel}
                            </div>
                            {(dateFrom || dateTo) && (
                                <Button variant="ghost" size="sm" className="h-8 text-muted-foreground gap-1"
                                    onClick={() => {
                                        setReportPreset('custom');
                                        setDateFrom('');
                                        setDateTo('');
                                    }}>
                                    <RotateCcw className="h-3 w-3" /> Clear
                                </Button>
                            )}
                            <Button size="sm" className="h-8 gap-2 ml-auto" onClick={openLedgerDownloadDialog} disabled={isDownloadingReport}>
                                {isDownloadingReport ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                Download Ledger Report
                            </Button>
                        </div>
                    </CardContent>
                </Card>

                {/* Tabs */}
                <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)} className="space-y-4">
                    <div className="flex flex-wrap items-center gap-3">
                        <TabsList className="bg-white border shadow-sm h-10">
                            <TabsTrigger value="cns" className="text-xs data-[state=active]:bg-primary data-[state=active]:text-white gap-1.5">
                                <Truck className="h-3.5 w-3.5" /> CNS Entries ({filteredConsignments.length}{cnsBillFilter !== 'all' ? ` of ${data.consignments.length}` : ''})
                            </TabsTrigger>
                            <TabsTrigger value="billing" className="text-xs data-[state=active]:bg-primary data-[state=active]:text-white gap-1.5">
                                <FileText className="h-3.5 w-3.5" /> Billing Records ({data.billing_records.length})
                            </TabsTrigger>
                            <TabsTrigger value="payments" className="text-xs data-[state=active]:bg-primary data-[state=active]:text-white gap-1.5">
                                <CreditCard className="h-3.5 w-3.5" /> Payments ({data.payment_receipts.length})
                            </TabsTrigger>
                            <TabsTrigger value="cbs" className="text-xs">CBS &amp; advances</TabsTrigger>
                            <TabsTrigger value="monthly" className="text-xs data-[state=active]:bg-primary data-[state=active]:text-white gap-1.5">
                                <Building2 className="h-3.5 w-3.5" /> Monthly Summary
                            </TabsTrigger>
                            <TabsTrigger value="vehicle-cancellations" className="text-xs data-[state=active]:bg-primary data-[state=active]:text-white gap-1.5">
                                <XCircle className="h-3.5 w-3.5" /> Vehicle Cancellations ({vehicleCancellationRows.length})
                            </TabsTrigger>
                        </TabsList>
                        {activeTab === 'cns' && cnsBillFilter !== 'all' && (
                            <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-200 text-amber-700 px-3 py-1.5 rounded-lg font-medium">
                                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                Showing {cnsBillFilter} CNS only
                                <button onClick={() => setCnsBillFilter('all')} className="ml-1 hover:text-amber-900 underline underline-offset-2">Clear</button>
                            </div>
                        )}
                    </div>

                    {/* ── Tab 1: CNS Entries ── */}
                    <TabsContent value="cns" className="mt-0">
                        <Card className="border-none shadow-md bg-white">
                            <CardHeader className="flex flex-row items-center justify-between py-3 px-6 border-b">
                                <CardTitle className="text-sm font-bold flex items-center gap-2">
                                    <Truck className="h-4 w-4 text-primary" /> All CNS Entries
                                </CardTitle>
                                <div className="relative w-56">
                                    <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                                    <Input placeholder="Search CN No..." className="pl-9 h-8 text-xs" value={cnsSearch}
                                        onChange={e => setCnsSearch(e.target.value)} />
                                </div>
                            </CardHeader>
                            <CardContent className="p-0">
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow>
                                            <TableHead className="font-bold">CN No</TableHead>
                                            <TableHead className="font-bold">Date</TableHead>
                                            <TableHead className="font-bold">From</TableHead>
                                            <TableHead className="font-bold">To</TableHead>
                                            <TableHead className="font-bold text-center">Pkgs</TableHead>
                                            <TableHead className="font-bold text-right">Weight</TableHead>
                                            <TableHead className="font-bold text-right">Freight</TableHead>
                                            <TableHead className="font-bold">Basis</TableHead>
                                            <TableHead className="font-bold">Billing</TableHead>
                                            <TableHead className="font-bold">Bill Ref</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {filteredConsignments.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={10} className="h-24 text-center text-muted-foreground text-sm">
                                                    {cnsSearch ? `No CNS entries match "${cnsSearch}"` : 'No CNS entries found for this party'}
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            filteredConsignments.map((c, idx) => {
                                                const billing = consignmentBillingMap.get(normalizeCnKey(c.cn_no));
                                                const meta = billCellMeta[idx];

                                                return (
                                                <TableRow key={c.id} className="transition-colors border-b last:border-0">
                                                    <TableCell>
                                                        <Link href={`/dashboard/consignments/new?edit=${c.id}`}
                                                            className="font-bold text-primary text-xs hover:underline font-mono">
                                                            {c.cn_no}
                                                        </Link>
                                                    </TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">{fmtDate(c.bkg_date)}</TableCell>
                                                    <TableCell className="text-xs font-medium">
                                                        {c.loading_point || c.booking_branch || '—'}
                                                    </TableCell>
                                                    <TableCell className="text-xs font-medium">
                                                        {c.delivery_point || c.dest_branch || '—'}
                                                    </TableCell>
                                                    <TableCell className="text-center text-xs">
                                                        {c.is_loose ? 'LOOSE' : (c.total_qty == null ? (c.no_of_pkg || 0) : c.total_qty)}
                                                    </TableCell>
                                                    <TableCell className="text-right text-xs font-mono">
                                                        {(c.actual_weight || 0).toFixed(1)} {c.load_unit || 'KG'}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <span className="font-black text-xs text-foreground font-mono">
                                                            ₹{fmt(c.total_freight)}
                                                        </span>
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge variant="outline"
                                                            className={`text-[9px] px-1.5 py-0 h-4 ${BASIS_BADGE[c.bkg_basis] || ''}`}>
                                                            {c.bkg_basis}
                                                        </Badge>
                                                    </TableCell>
                                                    {meta.showMerged && (
                                                        <TableCell rowSpan={meta.rowSpan} className="align-middle border-l bg-slate-50/30">
                                                            <Badge variant="outline"
                                                                className={`text-[9px] px-1.5 py-0 h-4 ${
                                                                    billing?.status === 'BILLED'
                                                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                                        : 'bg-amber-50 text-amber-700 border-amber-200'
                                                                }`}>
                                                                {billing?.status || 'UNBILLED'}
                                                            </Badge>
                                                        </TableCell>
                                                    )}
                                                    {meta.showMerged && (
                                                        <TableCell rowSpan={meta.rowSpan} className="text-xs font-mono text-muted-foreground align-middle border-l bg-slate-50/30">
                                                            {billing?.billRef || '—'}
                                                        </TableCell>
                                                    )}
                                                </TableRow>
                                                );
                                            })
                                        )}
                                    </TableBody>
                                </Table>
                                {data.consignments.length > 0 && (
                                    <div className="px-6 py-3 border-t bg-muted/10 flex justify-between items-center">
                                        <span className="text-xs text-muted-foreground">
                                            {data.consignments.length} entries
                                            {' | '}
                                            {data.consignments.filter((record) => consignmentBillingMap.get(normalizeCnKey(record.cn_no))?.status === 'BILLED').length} billed
                                            {' | '}
                                            {data.consignments.filter((record) => consignmentBillingMap.get(normalizeCnKey(record.cn_no))?.status !== 'BILLED').length} unbilled
                                        </span>
                                        <span className="text-sm font-black text-primary font-mono">
                                            Total: ₹{fmt(data.consignments.reduce((s, c) => s + (parseFloat(String(c.total_freight)) || 0), 0))}
                                        </span>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>

                    {/* ── Tab 2: Billing Records ── */}
                    <TabsContent value="billing" className="mt-0">
                        <Card className="border-none shadow-md bg-white">
                            <CardHeader className="flex flex-row items-center justify-between py-3 px-6 border-b">
                                <CardTitle className="text-sm font-bold flex items-center gap-2">
                                    <FileText className="h-4 w-4 text-primary" /> Billing Records
                                </CardTitle>
                                {isAdmin && (
                                    <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setShowBillingDialog(true)}>
                                        <Plus className="h-3.5 w-3.5" /> Add Billing
                                    </Button>
                                )}
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="px-6 py-4 border-b bg-muted/10">
                                    <div className="flex flex-wrap items-center gap-3">
                                        <div className="relative min-w-[240px] flex-1">
                                            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                                            <Input
                                                placeholder="Search bill ref, narration or CN..."
                                                className="pl-9 h-8 text-xs"
                                                value={billingSearch}
                                                onChange={(e) => setBillingSearch(e.target.value)}
                                            />
                                        </div>
                                        <Input
                                            type="date"
                                            value={billingDateFrom}
                                            onChange={(e) => setBillingDateFrom(e.target.value)}
                                            className="h-8 w-[150px] text-xs"
                                        />
                                        <Input
                                            type="date"
                                            value={billingDateTo}
                                            onChange={(e) => setBillingDateTo(e.target.value)}
                                            className="h-8 w-[150px] text-xs"
                                        />
                                        {(billingSearch || billingDateFrom || billingDateTo) && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="h-8 gap-1 text-xs"
                                                onClick={() => {
                                                    setBillingSearch('');
                                                    setBillingDateFrom('');
                                                    setBillingDateTo('');
                                                }}
                                            >
                                                <RotateCcw className="h-3 w-3" /> Reset
                                            </Button>
                                        )}
                                    </div>
                                </div>
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow>
                                            <TableHead className="font-bold">Bill Ref</TableHead>
                                            <TableHead className="font-bold">Bill Type</TableHead>
                                            <TableHead className="font-bold">Date</TableHead>
                                            <TableHead className="font-bold">Period</TableHead>
                                            <TableHead className="font-bold">Narration</TableHead>
                                            <TableHead className="font-bold">CNs</TableHead>
                                            <TableHead className="font-bold text-right">Billed</TableHead>
                                            <TableHead className="font-bold text-right">Paid</TableHead>
                                            <TableHead className="font-bold text-right">Balance</TableHead>
                                            <TableHead className="font-bold">Status</TableHead>
                                            <TableHead />
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {filteredBillingRecords.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={11} className="h-24 text-center text-muted-foreground text-sm">
                                                    No billing records found
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            filteredBillingRecords.map(b => {
                                                const paidAmount = parseMoney(billingSettledAmountMap.get(b.id));
                                                const balanceAmount = parseMoney(b.amount) < 0 ? roundMoney(parseMoney(b.amount) + Number(b.credit_used_amount || 0)) : roundMoney(Math.max(parseMoney(b.amount) - paidAmount - Number(b.credited_amount || 0), 0));

                                                return (
                                                <TableRow key={b.id} className="transition-colors border-b last:border-0">
                                                    <TableCell className="font-mono text-xs text-primary font-bold">{b.bill_ref_no || '—'}</TableCell>
                                                    <TableCell className="text-xs">{b.bill_type === 'SUPPLEMENTARY' ? <>Supplementary {b.amount < 0 ? 'credit' : ''}<div className="text-muted-foreground">Against {b.parent_bill_ref_no}</div></> : 'Main Bill'}</TableCell>
                                                    <TableCell className="text-xs">{fmtDate(b.billing_date)}</TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">
                                                        {b.billing_period_from ? `${fmtDate(b.billing_period_from)} – ${fmtDate(b.billing_period_to)}` : '—'}
                                                    </TableCell>
                                                    <TableCell className="text-xs max-w-[180px] truncate" title={b.narration}>{b.narration}</TableCell>
                                                    <TableCell
                                                        className="max-w-[160px] truncate text-xs font-mono text-muted-foreground"
                                                        title={b.covered_cn_nos?.join(', ') || undefined}
                                                    >
                                                        {b.covered_cn_nos?.join(', ') || '—'}
                                                    </TableCell>
                                                    <TableCell className="text-right font-black text-xs text-emerald-700 font-mono">
                                                        ₹{fmt(b.amount)}
                                                    </TableCell>
                                                    <TableCell className="text-right text-xs font-bold text-indigo-700 font-mono">
                                                        ₹{fmt(paidAmount)}{Number(b.credited_amount || 0) > 0 && <div className="text-[10px] text-muted-foreground">Credit applied ₹{fmt(Number(b.credited_amount))}</div>}
                                                    </TableCell>
                                                    <TableCell className="text-right text-xs font-bold text-red-700 font-mono">
                                                        ₹{fmt(balanceAmount)}
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge variant="default"
                                                            className="text-[9px] px-1.5 py-0 h-4 bg-emerald-50 text-emerald-700 border-emerald-200">
                                                            ACTIVE
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <div className="flex items-center justify-end gap-1">
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                className="h-6 px-1.5 text-[11px]"
                                                                onClick={() => setSelectedBillingRecord(b)}
                                                            >
                                                                <Eye className="h-3.5 w-3.5 mr-1" /> View
                                                            </Button>
                                                            {isAdmin && (
                                                                <Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    className="h-6 px-1.5 text-[11px]"
                                                                    asChild
                                                                >
                                                                    <Link href={`/dashboard/admin/audit-logs?entity_type=bill&entity_id=${b.id}`}>
                                                                        <History className="h-3.5 w-3.5 mr-1" /> History
                                                                    </Link>
                                                                </Button>
                                                            )}
                                                            {isAdmin && (
                                                                <>
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-6 px-1.5 text-[11px] text-primary hover:bg-primary/10"
                                                                        onClick={() => setEditingBillingRecord(b)}
                                                                    >
                                                                        <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                                                                    </Button>
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-6 px-1.5 text-[11px] text-amber-700 hover:bg-amber-50"
                                                                        onClick={() => setReassignBillingTarget(b)}
                                                                        title="Move this bill to a different party"
                                                                    >
                                                                        <Building2 className="h-3.5 w-3.5 mr-1" /> Reassign
                                                                    </Button>
                                                                    <Button size="sm" variant="ghost"
                                                                        className="h-6 px-1.5 text-destructive hover:bg-destructive/10 text-[11px]"
                                                                        onClick={() => setCancelTarget({ type: 'billing', id: b.id })}>
                                                                        Cancel
                                                                    </Button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                                );
                                            })
                                        )}
                                    </TableBody>
                                </Table>
                                {filteredBillingRecords.length > 0 && (
                                    <div className="px-6 py-3 border-t bg-muted/10 flex justify-between items-center">
                                        <span className="text-xs text-muted-foreground">
                                            Showing {filteredBillingRecords.length} of {data.billing_records.length} records
                                        </span>
                                        <div className="flex flex-wrap items-center gap-4 text-sm font-black font-mono">
                                            <span className="text-emerald-700">
                                                Billed: ₹{fmt(filteredBillingRecords.reduce((s, b) => s + parseMoney(b.amount), 0))}
                                            </span>
                                            <span className="text-indigo-700">
                                                Paid: ₹{fmt(filteredBillingRecords.reduce((s, b) => s + parseMoney(billingSettledAmountMap.get(b.id)), 0))}
                                            </span>
                                            <span className="text-red-700">
                                                Balance: ₹{fmt(filteredBillingRecords.reduce((s, b) => {
                                                    const paidAmount = parseMoney(billingSettledAmountMap.get(b.id));
                                                    return s + Math.max(parseMoney(b.amount) - paidAmount, 0);
                                                }, 0))}
                                            </span>
                                        </div>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>

                    {/* ── Tab 3: Payments ── */}
                    <TabsContent value="cbs"><PartyCbsActivity partyId={partyId} /></TabsContent>
                    <TabsContent value="payments" className="mt-0">
                        <Card className="border-none shadow-md bg-white">
                            <CardHeader className="flex flex-row items-center justify-between py-3 px-6 border-b">
                                <CardTitle className="text-sm font-bold flex items-center gap-2">
                                    <CreditCard className="h-4 w-4 text-primary" /> Payment Receipts
                                </CardTitle>
                                {isAdmin && (
                                    <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={() => {
                                setEditingPaymentReceipt(null);
                                setShowPaymentDialog(true);
                            }}>
                                        <Plus className="h-3.5 w-3.5" /> Record Payment
                                    </Button>
                                )}
                            </CardHeader>
                            <CardContent className="p-0">
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow>
                                            <TableHead className="font-bold w-[96px]">Date</TableHead>
                                            <TableHead className="font-bold w-[88px]">Mode</TableHead>
                                            <TableHead className="font-bold min-w-[360px] w-[42%]">Bills / Breakup</TableHead>
                                            <TableHead className="font-bold w-[110px]">Reference</TableHead>
                                            <TableHead className="font-bold w-[110px]">Bank</TableHead>
                                            <TableHead className="font-bold w-[140px]">Narration</TableHead>
                                            <TableHead className="font-bold text-right w-[110px]">Settled</TableHead>
                                            <TableHead className="font-bold w-[80px]">Status</TableHead>
                                            {isAdmin && <TableHead className="w-[220px]" />}
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {data.payment_receipts.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={isAdmin ? 9 : 8} className="h-24 text-center text-muted-foreground text-sm">
                                                    No payment receipts yet
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            data.payment_receipts.map(p => (
                                                <TableRow key={p.id} className="transition-colors border-b last:border-0">
                                                    <TableCell className="text-xs whitespace-nowrap">{fmtDate(p.receipt_date)}
                                                        {p.cbs_voucher_no && <div className="font-mono text-primary">{p.cbs_voucher_no}</div>}
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge variant="outline" className={`text-[9px] px-1.5 py-0 h-4 ${MODE_BADGE[p.payment_mode] || ''}`}>
                                                            {p.payment_mode}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell className="vgt-table-cell-wrap text-xs text-muted-foreground min-w-[360px] w-[42%]">
                                                        {(p.bill_allocations || []).length > 0 ? (
                                                            <div className="space-y-1 py-0.5">
                                                                {p.bill_allocations?.map((allocation) => {
                                                                    const bill = billingRecordMap.get(allocation.billing_record_id);
                                                                    const deductionTotal = (allocation.deduction_items || []).reduce((sum, item) => sum + parseMoney(item.amount), 0);
                                                                    return (
                                                                        <div key={`${p.id}-${allocation.billing_record_id}`} className="rounded border bg-muted/10 px-1.5 py-0.5">
                                                                            <div className="font-mono text-[11px] font-bold text-primary">
                                                                                {bill?.bill_ref_no || bill?.id.slice(0, 8).toUpperCase() || '—'}
                                                                            </div>
                                                                            <div className="mt-1 text-[11px]">
                                                                                Settled ₹{fmt(parseMoney(allocation.settled_amount))} • Received ₹{fmt(parseMoney(allocation.received_amount))}
                                                                            </div>
                                                                            {Number(allocation.advance_amount || 0) > 0 && (
                                                                                <div className="text-[11px] text-muted-foreground">Advance applied ₹{fmt(Number(allocation.advance_amount))}</div>
                                                                            )}
                                                                            {deductionTotal > 0 && (
                                                                                <>
                                                                                    <div className="mt-1 text-[11px] text-amber-700">
                                                                                        Deductions ₹{fmt(deductionTotal)}
                                                                                    </div>
                                                                                    <div className="mt-1 text-[11px] text-muted-foreground whitespace-normal break-words">
                                                                                        {(allocation.deduction_items || [])
                                                                                            .map((item) => `${item.label} ₹${fmt(parseMoney(item.amount))}`)
                                                                                            .join(', ')}
                                                                                    </div>
                                                                                </>
                                                                            )}
                                                                            {(bill?.covered_cn_nos || []).length > 0 && (
                                                                                <div className="mt-1 text-[11px] whitespace-normal break-words">
                                                                                    CNs: {bill?.covered_cn_nos?.join(', ')}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        ) : p.related_billing_record_ids && p.related_billing_record_ids.length > 0
                                                            ? p.related_billing_record_ids
                                                                .map((id) => billingRecordMap.get(id)?.bill_ref_no || billingRecordMap.get(id)?.id.slice(0, 8).toUpperCase() || '—')
                                                                .join(', ')
                                                            : '—'}
                                                    </TableCell>
                                                    <TableCell className="font-mono text-xs text-muted-foreground max-w-[110px] truncate" title={p.reference_no || ''}>{p.reference_no || '—'}</TableCell>
                                                    <TableCell className="text-xs max-w-[110px] truncate" title={p.bank_name || ''}>{p.bank_name || '—'}</TableCell>
                                                    <TableCell className="text-xs max-w-[140px] truncate" title={p.narration || ''}>{p.narration || '—'}</TableCell>
                                                    <TableCell className="text-right font-black text-xs text-indigo-700 font-mono">
                                                        <div>₹{fmt(p.amount)}</div>
                                                        <div className="text-[11px] font-semibold text-slate-600">
                                                            Rec ₹{fmt(parseMoney(p.actual_received_amount == null ? p.amount : p.actual_received_amount))}
                                                        </div>
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge variant="default"
                                                            className="text-[9px] px-1.5 py-0 h-4 bg-emerald-50 text-emerald-700 border-emerald-200">
                                                            ACTIVE
                                                        </Badge>
                                                    </TableCell>
                                                    {isAdmin && (
                                                        <TableCell className="text-right">
                                                            {p.cbs_statement_id ? <span className="text-xs text-muted-foreground">Linked to CBS</span> : (
                                                            <div className="flex items-center justify-end gap-1">
                                                                <Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    className="h-6 px-1.5 text-[11px]"
                                                                    asChild
                                                                >
                                                                    <Link href={`/dashboard/admin/audit-logs?entity_type=payment&entity_id=${p.id}`}>
                                                                        <History className="h-3.5 w-3.5 mr-1" /> History
                                                                    </Link>
                                                                </Button>
                                                                <Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    className="h-6 px-1.5 text-[11px] text-primary hover:bg-primary/10"
                                                                    onClick={() => setEditingPaymentReceipt(p)}
                                                                >
                                                                    <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                                                                </Button>
                                                                <Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    className="h-6 px-1.5 text-[11px] text-amber-700 hover:bg-amber-50"
                                                                    onClick={() => setReassignPaymentTarget(p)}
                                                                    title="Move this payment to a different party"
                                                                >
                                                                    <Building2 className="h-3.5 w-3.5 mr-1" /> Reassign
                                                                </Button>
                                                                <Button size="sm" variant="ghost"
                                                                    className="h-6 px-1.5 text-destructive hover:bg-destructive/10 text-[11px]"
                                                                    onClick={() => setCancelTarget({ type: 'payment', id: p.id })}>
                                                                    Delete
                                                                </Button>
                                                            </div>
                                                            )}
                                                        </TableCell>
                                                    )}
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>
                                {data.payment_receipts.length > 0 && (
                                    <div className="px-6 py-3 border-t bg-muted/10 flex justify-between items-center">
                                        <span className="text-xs text-muted-foreground">
                                            {data.payment_receipts.length} receipts
                                        </span>
                                        <span className="text-sm font-black text-indigo-700 font-mono">
                                            Total: ₹{fmt(data.payment_receipts.reduce((s, p) => s + (parseFloat(String(p.amount)) || 0), 0))}
                                        </span>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>

                    {/* ── Tab 4: Monthly Summary ── */}
                    <TabsContent value="monthly" className="mt-0">
                        <Card className="border-none shadow-md bg-white">
                            <CardHeader className="py-3 px-6 border-b">
                                <CardTitle className="text-sm font-bold flex items-center gap-2">
                                    <Building2 className="h-4 w-4 text-primary" /> Monthly Summary
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="p-0">
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow>
                                            <TableHead className="font-bold">Month</TableHead>
                                            <TableHead className="font-bold text-center">CNS Count</TableHead>
                                            <TableHead className="font-bold text-right">CNS Amount</TableHead>
                                            <TableHead className="font-bold text-right">Billed</TableHead>
                                            <TableHead className="font-bold text-right">Paid</TableHead>
                                            <TableHead className="font-bold text-right">Unbilled</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {monthlySummary.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={6} className="h-24 text-center text-muted-foreground text-sm">
                                                    No data available
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            monthlySummary.map(m => (
                                                <TableRow key={m.month} className="transition-colors border-b last:border-0">
                                                    <TableCell className="font-bold text-sm">
                                                        {m.month ? format(new Date(m.month + '-01'), 'MMMM yyyy') : '—'}
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        <Badge variant="outline" className="font-bold">{m.cns_count}</Badge>
                                                    </TableCell>
                                                    <TableCell className="text-right font-mono font-bold text-foreground">₹{fmt(m.cns_amount)}</TableCell>
                                                    <TableCell className="text-right font-mono font-bold text-emerald-700">₹{fmt(m.billed)}</TableCell>
                                                    <TableCell className="text-right font-mono font-bold text-indigo-700">₹{fmt(m.paid)}</TableCell>
                                                    <TableCell className="text-right">
                                                        {m.cns_amount - m.cn_billed > 0 ? (
                                                            <span className="font-mono font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
                                                                ₹{fmt(m.cns_amount - m.cn_billed)}
                                                            </span>
                                                        ) : (
                                                            <span className="text-emerald-700 font-mono font-bold">Fully Billed</span>
                                                        )}
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>
                            </CardContent>
                        </Card>
                    </TabsContent>

                    {/* ── Tab 5: Vehicle Cancellations ── */}
                    <TabsContent value="vehicle-cancellations" className="mt-0">
                        <Card className="border-none shadow-md bg-white">
                            <CardHeader className="py-3 px-6 border-b">
                                <CardTitle className="text-sm font-bold flex items-center gap-2">
                                    <XCircle className="h-4 w-4 text-primary" /> Vehicle Cancellation List
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="p-0">
                                <Table>
                                    <TableHeader className="bg-muted/30">
                                        <TableRow>
                                            <TableHead className="font-bold">Cancellation Date</TableHead>
                                            <TableHead className="font-bold">Vehicle No</TableHead>
                                            <TableHead className="font-bold">From</TableHead>
                                            <TableHead className="font-bold">To</TableHead>
                                            <TableHead className="font-bold text-right">Charges</TableHead>
                                            <TableHead className="font-bold">Bill Ref</TableHead>
                                            <TableHead className="font-bold">Bill Date</TableHead>
                                            <TableHead className="font-bold">Status</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {vehicleCancellationRows.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={8} className="h-24 text-center text-muted-foreground text-sm">
                                                    No vehicle cancellation charges recorded yet
                                                </TableCell>
                                            </TableRow>
                                        ) : (
                                            vehicleCancellationRows.map((row) => (
                                                <TableRow key={row.id} className="transition-colors border-b last:border-0">
                                                    <TableCell className="text-xs">{fmtDate(row.cancellationDate)}</TableCell>
                                                    <TableCell className="font-mono text-xs font-bold text-primary">{row.vehicleNo}</TableCell>
                                                    <TableCell className="text-xs">{row.fromStation}</TableCell>
                                                    <TableCell className="text-xs">{row.toStation}</TableCell>
                                                    <TableCell className="text-right font-mono font-bold text-amber-700">₹{fmt(row.charges)}</TableCell>
                                                    <TableCell className="font-mono text-xs text-muted-foreground">{row.billRef}</TableCell>
                                                    <TableCell className="text-xs">{fmtDate(row.billDate)}</TableCell>
                                                    <TableCell>
                                                        <Badge variant={row.billStatus === 'ACTIVE' ? 'default' : 'outline'}
                                                            className={`text-[9px] px-1.5 py-0 h-4 ${row.billStatus === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                                                            {row.billStatus}
                                                        </Badge>
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>
                                {vehicleCancellationRows.length > 0 && (
                                    <div className="px-6 py-3 border-t bg-muted/10 flex justify-between items-center">
                                        <span className="text-xs text-muted-foreground">
                                            {vehicleCancellationRows.length} vehicle cancellation {vehicleCancellationRows.length === 1 ? 'entry' : 'entries'}
                                        </span>
                                        <span className="text-sm font-black text-amber-700 font-mono">
                                            Total: ₹{fmt(vehicleCancellationRows.reduce((sum, row) => sum + row.charges, 0))}
                                        </span>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>
                </Tabs>
            </div>

            {/* Dialogs */}
            <AddBillingDialog
                open={showBillingDialog}
                onClose={() => setShowBillingDialog(false)}
                partyId={partyId}
                onSuccess={fetchData}
                consignments={billableConsignments}
            />
            <EditBillingDialog
                open={!!editingBillingRecord}
                onClose={() => setEditingBillingRecord(null)}
                partyId={partyId}
                record={editingBillingRecord}
                onSuccess={fetchData}
                consignments={editableBillingConsignments}
            />
            <AddPaymentDialog
                open={showPaymentDialog || !!editingPaymentReceipt}
                onClose={() => {
                    setShowPaymentDialog(false);
                    setEditingPaymentReceipt(null);
                }}
                partyId={partyId}
                onSuccess={fetchData}
                billingRecords={data.all_billing_records}
                paymentReceipts={data.all_payment_receipts.filter((receipt) => receipt.status === 'ACTIVE')}
                record={editingPaymentReceipt}
            />
            <BillingRecordViewDialog
                open={!!selectedBillingRecord}
                onClose={() => setSelectedBillingRecord(null)}
                party={party}
                record={selectedBillingRecord}
                consignments={data.all_consignments}
                isAdmin={isAdmin}
                onEdit={() => {
                    if (!selectedBillingRecord) return;
                    setEditingBillingRecord(selectedBillingRecord);
                    setSelectedBillingRecord(null);
                }}
            />
            {cancelTarget && (
                <CancelDialog
                    open={true}
                    onClose={() => setCancelTarget(null)}
                    title={cancelTarget.type === 'billing' ? 'Cancel Billing Record' : 'Soft Delete Payment'}
                    requireReason={cancelTarget.type !== 'billing' || data.all_billing_records.find(b => b.id === cancelTarget.id)?.bill_type !== 'SUPPLEMENTARY'}
                    onConfirm={cancelTarget.type === 'billing' ? handleCancelBilling : handleReversePayment}
                />
            )}
            <LedgerReportDownloadDialog
                key={String(showLedgerDownloadDialog)}
                open={showLedgerDownloadDialog}
                onClose={() => setShowLedgerDownloadDialog(false)}
                reportPayload={buildLedgerDownloadPayload()}
                isDownloading={isDownloadingReport}
                onDownload={handleDownloadLedgerReport}
            />

            {/* Reassign Bill Party Dialog */}
            <ReassignPartyDialog
                open={!!reassignBillingTarget}
                onClose={() => setReassignBillingTarget(null)}
                title="Reassign Bill to Different Party"
                description={`Move bill "${reassignBillingTarget?.bill_ref_no || ''}" and its covered CNs to a different party's ledger. If it has payments, you must confirm moving those too. Otherwise the bill and CNs move directly.`}
                currentPartyId={partyId}
                recordKind="bill"
                previewUrl={reassignBillingTarget ? `/api/ledger/${partyId}/billing/${reassignBillingTarget.id}/reassign-party` : undefined}
                onConfirm={async (newPartyId, newPartyName, confirmMovePayments, reason) => {
                    if (!reassignBillingTarget) return;
                    const res = await fetch(
                        `/api/ledger/${partyId}/billing/${reassignBillingTarget.id}/reassign-party`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                new_party_id: newPartyId,
                                confirm_move_payments: confirmMovePayments,
                                reason,
                            }),
                        }
                    );
                    const json = await res.json() as { error?: string; moved_payment_count?: number; moved_cn_count?: number };
                    if (!res.ok) { toast.error(json.error || 'Failed to reassign'); throw new Error(json.error); }
                    const extras = [
                        json.moved_cn_count ? `${json.moved_cn_count} CN(s)` : null,
                        json.moved_payment_count ? `${json.moved_payment_count} payment(s)` : null,
                    ].filter(Boolean).join(' · ');
                    toast.success(`Bill moved to ${newPartyName}` + (extras ? ` · ${extras} also moved` : ''));
                    setReassignBillingTarget(null);
                    void fetchData();
                }}
            />

            {/* Reassign Payment Party Dialog */}
            <ReassignPartyDialog
                open={!!reassignPaymentTarget}
                onClose={() => setReassignPaymentTarget(null)}
                title="Reassign Payment to Different Party"
                description="Move this payment receipt to a different party's ledger. All linked bills must already belong to the new party."
                currentPartyId={partyId}
                recordKind="payment"
                onConfirm={async (newPartyId, newPartyName, _confirmMovePayments, reason) => {
                    if (!reassignPaymentTarget) return;
                    const res = await fetch(
                        `/api/ledger/${partyId}/payments/${reassignPaymentTarget.id}/reassign-party`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ new_party_id: newPartyId, reason }),
                        }
                    );
                    const json = await res.json() as { error?: string };
                    if (!res.ok) { toast.error(json.error || 'Failed to reassign'); throw new Error(json.error); }
                    toast.success(`Payment moved to ${newPartyName}`);
                    setReassignPaymentTarget(null);
                    void fetchData();
                }}
            />
        </div>
    );
}
