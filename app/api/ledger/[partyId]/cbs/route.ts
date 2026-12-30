import { NextResponse } from 'next/server';
import { requireAuthz } from '@/lib/server/requireAuthz';
import { fetchAllRows } from '@/lib/server/fetchAllRows';

export async function GET(_request: Request, { params }: { params: Promise<{ partyId: string }> }) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const { partyId } = await params;
    const { data: party } = await auth.supabase.from('parties').select('id,code,branch_code').eq('id', partyId).single();
    if (!party) return NextResponse.json({ error: 'Party not found' }, { status: 404 });
    const forbidden = auth.forbidIfForeignBranch(party.branch_code);
    if (forbidden) return forbidden;
    const results = await Promise.all([
        fetchAllRows(() => auth.supabase.from('cbs_party_advances')
            .select('entry_id,advance_no,branch_code,cbs_entries!inner(entry_date,amount,bank_reference,cbs_statements!inner(id,sequence_no,status,statement_date))')
            .eq('party_id', partyId).order('advance_no')),
        fetchAllRows(() => auth.supabase.from('cbs_adjustments').select('id,advance_id,net,mr_id,voucher_no')
            .eq('party_code', party.code).order('voucher_no')),
        fetchAllRows(() => auth.supabase.from('party_payment_receipts')
            .select('id,receipt_date,amount,actual_received_amount,cbs_voucher_no,cbs_documents,cbs_mr_id,cbs_adjustment_id,cbs_statements(id,branch_code,sequence_no,status,statement_date)')
            .eq('party_id', partyId).not('cbs_statement_id', 'is', null).order('receipt_date').order('id')),
    ]);
    const failed = results.find((r) => r.error);
    if (failed) return NextResponse.json({ error: failed.error }, { status: 500 });
    const [advances, adjustments, receipts] = results.map((r) => r.data || []);
    return NextResponse.json({ advances, adjustments, receipts });
}
