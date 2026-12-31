import { NextResponse } from 'next/server';
import { requireAuthz } from '@/lib/server/requireAuthz';

export async function GET(request: Request) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;
    const params = new URL(request.url).searchParams;
    const parentId = params.get('parent_id');
    if (parentId) {
        const { data, error } = await auth.supabase.rpc('supplementary_bill_context', { p_parent: parentId });
        if (error) return NextResponse.json({ error: error.message }, { status: error.code === '42501' ? 403 : 400 });
        const { data: party, error: partyError } = await auth.supabase.from('parties').select('*').eq('id', data.parent.party_id).single();
        if (partyError) return NextResponse.json({ error: 'Billing party unavailable' }, { status: 404 });
        return NextResponse.json({ ...data, party }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const search = (params.get('search') || '').trim();
    if (!search) return NextResponse.json([]);
    // Only reference text is searched; escape LIKE metacharacters and do not
    // interpolate input into PostgREST's OR expression syntax.
    const safe = search.replace(/[\\%_]/g, '\\$&');
    const query = auth.applyBranchFilter(auth.supabase.from('party_billing_records')
        .select('id,bill_ref_no,billing_date,amount,party_id,branch_code')
        .eq('status', 'ACTIVE').eq('bill_type', 'STANDARD').ilike('bill_ref_no', `%${safe}%`)
        .order('billing_date', { ascending: false }).limit(30), 'branch_code');
    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;
    const body = await request.json();
    if (Object.keys(body).some(k => !['parent_id', 'revision', 'charges', 'billing_date', 'request_id'].includes(k))) {
        return NextResponse.json({ error: 'Only supplementary charge fields may be submitted' }, { status: 400 });
    }
    const { data, error } = await auth.supabase.rpc('issue_supplementary_bill', {
        p_parent: body.parent_id, p_revision: body.revision, p_charges: body.charges,
        p_date: body.billing_date, p_request: body.request_id,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: error.code === '42501' ? 403 : error.code === 'P0409' ? 409 : 400 });
    return NextResponse.json(data, { status: 201 });
}
