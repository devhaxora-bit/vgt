import { withBillCredits } from '@/lib/server/billCredits';
import { NextRequest, NextResponse } from 'next/server';
import { roundMoney } from '@/lib/money';
import { requireAuthz } from '@/lib/server/requireAuthz';
import { normalizeCnKey } from '@/lib/utils/cnKey';
import { makeInvalidCoveredCnStub } from '@/lib/utils/invalidCoveredCn';

type SummaryConsignment = {
    total_freight: number | string | null;
};

type SummaryBillingRecord = {
    amount: number | string | null;
    status: string;
    bill_type?: string;
    cn_total_amount?: number | string | null;
    added_other_charges_amount?: number | string | null;
    vehicle_cancel_charges_total?: number | string | null;
};

type SummaryPaymentReceipt = {
    amount: number | string | null;
    status: string;
};

// GET /api/ledger/[partyId]
// Returns full party ledger detail: party info, summary, CNS list, billing records, payment receipts
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ partyId: string }> }
) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;

    const supabase = auth.supabase;

    const { partyId } = await params;
    const { searchParams } = new URL(request.url);
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');
    const search = searchParams.get('search');

    // 1. Party details
    const { data: party, error: partyError } = await supabase
        .from('parties')
        .select('*')
        .eq('id', partyId)
        .single();

    if (partyError || !party) {
        return NextResponse.json({ error: 'Party not found' }, { status: 404 });
    }

    const forbidden = auth.forbidIfForeignBranch(party.branch_code);
    if (forbidden) return forbidden;

    let branch_name: string | null = null;
    if (party.branch_code) {
        const { data: branch } = await supabase
            .from('branches')
            .select('name')
            .eq('code', party.branch_code)
            .maybeSingle();
        branch_name = branch?.name ?? null;
    }

    const partyWithBranch = { ...party, branch_name };

    // 2. Ledger account
    const { data: account } = await supabase
        .from('party_ledger_accounts')
        .select('*')
        .eq('party_id', partyId)
        .single();

    // 3. Consignments (all rows kept for bill view/edit, filtered rows used for the main list)
    const allConsignmentsQuery = supabase
        .from('consignments')
        .select('id, cn_no, invoice_no, bkg_date, booking_branch, loading_point, dest_branch, delivery_point, no_of_pkg, total_qty, is_loose, actual_weight, charged_weight, load_unit, total_freight, basic_freight, freight_rate, unload_charges, retention_charges, extra_km_charges, mhc_charges, door_coll_charges, door_del_charges, traffic_challan_charges, other_charges, vehicle_no, bkg_basis, cancel_cn, goods_desc, delivery_type, freight_included, parent_cn_id')
        .eq('billing_party_id', partyId)
        .eq('cancel_cn', false).is('deleted_at', null)
        .order('bkg_date', { ascending: false })
        .order('cn_no', { ascending: false });

    const { data: allConsignmentsRaw } = await allConsignmentsQuery;

    const cnNoById = new Map(
        (allConsignmentsRaw || []).map((record) => [record.id, record.cn_no] as const),
    );
    const missingParentIds = Array.from(new Set(
        (allConsignmentsRaw || [])
            .map((record) => record.parent_cn_id)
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

    const allConsignments = (allConsignmentsRaw || []).map((record) => ({
        ...record,
        parent_cn_no: record.parent_cn_id ? cnNoById.get(record.parent_cn_id) ?? null : null,
    }));

    const partyCnNos = allConsignments.map((record) => String(record.cn_no || '').trim()).filter(Boolean);
    const partyCnKeys = new Set(partyCnNos.map(normalizeCnKey).filter(Boolean));
    const billedOnOtherParty = new Set<string>();
    const globallyBilledCnNos = new Set<string>();
    const globalCnCoverageCounts = new Map<string, number>();
    if (partyCnNos.length > 0) {
        // SECURITY DEFINER RPC — include ACTIVE bills from every branch/party.
        const { data: coveringBills, error: coveringBillsError } = await supabase.rpc('find_active_bills_covering_cns', {
            p_cn_nos: partyCnNos,
            p_exclude_billing_record_id: null,
        });

        if (coveringBillsError) {
            console.error('Failed to verify global bill coverage:', coveringBillsError);
            return NextResponse.json(
                { error: 'Failed to verify which CNs are already billed' },
                { status: 500 },
            );
        }

        (coveringBills || []).forEach((bill: { party_id?: string; covered_cn_nos?: string[] | null }) => {
            const covered = Array.isArray(bill.covered_cn_nos) ? bill.covered_cn_nos : [];
            const coveredByThisBill = new Set(covered.map(normalizeCnKey).filter(Boolean));
            coveredByThisBill.forEach((normalized) => {
                if (!partyCnKeys.has(normalized)) return;

                globallyBilledCnNos.add(normalized);
                globalCnCoverageCounts.set(
                    normalized,
                    (globalCnCoverageCounts.get(normalized) || 0) + 1,
                );
                if (bill.party_id !== partyId) {
                    billedOnOtherParty.add(normalized);
                }
            });
        });
    }

    const partyOwnedConsignments = allConsignments.filter(
        (record) => !billedOnOtherParty.has(normalizeCnKey(record.cn_no)),
    );
    const billableConsignments = partyOwnedConsignments.filter(
        (record) => !globallyBilledCnNos.has(normalizeCnKey(record.cn_no)),
    );

    const consignments = partyOwnedConsignments.filter((record) => {
        const bookingDate = record.bkg_date?.slice(0, 10) || '';
        if (dateFrom && bookingDate < dateFrom) return false;
        if (dateTo && bookingDate > dateTo) return false;
        if (search && !String(record.cn_no || '').toLowerCase().includes(search.toLowerCase())) return false;
        return true;
    });

    // 4. Billing records
    const { data: rawBillingRecords } = await supabase
        .from('party_billing_records')
        .select('*')
        .eq('party_id', partyId)
        .order('billing_date', { ascending: false })
        .order('created_at', { ascending: false });

    const allBillingRecords = await withBillCredits(supabase, rawBillingRecords || []);

    const billingRecords = (allBillingRecords || []).filter((record) => {
        if (record.status !== 'ACTIVE') return false;
        const billingDate = record.billing_date?.slice(0, 10) || '';
        if (dateFrom && billingDate < dateFrom) return false;
        if (dateTo && billingDate > dateTo) return false;
        return true;
    });

    // 5. Payment receipts
    const { data: allPaymentReceipts } = await supabase
        .from('party_payment_receipts')
        .select('*')
        .eq('party_id', partyId)
        .order('receipt_date', { ascending: false });

    const paymentReceipts = (allPaymentReceipts || []).filter((record) => {
        if (record.status !== 'ACTIVE') return false;
        const receiptDate = record.receipt_date?.slice(0, 10) || '';
        if (dateFrom && receiptDate < dateFrom) return false;
        if (dateTo && receiptDate > dateTo) return false;
        return true;
    });

    // 5b. Ghost CNs: CNs covered by this party's active bills that are no longer
    // in partyOwnedConsignments (because they were cancelled, soft-deleted, or
    // reassigned to a different billing party after the bill was created).
    // These must be surfaced on the edit-bill form so the user can deselect them.
    const allActiveBillCnNos = new Set<string>();
    (allBillingRecords || []).forEach((bill) => {
        if (bill.status !== 'ACTIVE') return;
        const rawCnNos = bill.covered_cn_nos;
        const cnNos: string[] = Array.isArray(rawCnNos)
            ? rawCnNos.map((cn: unknown) => String(cn).trim()).filter(Boolean)
            : [];
        cnNos.forEach((cn) => allActiveBillCnNos.add(cn));
    });

    const partyOwnedCnNoSet = new Set(partyOwnedConsignments.map((c) => String(c.cn_no || '').trim()));
    const ghostCnNos = Array.from(allActiveBillCnNos).filter((cnNo) => !partyOwnedCnNoSet.has(cnNo));

    let ghostConsignments: typeof partyOwnedConsignments = [];
    if (ghostCnNos.length > 0) {
        // Fetch without cancel_cn / deleted_at filters so we can find cancelled/deleted CNs
        const { data: ghostRaw } = await supabase
            .from('consignments')
            .select('id, cn_no, invoice_no, bkg_date, booking_branch, loading_point, dest_branch, delivery_point, no_of_pkg, total_qty, is_loose, actual_weight, charged_weight, load_unit, total_freight, basic_freight, freight_rate, unload_charges, retention_charges, extra_km_charges, mhc_charges, door_coll_charges, door_del_charges, traffic_challan_charges, other_charges, vehicle_no, bkg_basis, cancel_cn, goods_desc, delivery_type, freight_included, parent_cn_id')
            .in('cn_no', ghostCnNos);

        ghostConsignments = (ghostRaw || []).map((record) => ({
            ...record,
            parent_cn_no: null,
        }));

        const foundKeys = new Set(
            ghostConsignments.map((record) => normalizeCnKey(record.cn_no)).filter(Boolean),
        );
        ghostCnNos.forEach((cnNo) => {
            if (foundKeys.has(normalizeCnKey(cnNo))) return;
            ghostConsignments.push({
                ...makeInvalidCoveredCnStub(cnNo),
                total_qty: 0,
                is_loose: false,
                basic_freight: 0,
                freight_rate: 0,
                unload_charges: 0,
                retention_charges: 0,
                extra_km_charges: 0,
                mhc_charges: 0,
                door_coll_charges: 0,
                door_del_charges: 0,
                traffic_challan_charges: 0,
                other_charges: 0,
                vehicle_no: null,
                goods_desc: null,
                delivery_type: null,
                freight_included: false,
                parent_cn_id: null,
                parent_cn_no: null,
            } as (typeof ghostConsignments)[number]);
        });
    }

    // 6. When date filters are applied, expand the consignment set to include
    // CNs covered by active billing records in the date range.
    // This ensures Total CNS Amount − Total Billed = Unbilled Amount always holds.
    let summaryConsignments = consignments || [];
    if (dateFrom || dateTo) {
        const billedCnNos = new Set<string>();
        (billingRecords || []).forEach((b) => {
            if (b.status !== 'ACTIVE') return;
            const rawCnNos = b.covered_cn_nos;
            const cnNos: string[] = Array.isArray(rawCnNos)
                ? rawCnNos.map((cn: unknown) => String(cn).trim()).filter(Boolean)
                : [];
            cnNos.forEach((cn) => billedCnNos.add(cn));
        });

        if (billedCnNos.size > 0) {
            const existingCnNos = new Set(summaryConsignments.map((c) => c.cn_no));
            const additionalCns = (partyOwnedConsignments || []).filter((c) =>
                billedCnNos.has(c.cn_no) && !existingCnNos.has(c.cn_no)
            );
            if (additionalCns.length > 0) {
                summaryConsignments = [...summaryConsignments, ...additionalCns];
            }
        }
    }

    // 7. Compute summary from raw data
    const allCns = summaryConsignments as SummaryConsignment[];
    // Summary uses ACTIVE-only bill/payment arrays (cancelled/reversed excluded).
    const allBills = (billingRecords || []) as SummaryBillingRecord[];
    const allPayments = (paymentReceipts || []) as SummaryPaymentReceipt[];

    const totalCnsAmount = roundMoney(
        allCns.reduce((sum, c) => sum + (parseFloat(String(c.total_freight || 0)) || 0), 0),
    );
    const totalBilled = roundMoney(
        allBills.reduce((sum, b) => sum + (parseFloat(String(b.amount || 0)) || 0), 0),
    );
    const totalExtraAmount = roundMoney(allBills.reduce((sum, b) => {
        if (b.bill_type === 'SUPPLEMENTARY') return sum + Number(b.amount || 0);
        const explicit =
            (parseFloat(String(b.added_other_charges_amount || 0)) || 0)
            + (parseFloat(String(b.vehicle_cancel_charges_total || 0)) || 0);
        if (explicit > 0) return sum + explicit;
        const inferred =
            (parseFloat(String(b.amount || 0)) || 0)
            - (parseFloat(String(b.cn_total_amount || 0)) || 0);
        return sum + (inferred > 0 ? inferred : 0);
    }, 0));
    const totalPaid = roundMoney(
        allPayments.reduce((sum, p) => sum + (parseFloat(String(p.amount || 0)) || 0), 0),
    );
    const openingBalance = roundMoney(parseFloat(account?.opening_balance || '0') || 0);
    // CNS + Extra vs Billed — bill extras are expected, not overbilling
    const gap = roundMoney(totalCnsAmount + totalExtraAmount - totalBilled);
    const unbilledAmount = Math.max(gap, 0);
    const overbilledAmount = Math.max(-gap, 0);

    const summary = {
        total_cns_amount: totalCnsAmount,
        total_cns_count: allCns.length,
        total_extra_amount: totalExtraAmount,
        total_billed: totalBilled,
        total_paid: totalPaid,
        unbilled_amount: unbilledAmount,
        overbilled_amount: overbilledAmount,
        outstanding: roundMoney(openingBalance + totalBilled - totalPaid),
        opening_balance: openingBalance,
        total_bills_count: allBills.length,
    };

    return NextResponse.json({
        party: partyWithBranch,
        account: account || null,
        summary,
        consignments: summaryConsignments || [],
        all_consignments: partyOwnedConsignments || [],
        billable_consignments: billableConsignments,
        global_cn_coverage_counts: Object.fromEntries(globalCnCoverageCounts),
        ghost_consignments: ghostConsignments,
        // Ledger tabs + metrics: ACTIVE only. Cancelled/reversed stay out of lists and totals.
        billing_records: billingRecords || [],
        payment_receipts: paymentReceipts || [],
        // Full history kept for edit/reassign lookups; UI must not use these for ledger metrics.
        all_billing_records: allBillingRecords || [],
        all_payment_receipts: allPaymentReceipts || [],
    });
}
