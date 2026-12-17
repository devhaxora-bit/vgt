import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuthz } from '@/lib/server/requireAuthz';

const kind = z.enum(['CN', 'BILL']);
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(request: Request) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const params = new URL(request.url).searchParams;
    const branch = params.get('branch');
    if (!branch?.trim()) return fail('Choose a branch');
    const forbidden = auth.forbidIfForeignBranch(branch);
    if (forbidden) return forbidden;
    if (params.has('party')) {
        const query = z.object({ party: z.string().min(1), statement: z.uuid() }).safeParse(Object.fromEntries(params));
        if (!query.success) return fail('Choose a party and an open CBS');
        const { data, error } = await auth.supabase.rpc('cbs_advance_balance', {
            p_statement: query.data.statement,
            p_party: query.data.party,
        });
        return error ? fail(error.message) : NextResponse.json({ balance: data });
    }
    if (params.has('id')) {
        const source = z.object({ id: z.uuid(), kind }).safeParse(Object.fromEntries(params));
        if (!source.success) return fail('Invalid document');
        const { data, error } = await auth.supabase.rpc('cbs_mr_document', {
            p_branch: branch,
            p_kind: source.data.kind,
            p_id: source.data.id,
        });
        return error ? fail(error.message) : NextResponse.json(data);
    }
    const rows = [];
    for (let offset = 0; ; offset += 500) {
        const { data, error } = await auth.supabase
            .from('cbs_money_receipts')
            .select('*,cbs_statements(sequence_no,status)')
            .eq('branch_code', branch)
            .order('mr_no', { ascending: false })
            .range(offset, offset + 499);
        if (error) return fail(error.message);
        rows.push(...data);
        if (data.length < 500) break;
    }
    return NextResponse.json(rows);
}

const receipt = z.object({
    id: z.uuid(),
    statement: z.uuid(),
    kind: z.enum(['CN', 'BILL', 'MIXED']),
    lines: z
        .array(z.object({
            id: z.uuid(),
            kind,
            amounts: z.object(Object.fromEntries(
                ['basic', 'loading', 'unloading', 'retention', 'extraKm', 'collection', 'delivery', 'traffic', 'other']
                    .map((key) => [key, z.int().nonnegative().max(99999999)]),
            )) as z.ZodType<Record<string, number>>,
            received: z.int().positive().max(99999999),
            due: z.int().nonnegative(),
        }))
        .min(1)
        .max(50),
    onAccount: z.boolean().default(false),
    bank: z.uuid().nullable(),
    reference: z.string().trim().max(100),
});

export async function POST(request: Request) {
    const auth = await requireAuthz({ roles: ['admin', 'employee'] });
    if (!auth.ok) return auth.response;
    const parsed = receipt.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return fail('Check the receipt details and enter whole rupees');
    const { id, statement, kind, lines, bank, reference, onAccount } = parsed.data;
    if (new Set(lines.map((line) => line.id)).size !== lines.length) return fail('Remove duplicate documents');
    const { data, error } = await auth.supabase.rpc('cbs_receive', {
        p_id: id,
        p_statement: statement,
        p_kind: kind,
        p_lines: lines,
        p_bank: bank,
        p_reference: reference,
        ...(onAccount ? { p_on_account: true } : {}),
    });
    if (error)
        return fail(
            error.code === '23505'
                ? 'Receipt or bank reference already used. Check the receipt list.'
                : error.message,
            409,
        );
    return NextResponse.json({ number: data }, { status: 201 });
}
