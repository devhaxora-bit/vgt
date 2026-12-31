import type { createClient } from '@/utils/supabase/server';
import {
    formatBillChargeWeight,
    isFixedFreightRate,
} from '@/lib/billFreightDisplay';
import {
    normalizeVehicleCancelItems,
    sumVehicleCancelCharges,
    type BillingVehicleCancelItem,
} from '@/lib/billingVehicleCancel';
import { parseMoney, roundMoney } from '@/lib/money';
import { normalizeCnKey } from '@/lib/utils/cnKey';
import { isPlaceholderCoveredCn } from '@/lib/utils/invalidCoveredCn';

type SupabaseLike = Awaited<ReturnType<typeof createClient>>;

type BillingSnapshotConsignment = {
    id: string;
    updated_at?: string;
    cn_no: string;
    freight_included?: boolean | null;
    parent_cn_id?: string | null;
    parent_cn_no?: string | null;
    invoice_no?: string | null;
    bkg_date?: string | null;
    booking_branch?: string | null;
    loading_point?: string | null;
    dest_branch?: string | null;
    delivery_point?: string | null;
    actual_weight?: number | string | null;
    charged_weight?: number | string | null;
    load_unit?: string | null;
    total_freight?: number | string | null;
    basic_freight?: number | string | null;
    freight_rate?: number | string | null;
    unload_charges?: number | string | null;
    retention_charges?: number | string | null;
    extra_km_charges?: number | string | null;
    mhc_charges?: number | string | null;
    door_coll_charges?: number | string | null;
    door_del_charges?: number | string | null;
    traffic_challan_charges?: number | string | null;
    other_charges?: number | string | null;
    vehicle_no?: string | null;
};

