import { NextResponse } from 'next/server';
import { getBillRefPrefix } from '@/lib/billRef';
import type { AuthzContext } from './requireAuthz';

export async function previewBillReference(supabase: AuthzContext['supabase'], params: URLSearchParams) {
    const prefix = params.get('prefix') ?? getBillRefPrefix(params.get('date'));
    if (!/^VZM\/\d{2}-\d{2}\/$/.test(prefix)) {
        return NextResponse.json({ error: 'Invalid bill prefix' }, { status: 400 });
    }
    const { data, error } = await supabase.rpc('preview_bill_suffix', { p_prefix: prefix });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ prefix, next_suffix: data, next_ref_no: prefix + data });
}
