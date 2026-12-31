'use client';

import { SupplementaryBillDetails } from './SupplementaryBillDetails';
import { notifyDocumentNumberChange } from '@/lib/documentNumberEvents';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eye, Loader2, Pencil, Printer, Building2 } from 'lucide-react';

import { numberToWords } from '@/lib/utils';
import { composeBillRefNo, getBillRefPrefix, splitBillRefSuffix } from '@/lib/billRef';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { toast } from 'sonner';
import { BillingConsignmentPicker, type BillingConsignmentOption } from '@/components/features/ledger/BillingConsignmentPicker';
import { BillingVehicleCancelEditor } from '@/components/features/ledger/BillingVehicleCancelEditor';
import { ReassignPartyDialog } from '@/components/features/ledger/ReassignPartyDialog';
import {
    normalizeVehicleCancelItems,
    sumVehicleCancelCharges,
    validateVehicleCancelDrafts,
    vehicleCancelDraftToItems,
    vehicleCancelItemsToDrafts,
    type BillingVehicleCancelDraftItem,
    type BillingVehicleCancelItem,
} from '@/lib/billingVehicleCancel';
import {
    formatBillChargeWeight,
    formatBillRateDisplay,
    isFixedFreightRate,
    resolveBillChargeWeightDisplay,
    resolveBillRateDisplay,
} from '@/lib/billFreightDisplay';
import { downloadBillPdfFromDocument, renderBillPdfPages } from '@/lib/billPdf';
import { formatBillCnNo, formatBillIncludeRateLabel, isFreightIncludedCn } from '@/lib/formatBillCnNo';
import { parseMoney, roundMoney, formatMoney } from '@/lib/money';
import { loadPdfLogo, VGT_LOGO_PATH } from '@/lib/pdfLogo';

interface PartyInfo {
    id: string;
    name: string;
    code: string;
    type: string;
    phone?: string;
    gstin?: string;
    address?: string;
    pincode?: string | null;
    branch_code?: string;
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
    id: string;
    billing_date: string;
    billing_period_from?: string;
    billing_period_to?: string;
    amount: number;
    cn_total_amount?: number;
    added_other_charges_amount?: number;
    vehicle_cancel_items?: BillingVehicleCancelItem[];
    vehicle_cancel_charges_total?: number;
    bill_ref_no?: string;
    narration: string;
    covered_cn_nos?: string[];
    consignment_snapshot?: unknown[];
    extra_charge_items?: BillingExtraChargeItem[];
    status: string;
    cancel_reason?: string;
    cancelled_at?: string;
}

interface BillingExtraChargeItem {
    label: string;
    amount: number;
}

interface Consignment {
    id: string;
    cn_no: string;
    invoice_no?: string;
    bkg_date: string;
    booking_branch: string;
    loading_point?: string;
    dest_branch: string;
    delivery_point?: string;
    no_of_pkg: number;
    actual_weight: number;
    charged_weight: number;
    load_unit: string;
    total_freight: number;
    basic_freight?: number;
    freight_rate?: number;
    unload_charges?: number;
    retention_charges?: number;
    extra_km_charges?: number;
    mhc_charges?: number;
    door_coll_charges?: number;
    door_del_charges?: number;
    traffic_challan_charges?: number;
    other_charges?: number;
    vehicle_no?: string;
    bkg_basis: string;
    goods_desc?: string;
    delivery_type?: string;
    freight_included?: boolean;
    parent_cn_id?: string | null;
    parent_cn_no?: string | null;
}

interface BillingConsignmentSnapshotRow {
    cn_no: string;
    freight_included?: boolean;
    parent_cn_no?: string | null;
    bkg_date: string | null;
    invoice_no: string | null;
    vehicle_no: string | null;
    booking_branch: string | null;
    loading_station: string | null;
    delivery_station: string | null;
    charge_wt: string | null;
    load_unit?: string | null;
    basic_freight?: number;
    charged_weight?: number;
    actual_weight?: number;
    freight_rate: number;
    is_fixed_rate?: boolean;
    freight: number;
    unloading: number;
    detention: number;
    extra_km: number;
    loading: number;
    door_collection: number;
    door_delivery: number;
    traffic_challan: number;
    other_charges: number;
    total_amount: number;
}

const fmt = (n: number) =>
    formatMoney(n);

const fmtDate = (value?: string | null) => {
    if (!value) return '—';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const day = String(parsed.getDate()).padStart(2, '0');
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const year = parsed.getFullYear();
    return `${day}/${month}/${year}`;
};

const normalizeDate = (value?: string | null) => {
    if (!value) return '';
    return value.slice(0, 10);
};

const fmtDotDate = (value?: string | null) => {
    if (!value) return '—';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const day = String(parsed.getDate()).padStart(2, '0');
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const year = parsed.getFullYear();
    return `${day}.${month}.${year}`;
};

const toUpperText = (value?: string | null) => String(value || '').trim().toUpperCase();

