import { NextResponse } from 'next/server';
import { requireAuthz } from '@/lib/server/requireAuthz';
import { getChallanNetPayable } from '@/lib/server/challanBillingSnapshot';

export async function GET(request: Request) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const params = new URL(request.url).searchParams;
    const branch = auth.resolveListBranch(params.get('branch'));
    if (!branch) return NextResponse.json({ error: 'Select a branch' }, { status: 400 });
    const forbidden = auth.forbidIfForeignBranch(branch);
    if (forbidden) return forbidden;
    const type = params.get('type');
    const search = (params.get('search') || '').trim();
    if (search.length < 2) return NextResponse.json([]);
    const term = `%${search.replace(/[%_,()]/g, '')}%`;

    if (type === 'CN') {
        const { data, error } = await auth.supabase.from('consignments')
            .select('id,cn_no,bkg_date,consignor_name,consignee_name,basic_freight,total_freight,advance_amount,balance_amount,status')
            .eq('booking_branch', branch).neq('status', 'CANCELLED').ilike('cn_no', term).limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json((data || []).map((row) => ({ id: row.id, type, ref: row.cn_no,
            label: `${row.cn_no} · ${row.consignor_name || row.consignee_name || 'CN'}`,
            amount: Number(row.total_freight || 0), details: `Basic freight ₹${row.basic_freight || 0}; total freight ₹${row.total_freight || 0}; advance ₹${row.advance_amount || 0}; balance ₹${row.balance_amount || 0}` })));
    }
    if (type === 'BILL') {
        const { data, error } = await auth.supabase.from('party_billing_records')
            .select('id,bill_ref_no,amount,narration,covered_cn_nos,billing_date,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').ilike('bill_ref_no', term).limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json((data || []).map((row) => ({ id: row.id, type, ref: row.bill_ref_no || '',
            label: `${row.bill_ref_no || 'Bill'} · ${(row.covered_cn_nos || []).slice(0, 3).join(', ') || row.narration || 'Party bill'}`,
            amount: Number(row.amount || 0), details: `Bill amount ₹${row.amount || 0}; CNs: ${(row.covered_cn_nos || []).join(', ') || '—'}` })));
    }
    if (type === 'BROKER_BILL') {
        const { data, error } = await auth.supabase.from('broker_challan_billing_records')
            .select('id,bill_ref_no,amount,narration,covered_challan_nos,billing_date,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').ilike('bill_ref_no', term).limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json((data || []).map((row) => ({ id: row.id, type, ref: row.bill_ref_no || '',
            label: `${row.bill_ref_no || 'Broker bill'} · ${(row.covered_challan_nos || []).slice(0, 3).join(', ') || row.narration || 'Challan hire'}`,
            amount: Number(row.amount || 0), details: `Bill amount ₹${row.amount || 0}; challans: ${(row.covered_challan_nos || []).join(', ') || '—'}` })));
    }
    if (type === 'CHALLAN') {
        const { data, error } = await auth.supabase.from('challans')
            .select('id,challan_no,vehicle_no,total_hire_amount,extra_hire_amount,advance_amount,less_tds,status')
            .eq('origin_branch_code', branch).eq('status', 'ACTIVE').ilike('challan_no', term).limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json((data || []).map((row) => ({ id: row.id, type, ref: row.challan_no,
            label: `${row.challan_no} · ${row.vehicle_no}`,
            amount: getChallanNetPayable(row), details: `Hire ₹${row.total_hire_amount || 0}; extra ₹${row.extra_hire_amount || 0}; advance ₹${row.advance_amount || 0}; TDS ₹${row.less_tds || 0}` })));
    }
    if (type === 'PARTY_RECEIPT') {
        const { data, error } = await auth.supabase.from('party_payment_receipts')
            .select('id,receipt_date,amount,actual_received_amount,payment_mode,reference_no,bank_name,narration,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE').or(`reference_no.ilike.${term},narration.ilike.${term}`)
            .limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json((data || []).map((row) => ({ id: row.id, type,
            ref: row.reference_no || row.id.slice(0, 8), label: `${row.reference_no || 'Receipt'} · ${row.receipt_date} · ${row.narration || ''}`,
            amount: Number(row.actual_received_amount ?? row.amount ?? 0),
            details: `Actual received ₹${row.actual_received_amount ?? row.amount}; settled ₹${row.amount}; ${row.payment_mode}`,
            payment_mode: row.payment_mode, bank_name: row.bank_name || '', bank_reference: row.reference_no || '' })));
    }
    if (type === 'LORRY_PAYMENT') {
        const { data, error } = await auth.supabase.from('lorry_hire_payments')
            .select('id,payment_date,paid_to,amount,net_paid_amount,payment_mode,reference_no,bank_name,narration')
            .eq('branch_code', branch).or(`paid_to.ilike.${term},reference_no.ilike.${term},narration.ilike.${term}`)
            .limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json((data || []).map((row) => ({ id: row.id, type,
            ref: row.reference_no || row.id.slice(0, 8), label: `${row.paid_to} · ${row.payment_date} · ${row.narration}`,
            amount: Number(row.net_paid_amount || 0), details: `Final paid ₹${row.net_paid_amount}; hire allocation ₹${row.amount}; ${row.payment_mode}`,
            payment_mode: row.payment_mode, bank_name: row.bank_name || '', bank_reference: row.reference_no || '' })));
    }
    if (type === 'BROKER_PAYMENT') {
        const { data, error } = await auth.supabase.from('broker_challan_payment_receipts')
            .select('id,receipt_date,amount,actual_received_amount,payment_mode,reference_no,bank_name,narration,status')
            .eq('branch_code', branch).eq('status', 'ACTIVE')
            .or(`reference_no.ilike.${term},narration.ilike.${term}`).limit(15);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        const ids = (data || []).map((row) => row.id);
        const { data: linked, error: linkedError } = ids.length
            ? await auth.supabase.from('lorry_hire_payments').select('broker_receipt_id').in('broker_receipt_id', ids)
            : { data: [], error: null };
        if (linkedError) return NextResponse.json({ error: linkedError.message }, { status: 500 });
        const linkedIds = new Set((linked || []).map((row) => row.broker_receipt_id));
        return NextResponse.json((data || []).filter((row) => !linkedIds.has(row.id)).map((row) => ({ id: row.id, type,
            ref: row.reference_no || row.id.slice(0, 8), label: `${row.reference_no || 'Broker payment'} · ${row.receipt_date} · ${row.narration || ''}`,
            amount: Number(row.actual_received_amount ?? row.amount ?? 0),
            details: `Actual paid ₹${row.actual_received_amount ?? row.amount}; hire settled ₹${row.amount}; ${row.payment_mode}`,
            payment_mode: row.payment_mode, bank_name: row.bank_name || '', bank_reference: row.reference_no || '' })));
    }
    return NextResponse.json({ error: 'Unknown source type' }, { status: 400 });
}