export interface BillingConsignmentSnapshotRow {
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
    is_fixed_rate?: boolean;
    freight_rate: number;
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

export interface PreparedBillingSnapshot {
    consignmentVersions: Record<string, string>;
    normalizedCoveredCnNos: string[] | null;
    consignmentSnapshot: BillingConsignmentSnapshotRow[];
    cnTotalAmount: number;
    addedOtherChargesAmount: number;
    vehicleCancelItems: BillingVehicleCancelItem[];
    vehicleCancelChargesTotal: number;
    finalBillAmount: number;
}

const getConsignmentExtraCharges = (
    consignment: Pick<BillingSnapshotConsignment, 'unload_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
) : number => {
    const chargeValues: Array<number | string | null | undefined> = [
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
    consignment: Pick<BillingSnapshotConsignment, 'basic_freight' | 'total_freight' | 'retention_charges' | 'unload_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
) => {
    const baseFreight = parseMoney(consignment.basic_freight);
    if (baseFreight > 0) return baseFreight;

    const totalFreight = parseMoney(consignment.total_freight);
    const detention = parseMoney(consignment.retention_charges);
    const extraCharges = getConsignmentExtraCharges(consignment);
    // Never fall back to total_freight — that double-counts Extra KM / other charges
    // when basic_freight is 0 (e.g. extra-only CN lines).
    return Math.max(0, roundMoney(totalFreight - detention - extraCharges));
};

const getConsignmentChargeBreakdown = (
    consignment: Pick<BillingSnapshotConsignment, 'basic_freight' | 'total_freight' | 'unload_charges' | 'retention_charges' | 'extra_km_charges' | 'mhc_charges' | 'door_coll_charges' | 'door_del_charges' | 'traffic_challan_charges' | 'other_charges'>
) => {
    const freight = roundMoney(getConsignmentBaseFreight(consignment));
    const unloading = roundMoney(parseMoney(consignment.unload_charges));
    const detention = roundMoney(parseMoney(consignment.retention_charges));
    const extraKm = roundMoney(parseMoney(consignment.extra_km_charges));
    const loading = roundMoney(parseMoney(consignment.mhc_charges));
    const doorCollection = roundMoney(parseMoney(consignment.door_coll_charges));
    const doorDelivery = roundMoney(parseMoney(consignment.door_del_charges));
    const trafficChallan = roundMoney(parseMoney(consignment.traffic_challan_charges));
    const other = roundMoney(parseMoney(consignment.other_charges));
    const total = roundMoney(parseMoney(consignment.total_freight) || (
        freight
        + unloading
        + detention
        + extraKm
        + loading
        + doorCollection
        + doorDelivery
        + trafficChallan
        + other
    ));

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

const normalizeCoveredCnNos = (coveredCnNos: unknown) => {
    if (!Array.isArray(coveredCnNos)) return [];

    const normalized = coveredCnNos
        .map((value) => String(value).trim())
        .filter((cnNo) => cnNo && !isPlaceholderCoveredCn(cnNo));

    const seenKeys = new Set<string>();
    return normalized.filter((cnNo) => {
        const key = normalizeCnKey(cnNo);
        if (!key || seenKeys.has(key)) return false;
        seenKeys.add(key);
        return true;
    });
};

const buildConsignmentSnapshot = (
    consignments: BillingSnapshotConsignment[],
    addedOtherChargesAmount: number
) => {
    const lastBillableIndex = consignments.reduce((lastIndex, consignment, index) => (
        consignment.freight_included && consignment.parent_cn_id ? lastIndex : index
    ), -1);

    const rows = consignments.map((consignment, index) => {
        const breakdown = getConsignmentChargeBreakdown(consignment);
        const isIncluded = Boolean(consignment.freight_included && consignment.parent_cn_id);
        const receivesAddedCharges = index === lastBillableIndex;
        // Child/included CNs: freight stays on parent; keep any extra charges entered on the child.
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
            invoice_no: consignment.invoice_no || consignment.cn_no,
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
            charged_weight: parseMoney(consignment.charged_weight),
            actual_weight: parseMoney(consignment.actual_weight),
            basic_freight: isIncluded ? 0 : roundMoney(parseMoney(consignment.basic_freight)),
            is_fixed_rate: isIncluded ? false : isFixedFreightRate(consignment.freight_rate, consignment.basic_freight),
            freight_rate: isIncluded ? 0 : roundMoney(parseMoney(consignment.freight_rate)),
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

    const cnTotalAmount = roundMoney(consignments.reduce((sum, consignment) => {
        const breakdown = getConsignmentChargeBreakdown(consignment);
        if (consignment.freight_included && consignment.parent_cn_id) {
            return sum + roundMoney(
                breakdown.unloading
                + breakdown.detention
                + breakdown.extraKm
                + breakdown.loading
                + breakdown.doorCollection
                + breakdown.doorDelivery
                + breakdown.trafficChallan
                + breakdown.other,
            );
        }
        return sum + breakdown.total;
    }, 0));

    return {
        rows,
        cnTotalAmount,
    };
};

type OverlappingBillRecord = {
    id: string;
    bill_ref_no?: string | null;
    party_id?: string;
    covered_cn_nos?: string[] | null;
};

const fetchOverlappingBills = async (
    supabase: SupabaseLike,
    _partyId: string,
    normalizedCoveredCnNos: string[],
    excludeBillingRecordId?: string
) => {
    // SECURITY DEFINER RPC — must see ACTIVE bills on every branch (RLS would hide them).
    const { data, error } = await supabase.rpc('find_active_bills_covering_cns', {
        p_cn_nos: normalizedCoveredCnNos,
        p_exclude_billing_record_id: excludeBillingRecordId || null,
    });

    if (error) return { data: null as OverlappingBillRecord[] | null, error: error.message };

    const overlapping = ((data || []) as OverlappingBillRecord[]).filter((record) => {
        const existingCoveredCnNos = Array.isArray(record.covered_cn_nos)
            ? record.covered_cn_nos.map((value) => String(value).trim()).filter(Boolean)
            : [];
        const requestedKeys = new Set(normalizedCoveredCnNos.map(normalizeCnKey));

        return existingCoveredCnNos.some((cnNo) => requestedKeys.has(normalizeCnKey(cnNo)));
    });

    return { data: overlapping, error: null };
};

// NOTE: findDuplicateBillRefNo (per-party check) has been removed.
// Use findDuplicateGlobalBillRefNo from lib/server/billRefDuplicates.ts
// which checks across ALL party_billing_records and broker_challan_billing_records.

export async function prepareBillingSnapshot(
    supabase: SupabaseLike,
    {
        partyId,
        coveredCnNos,
        addedOtherChargesAmount,
        vehicleCancelItems,
        excludeBillingRecordId,
        allowPartyOverride = false,
    }: {
        partyId: string;
        coveredCnNos: unknown;
        addedOtherChargesAmount: unknown;
        vehicleCancelItems?: unknown;
        excludeBillingRecordId?: string;
        allowPartyOverride?: boolean;
    }
): Promise<{ data: PreparedBillingSnapshot | null; error: string | null }> {
    const normalizedCoveredCnNos = normalizeCoveredCnNos(coveredCnNos);
    const normalizedAddedOtherChargesAmount = roundMoney(parseMoney(addedOtherChargesAmount));
    const normalizedVehicleCancelItems = normalizeVehicleCancelItems(vehicleCancelItems);
    const vehicleCancelChargesTotal = sumVehicleCancelCharges(normalizedVehicleCancelItems);

    if (normalizedCoveredCnNos.length === 0) {
        const finalBillAmount = roundMoney(normalizedAddedOtherChargesAmount + vehicleCancelChargesTotal);
        return {
            data: {
                consignmentVersions: {},
                normalizedCoveredCnNos: null,
                consignmentSnapshot: [],
                cnTotalAmount: 0,
                addedOtherChargesAmount: normalizedAddedOtherChargesAmount,
                vehicleCancelItems: normalizedVehicleCancelItems,
                vehicleCancelChargesTotal,
                finalBillAmount,
            },
            error: null,
        };
    }

    const { data: overlappingBills, error: overlappingBillsError } = await fetchOverlappingBills(
        supabase,
        partyId,
        normalizedCoveredCnNos,
        excludeBillingRecordId
    );

    if (overlappingBillsError) {
        return { data: null, error: overlappingBillsError };
    }

    if ((overlappingBills || []).length > 0) {
        const overlappingCnNos = Array.from(new Set(
            (overlappingBills || []).flatMap((record: OverlappingBillRecord) => {
                const existingCoveredCnNos = Array.isArray(record.covered_cn_nos)
                    ? record.covered_cn_nos.map((value) => String(value).trim()).filter(Boolean)
                    : [];
                const requestedByKey = new Map(
                    normalizedCoveredCnNos.map((cnNo) => [normalizeCnKey(cnNo), cnNo]),
                );

                return existingCoveredCnNos
                    .map((cnNo) => requestedByKey.get(normalizeCnKey(cnNo)))
                    .filter((cnNo): cnNo is string => Boolean(cnNo));
            })
        ));

        const sampleBillRef = overlappingBills?.[0]?.bill_ref_no || overlappingBills?.[0]?.id;
        return {
            data: null,
            error: `CN already billed in another active bill${sampleBillRef ? ` (${sampleBillRef})` : ''}: ${overlappingCnNos.join(', ')}`,
        };
    }

    let consignmentQuery = supabase
        .from('consignments')
        .select('id, updated_at, cn_no, invoice_no, bkg_date, booking_branch, loading_point, dest_branch, delivery_point, actual_weight, charged_weight, load_unit, total_freight, basic_freight, freight_rate, unload_charges, retention_charges, extra_km_charges, mhc_charges, door_coll_charges, door_del_charges, traffic_challan_charges, other_charges, vehicle_no, freight_included, parent_cn_id')
        .eq('cancel_cn', false).is('deleted_at', null)
        .in('cn_no', normalizedCoveredCnNos);
    if (!allowPartyOverride) consignmentQuery = consignmentQuery.eq('billing_party_id', partyId);
    const { data: consignments, error } = await consignmentQuery;

    if (error) {
        return { data: null, error: error.message };
    }

    const cnNoById = new Map<string, string>();
    (consignments || []).forEach((consignment) => {
        cnNoById.set(consignment.id, consignment.cn_no);
    });

    const missingParentIds = Array.from(new Set(
        (consignments || [])
            .map((consignment) => consignment.parent_cn_id)
            .filter((parentId): parentId is string => Boolean(parentId) && !cnNoById.has(parentId)),
    ));

    if (missingParentIds.length > 0) {
        const { data: parentRows } = await supabase
            .from('consignments')
            .select('id, cn_no')
            .in('id', missingParentIds);

        (parentRows || []).forEach((parentRow) => {
            cnNoById.set(parentRow.id, parentRow.cn_no);
        });
    }

    const consignmentMap = new Map<string, BillingSnapshotConsignment>();
    (consignments || []).forEach((consignment) => {
        const cnKey = normalizeCnKey(consignment.cn_no);
        const existing = consignmentMap.get(cnKey);
        if (existing) return;

        const parentCnId = consignment.parent_cn_id ? String(consignment.parent_cn_id) : null;
        consignmentMap.set(cnKey, {
            ...(consignment as BillingSnapshotConsignment),
            parent_cn_no: parentCnId ? cnNoById.get(parentCnId) ?? null : null,
        });
    });

    const missingCnNos = normalizedCoveredCnNos.filter((cnNo) => !consignmentMap.has(normalizeCnKey(cnNo)));
    if (missingCnNos.length > 0) {
        return {
            data: null,
            error: `Selected CNs are invalid, cancelled, or belong to another billing party: ${missingCnNos.join(', ')}`,
        };
    }

    const orderedConsignments = normalizedCoveredCnNos
        .map((cnNo) => consignmentMap.get(normalizeCnKey(cnNo)))
        .filter((consignment): consignment is BillingSnapshotConsignment => Boolean(consignment));

    const { rows, cnTotalAmount } = buildConsignmentSnapshot(
        orderedConsignments,
        normalizedAddedOtherChargesAmount
    );

    return {
        data: {
            consignmentVersions: Object.fromEntries((consignments || []).map(c => [c.cn_no, c.updated_at])),
            normalizedCoveredCnNos,
            consignmentSnapshot: rows,
            cnTotalAmount,
            addedOtherChargesAmount: normalizedAddedOtherChargesAmount,
            vehicleCancelItems: normalizedVehicleCancelItems,
            vehicleCancelChargesTotal,
            finalBillAmount: roundMoney(cnTotalAmount + normalizedAddedOtherChargesAmount + vehicleCancelChargesTotal),
        },
        error: null,
    };
}

export async function hasActiveLinkedPayments(
    supabase: SupabaseLike,
    {
        partyId,
        billingRecordId,
    }: {
        partyId: string;
        billingRecordId: string;
    }
) {
    const { data, error } = await supabase
        .from('party_payment_receipts')
        .select('id, related_billing_record_ids, bill_allocations')
        .eq('party_id', partyId)
        .eq('status', 'ACTIVE');

    if (error) {
        return { hasLinkedPayments: false, error: error.message };
    }

    const hasLinkedPayments = (data || []).some((receipt) => {
        const relatedBillIds = Array.isArray(receipt.related_billing_record_ids)
            ? receipt.related_billing_record_ids.map((value) => String(value).trim())
            : [];
        if (relatedBillIds.includes(billingRecordId)) return true;

        const billAllocations = Array.isArray(receipt.bill_allocations)
            ? receipt.bill_allocations
            : [];

        return billAllocations.some((allocation) => (
            String((allocation as { billing_record_id?: unknown })?.billing_record_id || '').trim() === billingRecordId
        ));
    });

    return {
        hasLinkedPayments,
        error: null,
    };
}
