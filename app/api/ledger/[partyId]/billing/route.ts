import { NextRequest, NextResponse } from 'next/server';
import { getBillRefPrefix } from '@/lib/billRef';
import { prepareBillingSnapshot } from '@/lib/server/billingSnapshot';
import { findDuplicateGlobalBillRefNo } from '@/lib/server/billRefDuplicates';
import { requireAuthz, requirePartyBranchAccess } from '@/lib/server/requireAuthz';

// POST /api/ledger/[partyId]/billing
// Create a billing record for a party (admin only)
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ partyId: string }> }
) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;

    const { partyId } = await params;
    const partyAccess = await requirePartyBranchAccess(auth, partyId);
    if (!partyAccess.ok) return partyAccess.response;

    const supabase = auth.supabase;
    const userId = auth.user.id;

    // Get ledger account
    const { data: account, error: accountError } = await supabase
        .from('party_ledger_accounts')
        .select('id')
        .eq('party_id', partyId)
        .single();

    if (accountError || !account) {
        return NextResponse.json({ error: 'Ledger account not found for this party' }, { status: 404 });
    }

    const body = await request.json();
    const {
        billing_date,
        billing_period_from,
        billing_period_to,
        bill_ref_no,
        narration,
        covered_cn_nos,
        added_other_charges_amount,
        vehicle_cancel_items,
    } = body;
    const normalizedBillRefNo = String(bill_ref_no || '').trim();

    const automatic = body.auto_number === true;
    if (!billing_date || (!automatic && !normalizedBillRefNo)) {
        return NextResponse.json({ error: 'billing_date and bill_ref_no are required' }, { status: 400 });
    }

    if (!automatic) {
        const { duplicateRecordId, error: duplicateBillRefError } = await findDuplicateGlobalBillRefNo(supabase, {
            billRefNo: normalizedBillRefNo,
        });

        if (duplicateBillRefError) {
            return NextResponse.json({ error: duplicateBillRefError }, { status: 500 });
        }

        if (duplicateRecordId) {
            return NextResponse.json({ error: 'Bill reference number already exists' }, { status: 400 });
        }
    }

    const { data: snapshotData, error: snapshotError } = await prepareBillingSnapshot(supabase, {
        partyId,
        coveredCnNos: covered_cn_nos,
        addedOtherChargesAmount: added_other_charges_amount,
        vehicleCancelItems: vehicle_cancel_items,
        allowPartyOverride: body.cn_first === true,
    });

    if (snapshotError || !snapshotData) {
        return NextResponse.json({ error: snapshotError || 'Failed to prepare bill snapshot' }, { status: 400 });
    }

    if (snapshotData.finalBillAmount <= 0) {
        return NextResponse.json({ error: 'Bill amount must be greater than zero' }, { status: 400 });
    }

    const normalizedNarration = narration?.trim() || (automatic ? null : `Freight bill ${normalizedBillRefNo}`);

    const record = {
            party_ledger_account_id: account.id,
            party_id: partyId,
            billing_date,
            billing_period_from: billing_period_from || null,
            billing_period_to: billing_period_to || null,
            amount: snapshotData.finalBillAmount,
            bill_ref_no: automatic ? getBillRefPrefix(billing_date) : normalizedBillRefNo,
            assign_bill_number: automatic,
            narration: normalizedNarration,
            covered_cn_nos: snapshotData.normalizedCoveredCnNos,
            cn_total_amount: snapshotData.cnTotalAmount,
            added_other_charges_amount: snapshotData.addedOtherChargesAmount,
            vehicle_cancel_items: snapshotData.vehicleCancelItems,
            vehicle_cancel_charges_total: snapshotData.vehicleCancelChargesTotal,
            consignment_snapshot: snapshotData.consignmentSnapshot,
            extra_charge_items: [],
            branch_code: partyAccess.entity.branch_code,
            created_by: userId,
        };
    const { data, error } = body.cn_first === true
        ? await supabase.rpc('create_cn_first_bill', { p_record: record, p_cn_versions: snapshotData.consignmentVersions })
        : await supabase.from('party_billing_records').insert(record).select().single();

    if (error) {
        if (error.code === 'P0409') return NextResponse.json({ error: error.message }, { status: 409 });
        if (error.code === '42501') return NextResponse.json({ error: error.message }, { status: 403 });
        if (error.code === '23505' && /bill_ref_no|bill reference number/i.test(error.message)) {
            return NextResponse.json({ error: 'Bill reference number already exists' }, { status: 409 });
        }
        console.error('Failed to create billing record:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(data, { status: 201 });
}
