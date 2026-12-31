import { NextRequest, NextResponse } from 'next/server';
import { hasActiveLinkedPayments } from '@/lib/server/billingSnapshot';
import { requireAuthz, requirePartyBranchAccess } from '@/lib/server/requireAuthz';

// POST /api/ledger/[partyId]/billing/[recordId]/cancel
// Cancel a billing record (admin only)
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ partyId: string; recordId: string }> }
) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;

    const { partyId, recordId } = await params;
    const partyAccess = await requirePartyBranchAccess(auth, partyId);
    if (!partyAccess.ok) return partyAccess.response;

    const supabase = auth.supabase;
    const userId = auth.user.id;
    const body = await request.json();
    const { cancel_reason } = body;

    // Verify record belongs to correct party
    const { data: record } = await supabase
        .from('party_billing_records')
        .select('id, status, branch_code, bill_type')
        .eq('id', recordId)
        .eq('party_id', partyId)
        .single();

    if (!record) return NextResponse.json({ error: 'Billing record not found' }, { status: 404 });
    const reason = record.bill_type === 'SUPPLEMENTARY' ? 'Supplementary bill cancelled' : cancel_reason?.trim();
    if (!reason) return NextResponse.json({ error: 'cancel_reason is required' }, { status: 400 });
    const forbiddenRecord = auth.forbidIfForeignBranch(record.branch_code);
    if (forbiddenRecord) return forbiddenRecord;
    if (record.status === 'CANCELLED') return NextResponse.json({ error: 'Record is already cancelled' }, { status: 400 });

    const { hasLinkedPayments, error: linkedPaymentsError } = await hasActiveLinkedPayments(supabase, {
        partyId,
        billingRecordId: recordId,
    });

    if (linkedPaymentsError) {
        return NextResponse.json({ error: linkedPaymentsError }, { status: 500 });
    }

    if (hasLinkedPayments) {
        return NextResponse.json({ error: 'Bills with active linked payments cannot be cancelled. Reverse the linked payment first.' }, { status: 400 });
    }

    const { data, error } = await supabase
        .from('party_billing_records')
        .update({
            status: 'CANCELLED',
            cancel_reason: reason,
            cancelled_at: new Date().toISOString(),
            cancelled_by: userId,
        })
        .eq('id', recordId)
        .select()
        .single();

    if (error) {
        console.error('Failed to cancel billing record:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(data);
}
