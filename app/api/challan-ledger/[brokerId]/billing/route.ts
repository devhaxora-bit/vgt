import { NextRequest, NextResponse } from 'next/server';
import { getBillRefPrefix } from '@/lib/billRef';
import { prepareChallanBillingSnapshot } from '@/lib/server/challanBillingSnapshot';
import { findDuplicateGlobalBillRefNo } from '@/lib/server/billRefDuplicates';
import { requireAuthz, requireBrokerBranchAccess } from '@/lib/server/requireAuthz';

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ brokerId: string }> }
) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;

    const { brokerId } = await params;
    const brokerAccess = await requireBrokerBranchAccess(auth, brokerId);
    if (!brokerAccess.ok) return brokerAccess.response;

    const supabase = auth.supabase;
    const userId = auth.user.id;

    const { data: account, error: accountError } = await supabase
        .from('broker_ledger_accounts')
        .select('id')
        .eq('broker_id', brokerId)
        .single();

    if (accountError || !account) {
        return NextResponse.json({ error: 'Ledger account not found for this broker' }, { status: 404 });
    }

    const body = await request.json();
    const {
        billing_date,
        billing_period_from,
        billing_period_to,
        bill_ref_no,
        narration,
        covered_challan_nos,
        added_other_charges_amount,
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

    const { data: snapshotData, error: snapshotError } = await prepareChallanBillingSnapshot(supabase, {
        brokerId,
        coveredChallanNos: covered_challan_nos,
        addedOtherChargesAmount: added_other_charges_amount,
    });

    if (snapshotError || !snapshotData) {
        return NextResponse.json({ error: snapshotError || 'Failed to prepare bill snapshot' }, { status: 400 });
    }

    if (snapshotData.finalBillAmount <= 0) {
        return NextResponse.json({ error: 'Bill amount must be greater than zero' }, { status: 400 });
    }

    const normalizedNarration = narration?.trim() || (automatic ? null : `Challan bill ${normalizedBillRefNo}`);

    const { data, error } = await supabase
        .from('broker_challan_billing_records')
        .insert({
            broker_ledger_account_id: account.id,
            broker_id: brokerId,
            billing_date,
            billing_period_from: billing_period_from || null,
            billing_period_to: billing_period_to || null,
            amount: snapshotData.finalBillAmount,
            bill_ref_no: automatic ? getBillRefPrefix(billing_date) : normalizedBillRefNo,
            assign_bill_number: automatic,
            narration: normalizedNarration,
            covered_challan_nos: snapshotData.normalizedCoveredChallanNos,
            challan_total_amount: snapshotData.challanTotalAmount,
            added_other_charges_amount: snapshotData.addedOtherChargesAmount,
            challan_snapshot: snapshotData.challanSnapshot,
            extra_charge_items: [],
            branch_code: brokerAccess.entity.branch_code,
            created_by: userId,
        })
        .select()
        .single();

    if (error) {
        if (error.code === '23505' && /bill_ref_no|bill reference number/i.test(error.message)) {
            return NextResponse.json({ error: 'Bill reference number already exists' }, { status: 409 });
        }
        console.error('Failed to create broker challan billing record:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(data, { status: 201 });
}