const splitAddressLines = (address?: string | null) => {
    const normalized = String(address || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();

    if (!normalized) return ['ADDRESS NOT AVAILABLE', ''];

    if (normalized.length <= 42) return [normalized, ''];

    const midpoint = Math.floor(normalized.length / 2);
    let splitIndex = -1;

    for (let offset = 0; offset < normalized.length / 2; offset += 1) {
        const right = midpoint + offset;
        const left = midpoint - offset;

        if (normalized[right] === ' ' || normalized[right] === ',') {
            splitIndex = right;
            break;
        }

        if (normalized[left] === ' ' || normalized[left] === ',') {
            splitIndex = left;
            break;
        }
    }

    if (splitIndex <= 0) {
        splitIndex = normalized.indexOf(' ', 32);
    }

    if (splitIndex <= 0) return [normalized, ''];

    return [
        normalized.slice(0, splitIndex).replace(/[,\s]+$/g, '').trim(),
        normalized.slice(splitIndex + 1).replace(/^[,\s]+/g, '').trim(),
    ];
};

const formatAddressLine2 = (line1: string, line2: string) => {
    const normalizedLine1 = String(line1 || '').trim();
    const normalizedLine2 = String(line2 || '').trim();
    if (!normalizedLine2) return '';

    const segments = normalizedLine2
        .split(',')
        .map((segment) => segment.trim())
        .filter(Boolean);

    if (segments.length >= 2) {
        const tail = segments.slice(-2).join(', ');
        if (!normalizedLine1.includes(tail)) return tail;
    }

    const pinMatch = normalizedLine2.match(/(\b[A-Z\s]+)\s*-\s*(\d{6})$/);
    if (pinMatch) {
        return `${pinMatch[1].trim()} - ${pinMatch[2]}`;
    }

    return normalizedLine2;
};

/** Append party.pincode when it is not already present in the address lines. */
const withPartyPincode = (line1: string, stateLine: string, pincode?: string | null) => {
    const pin = String(pincode || '').trim();
    if (!pin) return { addressLine1: line1, addressStateLine: stateLine };

    const combined = `${line1} ${stateLine}`;
    if (combined.includes(pin)) {
        return { addressLine1: line1, addressStateLine: stateLine };
    }

    if (stateLine) {
        return { addressLine1: line1, addressStateLine: `${stateLine} - ${pin}` };
    }

    return { addressLine1: line1, addressStateLine: pin };
};

const getConsignmentExtraCharges = (
    consignment: Pick<Consignment, 'unload_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
): number => {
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
): number => {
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

const buildConsignmentBreakup = (
    consignments: Array<Pick<Consignment, 'basic_freight' | 'total_freight' | 'unload_charges' | 'retention_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>>
) => {
    const initialTotals = {
        freightTotal: 0,
        unloadingTotal: 0,
        detentionTotal: 0,
        extraKmTotal: 0,
        loadingChargeTotal: 0,
        doorCollectionTotal: 0,
        doorDeliveryTotal: 0,
        trafficChallanTotal: 0,
        otherChargeTotal: 0,
        cnChargeTotal: 0,
    };

    return consignments.reduce((totals, consignment) => {
        const breakdown = getConsignmentChargeBreakdown(consignment);

        totals.freightTotal += breakdown.freight;
        totals.unloadingTotal += breakdown.unloading;
        totals.detentionTotal += breakdown.detention;
        totals.extraKmTotal += breakdown.extraKm;
        totals.loadingChargeTotal += breakdown.loading;
        totals.doorCollectionTotal += breakdown.doorCollection;
        totals.doorDeliveryTotal += breakdown.doorDelivery;
        totals.trafficChallanTotal += breakdown.trafficChallan;
        totals.otherChargeTotal += breakdown.other;
        totals.cnChargeTotal += breakdown.total;

        return totals;
    }, initialTotals);
};

const getSavedAddedOtherChargesAmount = (record: BillingRecord | null, fallbackCnTotal = 0) => {
    if (!record) return 0;

    if (record.added_other_charges_amount !== null && record.added_other_charges_amount !== undefined) {
        return roundMoney(parseMoney(record.added_other_charges_amount));
    }

    return roundMoney(parseMoney(record.amount) - fallbackCnTotal);
};

const normalizeSnapshotRows = (value: unknown): BillingConsignmentSnapshotRow[] => {
    if (!Array.isArray(value)) return [];

    return value.reduce<BillingConsignmentSnapshotRow[]>((rows, row) => {
        const snapshotRow = row as Record<string, unknown>;
        const cnNo = String(snapshotRow.cn_no || '').trim();
        if (!cnNo) return rows;

        const basicFreight = roundMoney(parseMoney(snapshotRow.basic_freight));
        const unloading = roundMoney(parseMoney(snapshotRow.unloading));
        const detention = roundMoney(parseMoney(snapshotRow.detention));
        const extraKm = roundMoney(parseMoney(snapshotRow.extra_km));
        const loading = roundMoney(parseMoney(snapshotRow.loading));
        const doorCollection = roundMoney(parseMoney(snapshotRow.door_collection));
        const doorDelivery = roundMoney(parseMoney(snapshotRow.door_delivery));
        const trafficChallan = roundMoney(parseMoney(snapshotRow.traffic_challan));
        const otherCharges = roundMoney(parseMoney(snapshotRow.other_charges));
        const totalAmount = roundMoney(parseMoney(snapshotRow.total_amount));
        const storedFreight = roundMoney(parseMoney(snapshotRow.freight));
        // Repair older snapshots that copied total into freight when only Extra KM (etc.) applied.
        const freight = basicFreight > 0
            ? (storedFreight > 0 ? storedFreight : basicFreight)
            : Math.max(
                0,
                roundMoney(
                    totalAmount
                    - unloading
                    - detention
                    - extraKm
                    - loading
                    - doorCollection
                    - doorDelivery
                    - trafficChallan
                    - otherCharges,
                ),
            );

        rows.push({
            cn_no: cnNo,
            freight_included: Boolean(snapshotRow.freight_included),
            parent_cn_no: snapshotRow.parent_cn_no ? String(snapshotRow.parent_cn_no) : null,
            bkg_date: snapshotRow.bkg_date ? String(snapshotRow.bkg_date) : null,
            invoice_no: snapshotRow.invoice_no ? String(snapshotRow.invoice_no) : cnNo,
            vehicle_no: snapshotRow.vehicle_no ? String(snapshotRow.vehicle_no) : null,
            booking_branch: snapshotRow.booking_branch ? String(snapshotRow.booking_branch) : null,
            loading_station: snapshotRow.loading_station ? String(snapshotRow.loading_station) : null,
            delivery_station: snapshotRow.delivery_station ? String(snapshotRow.delivery_station) : null,
            charge_wt: snapshotRow.charge_wt ? String(snapshotRow.charge_wt) : null,
            load_unit: snapshotRow.load_unit ? String(snapshotRow.load_unit) : null,
            basic_freight: basicFreight,
            charged_weight: snapshotRow.charged_weight == null ? undefined : parseMoney(snapshotRow.charged_weight),
            actual_weight: snapshotRow.actual_weight == null ? undefined : parseMoney(snapshotRow.actual_weight),
            is_fixed_rate: Boolean(snapshotRow.is_fixed_rate)
                || isFixedFreightRate(snapshotRow.freight_rate, snapshotRow.basic_freight),
            freight_rate: roundMoney(parseMoney(snapshotRow.freight_rate)),
            freight,
            unloading,
            detention,
            extra_km: extraKm,
            loading,
            door_collection: doorCollection,
            door_delivery: doorDelivery,
            traffic_challan: trafficChallan,
            other_charges: otherCharges,
            total_amount: totalAmount,
        });

        return rows;
    }, []);
};

const buildLiveSnapshotRows = (record: BillingRecord, consignments: Consignment[]) => {
    const coveredConsignments = buildCoveredConsignments(record, consignments);
    const liveBreakup = buildConsignmentBreakup(coveredConsignments);
    const addedOtherChargesAmount = getSavedAddedOtherChargesAmount(record, liveBreakup.cnChargeTotal);

    const lastBillableIndex = coveredConsignments.reduce((lastIndex, consignment, index) => (
        consignment.freight_included && consignment.parent_cn_id ? lastIndex : index
    ), -1);

    return coveredConsignments.map((consignment, index) => {
        const breakdown = getConsignmentChargeBreakdown(consignment);
        const isIncluded = Boolean(consignment.freight_included && consignment.parent_cn_id);
        const receivesAddedCharges = index === lastBillableIndex;
        const freight = isIncluded ? 0 : breakdown.freight;
        const unloading = breakdown.unloading;
        const detention = breakdown.detention;
        const extraKm = breakdown.extraKm;
        const loading = breakdown.loading;
        const doorCollection = breakdown.doorCollection;
        const doorDelivery = breakdown.doorDelivery;
        const trafficChallan = breakdown.trafficChallan;
        const mergedOtherCharges = roundMoney(
            breakdown.other + (receivesAddedCharges && !isIncluded ? addedOtherChargesAmount : 0),
        );
        const childExtrasTotal = roundMoney(
            unloading
            + detention
            + extraKm
            + loading
            + doorCollection
            + doorDelivery
            + trafficChallan
            + mergedOtherCharges,
        );
        const mergedTotalAmount = isIncluded
            ? childExtrasTotal
            : roundMoney(breakdown.total + (receivesAddedCharges ? addedOtherChargesAmount : 0));

        return {
            cn_no: consignment.cn_no,
            freight_included: Boolean(consignment.freight_included),
            parent_cn_no: consignment.parent_cn_no || null,
            bkg_date: consignment.bkg_date || null,
            invoice_no: consignment.invoice_no || consignment.cn_no || null,
            vehicle_no: consignment.vehicle_no || null,
            booking_branch: consignment.booking_branch || null,
            loading_station: consignment.loading_point || consignment.booking_branch || null,
            delivery_station: consignment.delivery_point || consignment.dest_branch || null,
            charge_wt: formatBillChargeWeight(
                consignment.charged_weight,
                consignment.actual_weight,
                consignment.load_unit,
            ),
            load_unit: consignment.load_unit ? String(consignment.load_unit).toUpperCase() : null,
            basic_freight: isIncluded ? 0 : roundMoney(parseMoney(consignment.basic_freight)),
            charged_weight: parseMoney(consignment.charged_weight),
            actual_weight: parseMoney(consignment.actual_weight),
            freight_rate: isIncluded ? 0 : roundMoney(parseMoney(consignment.freight_rate)),
            is_fixed_rate: isIncluded ? false : isFixedFreightRate(consignment.freight_rate, consignment.basic_freight),
            freight,
            unloading,
            detention,
            extra_km: extraKm,
            loading,
            door_collection: doorCollection,
            door_delivery: doorDelivery,
            traffic_challan: trafficChallan,
            other_charges: mergedOtherCharges,
            total_amount: mergedTotalAmount,
        };
    });
};

const buildBillDetailRows = (record: BillingRecord, consignments: Consignment[]) => {
    if (record.bill_type === 'SUPPLEMENTARY') {
        const d = record.supplement_delta || {};
        return [{ cn_no: record.parent_bill_ref_no || '', bkg_date: record.billing_date, invoice_no: null,
            vehicle_no: null, booking_branch: null, loading_station: null, delivery_station: null,
            charge_wt: null, freight_rate: 0, freight: 0, unloading: Number(d.unloading || 0),
            detention: Number(d.detention || 0), extra_km: Number(d.extra_km || 0), loading: Number(d.loading || 0),
            door_collection: Number(d.door_collection || 0), door_delivery: Number(d.door_delivery || 0),
            traffic_challan: Number(d.traffic_challan || 0),
            other_charges: Number(d.other_charges || 0) + Number(d.added_other || 0) + Number(d.vehicle_cancel || 0),
            total_amount: Number(record.amount) }];
    }
    const snapshotRows = normalizeSnapshotRows(record.consignment_snapshot);
    // A saved bill must not change when its source CN is subsequently edited.
    if (snapshotRows.length > 0) return snapshotRows;
    return buildLiveSnapshotRows(record, consignments);
};

const buildSnapshotBreakup = (
    rows: BillingConsignmentSnapshotRow[],
    addedOtherChargesAmount: number
) => {
    const normalizedAddedOtherChargesAmount = roundMoney(addedOtherChargesAmount);

    if (rows.length === 0) {
        return {
            freightTotal: 0,
            unloadingTotal: 0,
            detentionTotal: 0,
            extraKmTotal: 0,
            loadingChargeTotal: 0,
            doorCollectionTotal: 0,
            doorDeliveryTotal: 0,
            trafficChallanTotal: 0,
            otherChargeTotal: 0,
            billOtherChargeTotal: normalizedAddedOtherChargesAmount,
            cnChargeTotal: 0,
            addedOtherChargesAmount: normalizedAddedOtherChargesAmount,
            finalBillAmount: normalizedAddedOtherChargesAmount,
        };
    }

    const totals = rows.reduce((summary, row) => {
        const isChild = isFreightIncludedCn(row);
        // Child freight is on parent — still count any extra charges on the child row.
        if (!isChild) {
            summary.freightTotal += row.freight;
        }
        summary.unloadingTotal += row.unloading;
        summary.detentionTotal += row.detention;
        summary.extraKmTotal += row.extra_km;
        summary.loadingChargeTotal += row.loading;
        summary.doorCollectionTotal += row.door_collection;
        summary.doorDeliveryTotal += row.door_delivery;
        summary.trafficChallanTotal += row.traffic_challan;
        summary.billOtherChargeTotal += row.other_charges;
        summary.finalBillAmount += row.total_amount;
        return summary;
    }, {
        freightTotal: 0,
        unloadingTotal: 0,
        detentionTotal: 0,
        extraKmTotal: 0,
        loadingChargeTotal: 0,
        doorCollectionTotal: 0,
        doorDeliveryTotal: 0,
        trafficChallanTotal: 0,
        billOtherChargeTotal: 0,
        finalBillAmount: 0,
    });

    const normalizedFinalBillAmount = roundMoney(totals.finalBillAmount);
    const normalizedBillOtherChargeTotal = roundMoney(totals.billOtherChargeTotal);

    return {
        freightTotal: roundMoney(totals.freightTotal),
        unloadingTotal: roundMoney(totals.unloadingTotal),
        detentionTotal: roundMoney(totals.detentionTotal),
        extraKmTotal: roundMoney(totals.extraKmTotal),
        loadingChargeTotal: roundMoney(totals.loadingChargeTotal),
        doorCollectionTotal: roundMoney(totals.doorCollectionTotal),
        doorDeliveryTotal: roundMoney(totals.doorDeliveryTotal),
        trafficChallanTotal: roundMoney(totals.trafficChallanTotal),
        otherChargeTotal: roundMoney(normalizedBillOtherChargeTotal - normalizedAddedOtherChargesAmount),
        billOtherChargeTotal: normalizedBillOtherChargeTotal,
        cnChargeTotal: roundMoney(normalizedFinalBillAmount - normalizedAddedOtherChargesAmount),
        addedOtherChargesAmount: normalizedAddedOtherChargesAmount,
        finalBillAmount: normalizedFinalBillAmount,
    };
};

const getBillDownloadName = (billRefNo?: string | null, recordId?: string) => {
    const rawValue = String(billRefNo || recordId || 'billing-record').trim();
    const safeValue = rawValue
        .replace(/[\\/:*?"<>|]/g, '-')
        .replace(/\s+/g, ' ')
        .trim();

    const finalValue = /-\d+$/.test(safeValue) ? safeValue : `${safeValue}-1`;
    return `Bill no.${finalValue}.pdf`;
};

const formatTableAmount = (value: number) => (Math.abs(value) < 0.01 ? '' : fmt(value));

/** Child CN charge columns: always show a number (0 when nothing entered). */
const formatChildTableAmount = (value: number) => fmt(value || 0);

const formatSignedTableAmount = (value: number) => {
    if (Math.abs(value) < 0.01) return '';
    const absoluteValue = fmt(Math.abs(value));
    return value < 0 ? `-${absoluteValue}` : absoluteValue;
};

const formatChildSignedTableAmount = (value: number) => {
    const absoluteValue = fmt(Math.abs(value || 0));
    return value < 0 ? `-${absoluteValue}` : absoluteValue;
};

function buildCoveredConsignments(record: BillingRecord, consignments: Consignment[]) {
    const covered = new Set((record.covered_cn_nos || []).map((cn) => cn.trim()).filter(Boolean));
    if (covered.size > 0) {
        const order = new Map((record.covered_cn_nos || []).map((cn, index) => [cn.trim(), index]));
        return consignments
            .filter((c) => covered.has(c.cn_no))
            .sort((a, b) => (order.get(a.cn_no) ?? 9999) - (order.get(b.cn_no) ?? 9999));
    }

    if (record.billing_period_from || record.billing_period_to) {
        return consignments.filter((c) => {
            const bookingDate = c.bkg_date?.slice(0, 10) || '';
            if (record.billing_period_from && bookingDate < record.billing_period_from) return false;
            if (record.billing_period_to && bookingDate > record.billing_period_to) return false;
            return true;
        });
    }

    return [];
}

export function EditBillingDialog({
    open,
    onClose,
    partyId,
    record,
    onSuccess,
    consignments,
}: {
    open: boolean;
    onClose: () => void;
    partyId: string;
    record: BillingRecord | null;
    onSuccess: () => void;
    consignments: BillingConsignmentOption[];
}) {
    const [form, setForm] = useState({
        billing_date: '',
        amount: '',
        bill_ref_no: '',
        narration: '',
        covered_cn_nos: [] as string[],
        vehicle_cancel_items: [] as BillingVehicleCancelDraftItem[],
    });
    const [saving, setSaving] = useState(false);
    const [reassignOpen, setReassignOpen] = useState(false);

    useEffect(() => {
        if (!record) return;

        const savedAddedOtherCharges = getSavedAddedOtherChargesAmount(record);
        setForm({
            billing_date: normalizeDate(record.billing_date),
            amount: Math.abs(savedAddedOtherCharges) < 0.01 ? '' : savedAddedOtherCharges.toFixed(2),
            bill_ref_no: splitBillRefSuffix(record.bill_ref_no, record.billing_date),
            narration: record.narration || '',
            covered_cn_nos: record.covered_cn_nos || [],
            vehicle_cancel_items: vehicleCancelItemsToDrafts(record.vehicle_cancel_items || []),
        });
    }, [record, consignments]);

    const selectedConsignments = useMemo(
        () => consignments.filter((consignment) => form.covered_cn_nos.includes(consignment.cn_no)),
        [consignments, form.covered_cn_nos]
    );

    const consignmentBreakup = useMemo(
        () => buildConsignmentBreakup(selectedConsignments),
        [selectedConsignments]
    );
    const billRefPrefix = useMemo(
        () => getBillRefPrefix(form.billing_date),
        [form.billing_date]
    );

    const enteredOtherChargeAmount = roundMoney(parseMoney(form.amount));
    const vehicleCancelTotal = sumVehicleCancelCharges(vehicleCancelDraftToItems(form.vehicle_cancel_items));
    const suggestedBillTotal = consignmentBreakup.cnChargeTotal;
    const displayedOtherChargeTotal = roundMoney(consignmentBreakup.otherChargeTotal + enteredOtherChargeAmount);
    const finalBillAmount = roundMoney(consignmentBreakup.cnChargeTotal + enteredOtherChargeAmount + vehicleCancelTotal);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!record) return;

        const vehicleCancelValidationError = validateVehicleCancelDrafts(form.vehicle_cancel_items);
        if (vehicleCancelValidationError) {
            toast.error(vehicleCancelValidationError);
            return;
        }

        const selectableCnNos = new Set(
            consignments
                .filter((consignment) => !consignment._invalid)
                .map((consignment) => consignment.cn_no),
        );
        const droppedInvalidCnNos = form.covered_cn_nos.filter((cnNo) => !selectableCnNos.has(cnNo));
        const nextCoveredCnNos = form.covered_cn_nos.filter((cnNo) => selectableCnNos.has(cnNo));

        if (finalBillAmount <= 0) {
            toast.error('Bill amount must be greater than zero');
            return;
        }
        setSaving(true);
        try {
            const res = await fetch(`/api/ledger/${partyId}/billing/${record.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    billing_date: form.billing_date,
                    added_other_charges_amount: enteredOtherChargeAmount,
                    vehicle_cancel_items: vehicleCancelDraftToItems(form.vehicle_cancel_items),
                    bill_ref_no: composeBillRefNo(form.billing_date, form.bill_ref_no) || null,
                    narration: form.narration.trim(),
                    covered_cn_nos: nextCoveredCnNos.length > 0 ? nextCoveredCnNos : null,
                }),
            });

            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to update billing record');
            }

            notifyDocumentNumberChange();
            if (droppedInvalidCnNos.length > 0) {
                toast.success(`Billing record updated. Removed invalid CN: ${droppedInvalidCnNos.join(', ')}`);
            } else {
                toast.success('Billing record updated');
            }
            onSuccess();
            onClose();
        } catch (error: unknown) {
            toast.error(error instanceof Error ? error.message : 'Failed to update billing record');
        } finally {
            setSaving(false);
        }
    };

    return (
        <>
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent className="max-w-[95vw] w-[95vw] sm:max-w-[95vw] max-h-[95vh] p-0 overflow-hidden border-none shadow-2xl flex flex-col">
                <DialogHeader className="px-6 py-4 border-b bg-slate-50">
                    <DialogTitle className="flex items-center gap-2">
                        <Pencil className="h-4 w-4 text-primary" /> Edit Billing Record
                    </DialogTitle>
                    <DialogDescription>
                        Update the bill details here. The typed amount is added into the bill other-charges column.
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto">
                    <div className="grid gap-6 p-6 lg:grid-cols-[1.05fr_0.95fr]">
                        <div className="space-y-4">
                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold uppercase text-muted-foreground">Billing Date *</Label>
                                    <Input type="date" value={form.billing_date} onChange={(e) => setForm((f) => ({ ...f, billing_date: e.target.value }))} className="h-9" required />
                                </div>
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold uppercase text-muted-foreground">Bill Ref No</Label>
                                    <div className="flex h-9 overflow-hidden rounded-md border bg-background shadow-sm">
                                        <div className="flex items-center border-r bg-muted/40 px-3 text-xs font-bold text-muted-foreground">
                                            {billRefPrefix}
                                        </div>
                                        <Input
                                            value={form.bill_ref_no}
                                            onChange={(e) => setForm((f) => ({ ...f, bill_ref_no: e.target.value }))}
                                            className="h-full border-0 shadow-none focus-visible:ring-0"
                                            placeholder="Enter bill number"
                                        />
                                    </div>
                                </div>
                            </div>
                            <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold uppercase text-muted-foreground">Add In Other Charges (₹)</Label>
                                    <Input
                                        type="number"
                                        step="0.01"
                                        value={form.amount}
                                        onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                                        className="h-9 font-mono"
                                    />
                                </div>
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => setForm((current) => ({
                                        ...current,
                                        amount: '',
                                    }))}
                                >
                                    Use CN Total
                                </Button>
                            </div>
                            <div className="space-y-1.5">
                                <Label className="text-xs font-bold uppercase text-muted-foreground">Description</Label>
                                <Input value={form.narration} onChange={(e) => setForm((f) => ({ ...f, narration: e.target.value }))} className="h-9" />
                            </div>

                            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 flex flex-col gap-2">
                                <p className="text-xs font-bold uppercase text-amber-800">Billed party</p>
                                <p className="text-xs text-muted-foreground">
                                    Move this bill, its covered CNs, and (if you confirm) its payments to another party.
                                </p>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="h-9 w-fit gap-1.5 border-amber-300 text-amber-800 hover:bg-amber-100"
                                    onClick={() => setReassignOpen(true)}
                                >
                                    <Building2 className="h-4 w-4" /> Change billed party
                                </Button>
                            </div>

                            <BillingVehicleCancelEditor
                                items={form.vehicle_cancel_items}
                                onChange={(vehicle_cancel_items) => setForm((current) => ({ ...current, vehicle_cancel_items }))}
                            />
                        </div>
                        <div className="space-y-4">
                            <div className="space-y-1.5">
                                <Label className="text-xs font-bold uppercase text-muted-foreground">CNs Covered</Label>
                                <BillingConsignmentPicker
                                    consignments={consignments}
                                    value={form.covered_cn_nos}
                                    onChange={(covered_cn_nos) => setForm((f) => ({ ...f, covered_cn_nos }))}
                                />
                            </div>

                            <div className="rounded-lg border bg-muted/10">
                                <div className="border-b px-4 py-3">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Updated Bill Breakup</div>
                                    <div className="text-xs text-muted-foreground">Every CN freight-detail charge is shown here. The entered amount is added on top and shown inside bill other charges.</div>
                                </div>
                                <div className="space-y-2 p-4 text-sm">
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">CN Freight</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.freightTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Unloading Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.unloadingTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Detention Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.detentionTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Extra KM Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.extraKmTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Loading Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.loadingChargeTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Door Coll Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.doorCollectionTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Door Del Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.doorDeliveryTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Traffic Challan Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.trafficChallanTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">CN Other Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.otherChargeTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Added Other Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(enteredOtherChargeAmount)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Vehicle Cancellation Charges</span>
                                        <span className="font-mono font-semibold">₹{fmt(vehicleCancelTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">Bill Other Charges Column</span>
                                        <span className="font-mono font-semibold">₹{fmt(displayedOtherChargeTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">CN Total</span>
                                        <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.cnChargeTotal)}</span>
                                    </div>
                                    <div className="flex items-center justify-between border-t pt-2 font-bold">
                                        <span>Final Bill Amount</span>
                                        <span className="font-mono text-primary">₹{fmt(finalBillAmount)}</span>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <span className="text-muted-foreground">CN Total Without Added Amount</span>
                                        <span className="font-mono font-semibold">₹{fmt(suggestedBillTotal)}</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className="flex justify-end gap-2 border-t bg-slate-50 px-6 py-4">
                        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
                        <Button type="submit" disabled={saving} className="gap-2">
                            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                            Save Changes
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
        <ReassignPartyDialog
            open={reassignOpen}
            onClose={() => setReassignOpen(false)}
            title="Reassign Bill to Different Party"
            description={`Move bill "${record?.bill_ref_no || ''}" and its covered CNs to another party's ledger. If it has payments, you must confirm moving those too. Otherwise the bill and CNs move directly.`}
            currentPartyId={partyId}
            recordKind="bill"
            previewUrl={record ? `/api/ledger/${partyId}/billing/${record.id}/reassign-party` : undefined}
            onConfirm={async (newPartyId, newPartyName, confirmMovePayments, reason) => {
                if (!record) return;
                const res = await fetch(`/api/ledger/${partyId}/billing/${record.id}/reassign-party`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        new_party_id: newPartyId,
                        confirm_move_payments: confirmMovePayments,
                        reason,
                    }),
                });
                const json = await res.json() as { error?: string; moved_payment_count?: number; moved_cn_count?: number };
                if (!res.ok) {
                    toast.error(json.error || 'Failed to reassign');
                    throw new Error(json.error || 'Failed to reassign');
                }
                const extras = [
                    json.moved_cn_count ? `${json.moved_cn_count} CN${json.moved_cn_count === 1 ? '' : 's'}` : null,
                    json.moved_payment_count ? `${json.moved_payment_count} payment${json.moved_payment_count === 1 ? '' : 's'}` : null,
                ].filter(Boolean).join(', ');
                toast.success(`Bill moved to ${newPartyName}${extras ? ` (${extras} moved)` : ''}`);
                onSuccess();
                onClose();
            }}
        />
        </>
    );
}

export function BillingRecordViewDialog({
    open,
    onClose,
    party,
    record,
    consignments,
    isAdmin,
    onEdit,
}: {
    open: boolean;
    onClose: () => void;
    party: PartyInfo | null;
    record: BillingRecord | null;
    consignments: Consignment[];
    isAdmin: boolean;
    onEdit: () => void;
}) {
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const [logoBase64, setLogoBase64] = useState<string | null>(null);

    useEffect(() => {
        let active = true;
        const loadLogo = async () => {
            try {
                const logoDataUrl = await loadPdfLogo();
                if (active) setLogoBase64(logoDataUrl);
            } catch {
                if (active) setLogoBase64(null);
            }
        };
        void loadLogo();
        return () => { active = false; };
    }, []);

    const billDetailRows = useMemo(() => {
        if (!record) return [];
        return buildBillDetailRows(record, consignments);
    }, [record, consignments]);

    const billAmount = roundMoney(parseMoney(record?.amount));
    const vehicleCancelItems = useMemo(
        () => normalizeVehicleCancelItems(record?.vehicle_cancel_items),
        [record]
    );
    const vehicleCancelTotal = useMemo(
        () => sumVehicleCancelCharges(vehicleCancelItems),
        [vehicleCancelItems]
    );
    const addedOtherChargesAmount = useMemo(
        () => getSavedAddedOtherChargesAmount(record),
        [record]
    );
    const consignmentBreakup = useMemo(
        () => buildSnapshotBreakup(billDetailRows, addedOtherChargesAmount),
        [billDetailRows, addedOtherChargesAmount]
    );
    const issuingBranch = billDetailRows[0]?.booking_branch || party?.branch_code || '—';

    const handlePrint = async (mode: 'print' | 'download') => {
        if (!party || !record) return;

        if (record.status === 'CANCELLED') {
            toast.error('Cancelled bills are excluded from PDF export');
            return;
        }

        const logoUrl = logoBase64 || `${window.location.origin}${VGT_LOGO_PATH}`;
        const displayTotal = roundMoney(parseMoney(record.amount));
        const branchDisplay = (() => {
            const normalized = toUpperText(issuingBranch);
            if (!normalized || normalized === '—') return 'Vizianagaram';
            if (normalized === 'VZM' || normalized === 'VIZIANAGARAM') return 'Vizianagaram';
            return normalized.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase());
        })();
        const partyName = toUpperText(party.name).startsWith('M/S')
            ? toUpperText(party.name)
            : `M/S. ${toUpperText(party.name)}`;
        const [rawAddressLine1, addressLine2] = splitAddressLines(party.address);
        const rawAddressStateLine = formatAddressLine2(rawAddressLine1, addressLine2);
        const { addressLine1, addressStateLine } = withPartyPincode(
            rawAddressLine1,
            rawAddressStateLine,
            party.pincode,
        );
        const amountWords = numberToWords(Math.abs(displayTotal)).replace(/^Rupees\s+/i, '').trim();
        const isDefaultNarration = !record.narration ||
            record.narration.trim() === 'Freight bill' ||
            record.narration.trim().startsWith('Freight bill ') ||
            record.narration.trim() === `Freight bill ${record.bill_ref_no}`;
        const narrationValue = !isDefaultNarration && record.narration ? record.narration : '&nbsp;';
        const narrationHtml = `<div class="remark-title">Remarks :</div><div>${narrationValue}</div>`;
        const detailRows = billDetailRows.length > 0
            ? billDetailRows.map((row) => {
                const isChild = isFreightIncludedCn(row);
                const includeRateLabel = formatBillIncludeRateLabel(row);
                const amountFmt = isChild ? formatChildTableAmount : formatTableAmount;
                const signedFmt = isChild ? formatChildSignedTableAmount : formatSignedTableAmount;
                return {
                cnNo: formatBillCnNo(row.cn_no, row),
                isFreightIncluded: isChild,
                date: fmtDotDate(row.bkg_date),
                invoiceNo: row.invoice_no || row.cn_no || '—',
                vehicleNo: toUpperText(row.vehicle_no) || '—',
                loadingStation: toUpperText(row.loading_station || row.booking_branch) || '—',
                deliveryStation: toUpperText(row.delivery_station) || '—',
                chargeWt: resolveBillChargeWeightDisplay(row),
                rate: includeRateLabel || formatBillRateDisplay({
                    freightRate: row.freight_rate,
                    basicFreight: row.basic_freight,
                    loadUnit: row.load_unit,
                    isFixedRate: row.is_fixed_rate,
                }),
                freight: amountFmt(row.freight),
                unloading: amountFmt(row.unloading),
                detention: amountFmt(row.detention),
                extraKm: amountFmt(row.extra_km),
                loading: amountFmt(row.loading),
                otherCharges: signedFmt(
                    row.other_charges + row.door_collection + row.door_delivery + row.traffic_challan,
                ),
                totalAmount: signedFmt(row.total_amount),
            };
            })
            : [{
                cnNo: record.bill_ref_no || '—',
                date: fmtDotDate(record.billing_date),
                invoiceNo: record.bill_ref_no || '—',
                vehicleNo: '—',
                loadingStation: toUpperText(issuingBranch) || '—',
                deliveryStation: '—',
                chargeWt: '—',
                rate: '',
                freight: '',
                unloading: '',
                detention: '',
                extraKm: '',
                loading: '',
                otherCharges: '',
                totalAmount: fmt(displayTotal),
            }];
        const iframe = iframeRef.current;
        if (!iframe) return;
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (!doc) return;

        await renderBillPdfPages(doc, {
            logoUrl,
            partyName,
            addressLine1,
            addressStateLine,
            partyGstin: party.gstin || null,
            branchDisplay,
            billRefNo: record.bill_ref_no || '',
            billTypeLabel: record.bill_type === 'SUPPLEMENTARY' ? (record.amount < 0 ? 'SUPPLEMENTARY CREDIT' : 'SUPPLEMENTARY BILL') : undefined,
            parentBillRefNo: record.parent_bill_ref_no,
            billRefFallback: `VGT-${record.id.slice(0, 8).toUpperCase()}`,
            billingDate: fmtDotDate(record.billing_date),
            displayTotal,
            amountWords,
            narrationHtml,
            detailRows,
            vehicleCancelItems,
            status: record.status,
        });

        if (mode === 'print') {
            iframe.contentWindow?.focus();
            iframe.contentWindow?.print();
            return;
        }

        await downloadBillPdfFromDocument(doc, getBillDownloadName(record.bill_ref_no, record.id), {
            showCancelWatermark: record.status === 'CANCELLED',
        });
    };

    if (!party || !record) return null;

    return (
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent className="max-w-[95vw] w-[95vw] h-[95vh] p-0 overflow-hidden border-none shadow-2xl flex flex-col sm:max-w-[95vw]">
                <iframe
                    ref={iframeRef}
                    style={{
                        position: 'fixed',
                        left: '-10000px',
                        top: 0,
                        width: '1400px',
                        height: '1000px',
                        border: 'none',
                        opacity: 0,
                        pointerEvents: 'none',
                    }}
                />
                <DialogHeader className="bg-primary px-6 py-4 flex-shrink-0 flex flex-row items-center justify-between space-y-0 text-white">
                    <div className="flex flex-col">
                        <div className="flex items-center gap-3">
                            <DialogTitle className="text-xl font-bold flex items-center gap-2">
                                <Eye className="h-5 w-5 opacity-80" />
                                <span className="opacity-70">Bill No:</span>
                                <span className="tracking-wide">{record.bill_ref_no || '—'}</span>
                            </DialogTitle>
                            <Badge className="bg-white/20 text-white border-white/20 hover:bg-white/30 text-[10px] uppercase tracking-wider px-2 py-0.5">
                                {record.status}
                            </Badge>
                        </div>
                        <DialogDescription className="text-white/70 text-xs mt-1">
                            Bill dated <span className="font-mono">{fmtDate(record.billing_date)}</span>
                        </DialogDescription>
                    </div>
                    <div className="flex flex-wrap gap-2 justify-end">
                        {record.status === 'ACTIVE' && (
                            <>
                        <Button
                            variant="outline"
                            className="gap-2 border-white/50 bg-white text-primary hover:bg-white/90 hover:text-primary"
                            onClick={() => void handlePrint('print')}
                        >
                            <Printer className="h-4 w-4" /> Print
                        </Button>
                        <Button
                            variant="outline"
                            className="gap-2 border-white/50 bg-white text-primary hover:bg-white/90 hover:text-primary"
                            onClick={() => void handlePrint('download')}
                        >
                            <Download className="h-4 w-4" /> Download PDF
                        </Button>
                            </>
                        )}
                        {isAdmin && record.status === 'ACTIVE' && record.bill_type !== 'SUPPLEMENTARY' && (
                            <Button
                                className="gap-2 bg-white text-primary hover:bg-white/90"
                                onClick={onEdit}
                            >
                                <Pencil className="h-4 w-4" /> Edit Bill
                            </Button>
                        )}
                    </div>
                </DialogHeader>

                {record.bill_type === 'SUPPLEMENTARY' ? <div className="flex-1 overflow-y-auto"><SupplementaryBillDetails record={record} /></div> : (
                <div className="flex-1 overflow-y-auto bg-slate-50/50 p-6 space-y-4">

                    <div className="grid md:grid-cols-2 gap-4">
                        <Card><CardContent className="p-4 space-y-2">
                            <div className="text-[11px] font-bold uppercase text-muted-foreground">Party</div>
                            <div className="text-base font-black text-primary">{party.name}</div>
                            <div className="text-sm text-muted-foreground">Code: {party.code || '—'}</div>
                            <div className="text-sm text-muted-foreground">GSTIN: {party.gstin || '—'}</div>
                            <div className="text-sm text-muted-foreground whitespace-pre-wrap">
                                {[party.address, party.pincode].filter(Boolean).join(', ') || 'Address not available'}
                            </div>
                        </CardContent></Card>
                        <Card><CardContent className="p-4 space-y-2">
                            <div className="flex items-center justify-between">
                                <div>
                                    <div className="text-[11px] font-bold uppercase text-muted-foreground">Bill Ref No</div>
                                    <div className="text-base font-black">{record.bill_ref_no || '—'}</div>
                                </div>
                                <Badge variant={record.status === 'ACTIVE' ? 'default' : 'outline'}
                                    className={record.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}>
                                    {record.status}
                                </Badge>
                            </div>
                            <div className="text-sm">Bill Date: <span className="font-medium">{fmtDate(record.billing_date)}</span></div>
                            <div className="text-sm">Issuing Branch: <span className="font-medium">{issuingBranch}</span></div>
                            <div className="text-sm">Matched LR Count: <span className="font-medium">{billDetailRows.length || (record.covered_cn_nos?.length || 0)}</span></div>
                            <div className="text-sm">Amount: <span className="font-black text-emerald-700 font-mono">₹{fmt(billAmount)}</span></div>
                            <div className="text-sm">CN Freight: <span className="font-black text-primary font-mono">₹{fmt(consignmentBreakup.freightTotal)}</span></div>
                            <div className="text-sm">Unloading Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.unloadingTotal)}</span></div>
                            <div className="text-sm">Detention Charges: <span className="font-black text-amber-700 font-mono">₹{fmt(consignmentBreakup.detentionTotal)}</span></div>
                            <div className="text-sm">Extra KM Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.extraKmTotal)}</span></div>
                            <div className="text-sm">Loading Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.loadingChargeTotal)}</span></div>
                            <div className="text-sm">Door Coll Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.doorCollectionTotal)}</span></div>
                            <div className="text-sm">Door Del Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.doorDeliveryTotal)}</span></div>
                            <div className="text-sm">Traffic Challan Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.trafficChallanTotal)}</span></div>
                            <div className="text-sm">CN Other Charges: <span className="font-black text-slate-700 font-mono">₹{fmt(consignmentBreakup.otherChargeTotal)}</span></div>
                            <div className="text-sm">Added Other Charges: <span className="font-black text-slate-900 font-mono">₹{fmt(consignmentBreakup.addedOtherChargesAmount)}</span></div>
                            <div className="text-sm">Vehicle Cancellation Charges: <span className="font-black text-amber-700 font-mono">₹{fmt(vehicleCancelTotal)}</span></div>
                            <div className="text-sm">Bill Other Charges Column: <span className="font-black text-slate-900 font-mono">₹{fmt(consignmentBreakup.billOtherChargeTotal)}</span></div>
                            <div className="text-sm">CN Total: <span className="font-black text-foreground font-mono">₹{fmt(consignmentBreakup.cnChargeTotal)}</span></div>
                        </CardContent></Card>
                    </div>

                    <Card>
                        <CardContent className="p-4 space-y-3">
                            <div className="text-[11px] font-bold uppercase text-muted-foreground">Narration</div>
                            <div className="text-sm">{record.narration || '—'}</div>
                            <div className="text-[11px] font-bold uppercase text-muted-foreground pt-2">Amount In Words</div>
                            <div className="text-sm font-semibold text-primary">{numberToWords(billAmount)}</div>
                            {record.status === 'CANCELLED' && (
                                <>
                                    <div className="text-[11px] font-bold uppercase text-muted-foreground pt-2">Cancel Reason</div>
                                    <div className="text-sm text-destructive">{record.cancel_reason || '—'}</div>
                                </>
                            )}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardContent className="p-4">
                            <div className="flex items-center justify-between mb-3">
                                <div className="text-[11px] font-bold uppercase text-muted-foreground">Covered CN Details</div>
                                <div className="text-xs text-muted-foreground">{billDetailRows.length} matched consignments</div>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm border-collapse">
                                    <thead>
                                        <tr className="border-b bg-muted/30">
                                            <th className="text-left p-2 font-bold text-xs">SL</th>
                                            <th className="text-left p-2 font-bold text-xs">CN No</th>
                                            <th className="text-left p-2 font-bold text-xs">Date</th>
                                            <th className="text-left p-2 font-bold text-xs">Invoice No</th>
                                            <th className="text-left p-2 font-bold text-xs">Vehicle</th>
                                            <th className="text-left p-2 font-bold text-xs">Loading</th>
                                            <th className="text-left p-2 font-bold text-xs">Destination</th>
                                            <th className="text-right p-2 font-bold text-xs">Wt.</th>
                                            <th className="text-right p-2 font-bold text-xs">Rate</th>
                                            <th className="text-right p-2 font-bold text-xs">Freight</th>
                                            <th className="text-right p-2 font-bold text-xs">Unload</th>
                                            <th className="text-right p-2 font-bold text-xs">Detention</th>
                                            <th className="text-right p-2 font-bold text-xs">Extra KM</th>
                                            <th className="text-right p-2 font-bold text-xs">Loading Charges</th>
                                            <th className="text-right p-2 font-bold text-xs">Door Coll</th>
                                            <th className="text-right p-2 font-bold text-xs">Door Del</th>
                                            <th className="text-right p-2 font-bold text-xs">Other Charges</th>
                                            <th className="text-right p-2 font-bold text-xs">Total</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {billDetailRows.length > 0 ? (
                                            <>
                                                {billDetailRows.map((row, index) => {
                                                    const isChild = isFreightIncludedCn(row);
                                                    const includeRateLabel = formatBillIncludeRateLabel(row);
                                                    return (
                                                        <tr key={`${row.cn_no}-${index}`} className="border-b last:border-0 even:bg-[var(--table-row-even)]">
                                                            <td className="p-2 text-xs">{index + 1}</td>
                                                            <td className="p-2 font-mono text-xs font-bold text-primary">
                                                                {formatBillCnNo(row.cn_no, row)}
                                                            </td>
                                                            <td className="p-2 text-xs">{fmtDate(row.bkg_date)}</td>
                                                            <td className="p-2 text-xs">{row.invoice_no || '—'}</td>
                                                            <td className="p-2 text-xs">{row.vehicle_no || '—'}</td>
                                                            <td className="p-2 text-xs">{row.loading_station || row.booking_branch || '—'}</td>
                                                            <td className="p-2 text-xs">{row.delivery_station || '—'}</td>
                                                            <td className="p-2 text-right text-xs font-mono">{resolveBillChargeWeightDisplay(row)}</td>
                                                            <td className={`p-2 text-right text-xs font-mono ${isChild ? 'text-blue-700 font-bold' : ''}`}>
                                                                {includeRateLabel || resolveBillRateDisplay(row, '0.00')}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.freight || 0)}` : `₹${fmt(row.freight)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.unloading || 0)}` : `₹${fmt(row.unloading)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.detention || 0)}` : `₹${fmt(row.detention)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.extra_km || 0)}` : `₹${fmt(row.extra_km)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.loading || 0)}` : `₹${fmt(row.loading)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.door_collection || 0)}` : `₹${fmt(row.door_collection)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {isChild ? `₹${fmt(row.door_delivery || 0)}` : `₹${fmt(row.door_delivery)}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {`${row.other_charges < 0 ? '-' : ''}₹${fmt(Math.abs(row.other_charges || 0))}`}
                                                            </td>
                                                            <td className="p-2 text-right text-xs font-mono">
                                                                {`${row.total_amount < 0 ? '-' : ''}₹${fmt(Math.abs(row.total_amount || 0))}`}
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                                {vehicleCancelItems.map((item, index) => (
                                                    <tr key={`vehicle-cancel-${index}`} className="border-b last:border-0 bg-amber-50/40">
                                                        <td className="p-2 text-xs">{billDetailRows.length + index + 1}</td>
                                                        <td className="p-2 text-xs text-muted-foreground">—</td>
                                                        <td className="p-2 text-xs">{fmtDate(item.cancellation_date)}</td>
                                                        <td className="p-2 text-xs">—</td>
                                                        <td className="p-2 font-mono text-xs font-bold text-primary">{item.vehicle_no}</td>
                                                        <td className="p-2 text-xs">{item.from_station || '—'}</td>
                                                        <td className="p-2 text-xs">{item.to_station || '—'}</td>
                                                        <td colSpan={10} className="p-2 text-xs font-bold uppercase text-amber-800">
                                                            Vehicle Cancellation Charges
                                                        </td>
                                                        <td className="p-2 text-right text-xs font-mono font-bold text-amber-700">₹{fmt(item.charges)}</td>
                                                    </tr>
                                                ))}
                                            </>
                                        ) : vehicleCancelItems.length > 0 ? (
                                            vehicleCancelItems.map((item, index) => (
                                                <tr key={`vehicle-cancel-only-${index}`} className="border-b last:border-0 bg-amber-50/40">
                                                    <td className="p-2 text-xs">{index + 1}</td>
                                                    <td className="p-2 text-xs text-muted-foreground">—</td>
                                                    <td className="p-2 text-xs">{fmtDate(item.cancellation_date)}</td>
                                                    <td className="p-2 text-xs">—</td>
                                                    <td className="p-2 font-mono text-xs font-bold text-primary">{item.vehicle_no}</td>
                                                    <td className="p-2 text-xs">{item.from_station || '—'}</td>
                                                    <td className="p-2 text-xs">{item.to_station || '—'}</td>
                                                    <td colSpan={10} className="p-2 text-xs font-bold uppercase text-amber-800">
                                                        Vehicle Cancellation Charges
                                                    </td>
                                                    <td className="p-2 text-right text-xs font-mono font-bold text-amber-700">₹{fmt(item.charges)}</td>
                                                </tr>
                                            ))
                                        ) : (
                                            <tr>
                                                <td colSpan={18} className="p-3 text-center text-xs text-muted-foreground">
                                                    No exact CN rows matched this bill. The PDF will still include the saved narration and bill amount.
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                            {(record.covered_cn_nos || []).length > 0 && (
                                <div className="mt-3 text-xs text-muted-foreground">
                                    Saved CN list: <span className="font-mono">{record.covered_cn_nos?.join(', ')}</span>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>                )}

            </DialogContent>
        </Dialog>
    );
}
