import { NextResponse } from 'next/server';
import { requireAuthz } from '@/lib/server/requireAuthz';
import { fetchAllRows } from '@/lib/server/fetchAllRows';
import { normalizeCnKey } from '@/lib/utils/cnKey';

export async function GET() {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;
    const { data: cns, error } = await fetchAllRows(() => auth.applyBranchFilter(
        auth.supabase.from('consignments').select('*').eq('cancel_cn', false).is('deleted_at', null)
            .order('bkg_date', { ascending: false }).order('id'), 'booking_branch'));
    if (error) return NextResponse.json({ error }, { status: 500 });
    const covered = new Set<string>();
    for (let offset = 0; offset < cns.length; offset += 200) {
        const { data, error: coverageError } = await auth.supabase.rpc('find_active_bills_covering_cns', {
            p_cn_nos: cns.slice(offset, offset + 200).map(c => c.cn_no), p_exclude_billing_record_id: null,
        });
        if (coverageError) return NextResponse.json({ error: 'Unable to verify CN billing coverage' }, { status: 503 });
        for (const bill of data || []) for (const cn of bill.covered_cn_nos || []) covered.add(normalizeCnKey(cn));
    }
    const { data: parties, error: partyError } = await fetchAllRows(() => auth.applyBranchFilter(auth.supabase.from('parties').select('*').eq('is_active', true).order('id'), 'branch_code'));
    if (partyError) return NextResponse.json({ error: partyError }, { status: 500 });
    return NextResponse.json({ consignments: cns.filter(c => !covered.has(normalizeCnKey(c.cn_no))), parties },
        { headers: { 'Cache-Control': 'private, no-store' } });
}
