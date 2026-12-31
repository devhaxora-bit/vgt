import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuthz } from '@/lib/server/requireAuthz';

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

const advancePayloadSchema = z.object({
    direction: z.literal('RECEIPT'),
    channel: z.enum(['CASH', 'BANK']),
    category: z.literal('OTHER'),
    particulars: z.string().trim().min(1).max(300),
    doc_ref: z.string().trim().min(1).max(100),
    account_code: z.string().trim().max(50).optional().default(''),
    cost_code: z.string().trim().max(50).optional().default(''),
    base_amount: z.number().finite().positive(),
    addition_items: z.array(z.object({ label: z.string(), amount: z.number().finite() })).optional().default([]),
    deduction_items: z.array(z.object({ label: z.string(), amount: z.number().finite() })).optional().default([]),
    amount: z.number().finite().positive(),
    bank_account_id: z.uuid().nullable().optional().default(null),
    bank_name: z.string().trim().max(120).optional().default(''),
    bank_reference: z.string().trim().max(120).optional().default(''),
});

const rupees = z.int().min(0).max(99999999);
const adjustmentPayloadSchema = z.object({
    id: z.uuid(),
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

const createSchema = z.discriminatedUnion('entry_kind', [
    z.object({
        entry_kind: z.literal('ADVANCE'),
        branch_code: z.string().trim().min(1).max(20),
        entry_date: z.iso.date(),
        payload: advancePayloadSchema,
        summary: z.record(z.string(), z.unknown()).optional().default({}),
    }),
    z.object({
        entry_kind: z.literal('ADJUSTMENT'),
        branch_code: z.string().trim().min(1).max(20),
        entry_date: z.iso.date(),
        payload: adjustmentPayloadSchema,
        summary: z.record(z.string(), z.unknown()).optional().default({}),
    }),
]);

const postSchema = z.object({
    id: z.uuid(),
    statement_id: z.uuid(),
});

export async function GET(request: Request) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const branch = new URL(request.url).searchParams.get('branch')?.trim();
    if (!branch) return fail('Choose a branch');
    const forbidden = auth.forbidIfForeignBranch(branch);
    if (forbidden) return forbidden;

    const { data, error } = await auth.supabase
        .from('cbs_pending_on_account')
        .select('*')
        .eq('branch_code', branch)
        .eq('status', 'PENDING')
        .order('created_at', { ascending: false });

    if (error) {
        return fail(
            error.code === 'PGRST205'
                ? 'Apply the pending On Account migration to stage entries without an open CBS.'
                : error.message,
        );
    }

    return NextResponse.json(data || []);
}

export async function POST(request: Request) {
    const auth = await requireAuthz({ roles: ['admin', 'employee'] });
    if (!auth.ok) return auth.response;
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
        return fail(parsed.error.issues[0]?.message || 'Check the On Account entry details.');
    }
    const forbidden = auth.forbidIfForeignBranch(parsed.data.branch_code);
    if (forbidden) return forbidden;

    const { data, error } = await auth.supabase
        .from('cbs_pending_on_account')
        .insert({
            branch_code: parsed.data.branch_code,
            entry_kind: parsed.data.entry_kind,
            entry_date: parsed.data.entry_date,
            payload: parsed.data.payload,
            summary: parsed.data.summary,
            status: 'PENDING',
            created_by: auth.user.id,
        })
        .select()
        .single();

    if (error) return fail(error.message);
    return NextResponse.json(data, { status: 201 });
}

export async function PATCH(request: Request) {
    const auth = await requireAuthz({ roles: ['admin', 'employee'] });
    if (!auth.ok) return auth.response;
    const parsed = postSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return fail('Invalid pending entry or CBS statement.');

    const { data: pending, error: pendingError } = await auth.supabase
        .from('cbs_pending_on_account')
        .select('*')
        .eq('id', parsed.data.id)
        .eq('status', 'PENDING')
        .single();

    if (pendingError || !pending) return fail('Pending On Account entry not found.', 404);
    const forbidden = auth.forbidIfForeignBranch(pending.branch_code);
    if (forbidden) return forbidden;

    const { data: statement, error: statementError } = await auth.supabase
        .from('cbs_statements')
        .select('id, branch_code, statement_date, status')
        .eq('id', parsed.data.statement_id)
        .single();

    if (statementError || !statement) return fail('CBS statement not found.', 404);
    if (statement.branch_code !== pending.branch_code) return fail('CBS statement belongs to a different branch.');
    if (statement.status !== 'OPEN') return fail('Choose an open CBS statement to post this entry.', 409);

    if (pending.entry_kind === 'ADVANCE') {
        const payload = advancePayloadSchema.safeParse(pending.payload);
        if (!payload.success) return fail('Stored advance payload is invalid.');
        const { error: insertError } = await auth.supabase.from('cbs_entries').insert({
            ...payload.data,
            statement_id: statement.id,
            entry_date: statement.statement_date,
            source_type: null,
            source_id: null,
            created_by: auth.user.id,
        });
        if (insertError) return fail(insertError.message);
    } else {
        const payload = adjustmentPayloadSchema.safeParse(pending.payload);
        if (!payload.success) return fail('Stored adjustment payload is invalid.');
        const { error: rpcError } = await auth.supabase.rpc('cbs_adjust', {
            p: { ...payload.data, statement: statement.id },
        });
        if (rpcError) {
            return fail(rpcError.code === '23505' ? 'Voucher already posted to CBS.' : rpcError.message);
        }
    }

    const { error: updateError } = await auth.supabase
        .from('cbs_pending_on_account')
        .update({
            status: 'POSTED',
            posted_statement_id: statement.id,
            posted_at: new Date().toISOString(),
        })
        .eq('id', pending.id);

    if (updateError) return fail(updateError.message);
    return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
    const auth = await requireAuthz({ roles: ['admin', 'employee'] });
    if (!auth.ok) return auth.response;
    const id = new URL(request.url).searchParams.get('id')?.trim();
    if (!id) return fail('Missing pending entry ID.');

    const { data: pending, error: fetchError } = await auth.supabase
        .from('cbs_pending_on_account')
        .select('id, branch_code, status')
        .eq('id', id)
        .single();

    if (fetchError || !pending) return fail('Pending entry not found.', 404);
    const forbidden = auth.forbidIfForeignBranch(pending.branch_code);
    if (forbidden) return forbidden;
    if (pending.status !== 'PENDING') return fail('Only pending entries can be deleted.');

    const { error } = await auth.supabase
        .from('cbs_pending_on_account')
        .delete()
        .eq('id', id);

    if (error) return fail(error.message);
    return NextResponse.json({ ok: true });
}
