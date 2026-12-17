import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuthz } from '@/lib/server/requireAuthz';

const fail = (error: string) => NextResponse.json({ error }, { status: 400 });

export async function GET(request: Request) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const branch = new URL(request.url).searchParams.get('branch');
    if (!branch?.trim()) return fail('Choose a branch');
    const forbidden = auth.forbidIfForeignBranch(branch);
    if (forbidden) return forbidden;
    const advances = [],
        history = [];
    for (let offset = 0; ; offset += 500) {
        const { data, error } = await auth.supabase
            .from('cbs_entries')
            .select('id,entry_date,amount,doc_ref,particulars,bank_reference,cbs_statements!inner(branch_code)')
            .eq('cbs_statements.branch_code', branch)
            .eq('direction', 'RECEIPT')
            .eq('category', 'OTHER')
            .in('channel', ['CASH', 'BANK'])
            .is('source_type', null)
            .like('particulars', 'On account · %')
            .order('entry_date', { ascending: false })
            .order('id')
            .range(offset, offset + 499);
        if (error) return fail(error.message);
        advances.push(...data);
        if (data.length < 500) break;
    }
    for (let offset = 0; ; offset += 500) {
        const { data, error } = await auth.supabase
            .from('cbs_adjustments')
            .select('*')
            .eq('branch_code', branch)
            .order('voucher_no', { ascending: false })
            .range(offset, offset + 499);
        if (error)
            return fail(
                error.code === 'PGRST205'
                    ? 'Apply the CBS adjustments migration to load advances and save vouchers.'
                    : error.message,
            );
        history.push(...data);
        if (data.length < 500) break;
    }
    return NextResponse.json({ advances, history, user: auth.user.full_name || auth.user.id });
}

const rupees = z.int().min(0).max(99999999);
const schema = z.object({
    id: z.uuid(),
    statement: z.uuid(),
    advance: z.uuid(),
    party: z.string().trim().min(1),
    through: z.enum(['MR', 'ADVICE']),
    kind: z.enum(['CN', 'BILL', 'MISC']),
    lines: z
        .array(z.object({ id: z.uuid(), ref: z.string().trim().max(100), amount: rupees.positive() }))
        .min(1)
        .max(50),
    deductions: z.record(z.enum(['Claim', 'NRC', 'RC', 'SD', 'EMD', 'TDS']), rupees),
    remarks: z.string().trim().max(500),
});
export async function POST(request: Request) {
    const auth = await requireAuthz({ roles: ['admin', 'employee'] });
    if (!auth.ok) return auth.response;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return fail('Check the voucher details and amounts.');
    const { data, error } = await auth.supabase.rpc('cbs_adjust', { p: parsed.data });
    if (error)
        return fail(error.code === '23505' ? 'Voucher already posted. Check the adjustment list.' : error.message);
    return NextResponse.json({ number: data }, { status: 201 });
}
