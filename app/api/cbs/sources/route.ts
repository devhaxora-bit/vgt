import { NextResponse } from 'next/server';
import { requireAuthz } from '@/lib/server/requireAuthz';
import { formatMoney } from '@/lib/money';
import { getChallanNetPayable } from '@/lib/server/challanBillingSnapshot';

export async function GET(request: Request) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const params = new URL(request.url).searchParams;
    const requested = params.get('branch');
    if (!requested?.trim()) return NextResponse.json({ error: 'Select a branch' }, { status: 400 });
    const forbidden = auth.forbidIfForeignBranch(requested);
    if (forbidden) return forbidden;
    const type = params.get('type');
    const search = (params.get('search') || '').trim().slice(0, 200);
    const offset = Number(params.get('offset') || 0);
    if (!Number.isInteger(offset) || offset < 0 || offset > 2147483647)
        return NextResponse.json({ error: 'Invalid page' }, { status: 400 });
    // Use the exact stored code, including spaces on older branches.
    const branch = requested;
    const { data: matches, error: searchError } = await auth.supabase.rpc('cbs_source_search', {
        p_branch: branch, p_type: type, p_search: search, p_offset: offset,
    });
    if (searchError) return NextResponse.json({ error: searchError.message }, { status: 500 });
    const page: { id: string; display_name: string | null }[] = matches.slice(0, 20);
    const ids = page.map(match => match.id);
    const respond = (rows: { id: string }[]) => {
        const byId = new Map(rows.map(row => [row.id, row]));
        return NextResponse.json({
            items: page.flatMap(match => {
                const row = byId.get(match.id);
                return row ? [{ ...row, displayName: match.display_name }] : [];
            }),
            more: matches.length > page.length,
        });
    };
    if (!ids.length) return respond([]);

    if (type === 'CN') {
        const { data, error } = await auth.supabase.from('consignments')
            .select('id,cn_no,bkg_date,consignor_name,consignee_name,basic_freight,total_freight,advance_amount,balance_amount,status')
            .eq('booking_branch', branch).neq('status', 'CANCELLED').is('deleted_at', null).in('id', ids);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type, ref: row.cn_no,
            label: `${row.cn_no} · ${row.consignor_name || row.consignee_name || 'CN'}`,
            amount: Number(row.total_freight || 0), details: `Basic freight ₹${formatMoney(row.basic_freight || 0)}; total freight ₹${formatMoney(row.total_freight || 0)}; advance ₹${formatMoney(row.advance_amount || 0)}; original CN balance before receipts ₹${formatMoney(row.balance_amount || 0)}` })));
    }
    if (type === 'BILL') {
        const { data, error } = await auth.supabase.from('party_billing_records')
            .select('id,bill_ref_no,amount,narration,covered_cn_nos,billing_date,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').in('id', ids);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type, ref: row.bill_ref_no || '',
            label: `${row.bill_ref_no || 'Bill'} · ${(row.covered_cn_nos || []).slice(0, 3).join(', ') || row.narration || 'Party bill'}`,
            amount: Number(row.amount || 0), details: `Bill amount ₹${formatMoney(row.amount || 0)}; CNs: ${(row.covered_cn_nos || []).join(', ') || '—'}` })));
    }
    if (type === 'BROKER_BILL') {
        const { data, error } = await auth.supabase.from('broker_challan_billing_records')
            .select('id,bill_ref_no,amount,narration,covered_challan_nos,billing_date,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').in('id', ids);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type, ref: row.bill_ref_no || '',
            label: `${row.bill_ref_no || 'Broker bill'} · ${(row.covered_challan_nos || []).slice(0, 3).join(', ') || row.narration || 'Challan hire'}`,
            amount: Number(row.amount || 0), details: `Bill amount ₹${formatMoney(row.amount || 0)}; challans: ${(row.covered_challan_nos || []).join(', ') || '—'}` })));
    }
    if (type === 'CHALLAN') {
        const { data, error } = await auth.supabase.from('challans')
            .select('id,challan_no,vehicle_no,total_hire_amount,extra_hire_amount,advance_amount,less_tds,status')
            .eq('origin_branch_code', branch).eq('status', 'ACTIVE').in('id', ids);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type, ref: row.challan_no,
            label: `${row.challan_no} · ${row.vehicle_no}`,
            amount: getChallanNetPayable(row), details: `Hire ₹${formatMoney(row.total_hire_amount || 0)}; extra ₹${formatMoney(row.extra_hire_amount || 0)}; advance ₹${formatMoney(row.advance_amount || 0)}; TDS ₹${formatMoney(row.less_tds || 0)}` })));
    }
    if (type === 'PARTY_RECEIPT') {
        const { data, error } = await auth.supabase.from('party_payment_receipts')
            .select('id,receipt_date,amount,actual_received_amount,payment_mode,reference_no,bank_name,narration,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').in('id', ids).is('cbs_statement_id', null);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type,
            ref: row.reference_no || row.id.slice(0, 8), label: `${row.reference_no || 'Receipt'} · ${row.receipt_date} · ${row.narration || ''}`,
            amount: Number(row.actual_received_amount ?? row.amount ?? 0),
            details: `Actual received ₹${formatMoney(row.actual_received_amount ?? row.amount)}; settled ₹${formatMoney(row.amount)}; ${row.payment_mode}`,
            payment_mode: row.payment_mode, bank_name: row.bank_name || '', bank_reference: row.reference_no || '' })));
    }
    if (type === 'LORRY_PAYMENT') {
        const { data, error } = await auth.supabase.from('lorry_hire_payments')
            .select('id,payment_date,paid_to,amount,net_paid_amount,payment_mode,reference_no,bank_name,narration')
            .eq('branch_code', branch).in('id', ids);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type,
            ref: row.reference_no || row.id.slice(0, 8), label: `${row.reference_no || row.id.slice(0, 8)} · ${row.paid_to} · ${row.payment_date} · ${row.narration}`,
            amount: Number(row.net_paid_amount || 0), details: `Final paid ₹${formatMoney(row.net_paid_amount)}; hire allocation ₹${formatMoney(row.amount)}; ${row.payment_mode}`,
            payment_mode: row.payment_mode, bank_name: row.bank_name || '', bank_reference: row.reference_no || '' })));
    }
    if (type === 'BROKER_PAYMENT') {
        const { data, error } = await auth.supabase.from('broker_challan_payment_receipts')
            .select('id,receipt_date,amount,actual_received_amount,payment_mode,reference_no,bank_name,narration,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').in('id', ids);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return respond((data || []).map((row) => ({ id: row.id, type,
            ref: row.reference_no || row.id.slice(0, 8), label: `${row.reference_no || 'Broker payment'} · ${row.receipt_date} · ${row.narration || ''}`,
            amount: Number(row.actual_received_amount ?? row.amount ?? 0),
            details: `Actual paid ₹${formatMoney(row.actual_received_amount ?? row.amount)}; hire settled ₹${formatMoney(row.amount)}; ${row.payment_mode}`,
            payment_mode: row.payment_mode, bank_name: row.bank_name || '', bank_reference: row.reference_no || '' })));
    }
    return NextResponse.json({ error: 'Unknown source type' }, { status: 400 });
}
