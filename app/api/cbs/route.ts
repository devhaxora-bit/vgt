import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requireAuthz } from '@/lib/server/requireAuthz';
import { cbsEntrySchema } from '@/lib/schemas/cbs.schema';

const openSchema = z.object({
    action: z.literal('open'), branch_code: z.string().trim().min(1).max(20),
    statement_date: z.iso.date(), opening_cash: z.number().finite().nonnegative().optional(),
    opening_bank: z.number().finite().optional(),
});
const closeSchema = z.object({ action: z.literal('close'), statement_id: z.uuid() });
const saveSchema = z.object({ action: z.enum(['save', 'save_voucher']), id: z.uuid().optional(), entry: cbsEntrySchema });
const removeSchema = z.object({ action: z.literal('remove'), id: z.uuid() });
const bankSchema = z.object({
    branch_code: z.string().min(1).max(20),
    bank_name: z.string().trim().min(1).max(80),
    bank_branch: z.string().trim().min(1).max(80),
    account_number: z.string().trim().regex(/^\d{6,24}$/, 'Enter 6 to 24 digits for the account number'),
    ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid 11-character IFSC'),
});
const bankFields = 'id,branch_code,bank_name,bank_branch,last_four,ifsc';

export async function GET(request: Request) {
    const auth = await requireAuthz();
    if (!auth.ok) return auth.response;
    const { searchParams } = new URL(request.url);
    const { data: branches, error: branchesError } = await auth.supabase.from('branches')
        .select('code,name').eq('is_active', true).order('name');
    if (branchesError) return NextResponse.json({ error: branchesError.message }, { status: 500 });
    const requested = searchParams.get('branch');
    const forbidden = requested && auth.forbidIfForeignBranch(requested);
    if (forbidden) return forbidden;
    const code = auth.resolveListBranch(requested);
    const branch = code ? branches?.find(b => b.code.trim().toUpperCase() === code)?.code : branches?.[0]?.code;
    if (!branch) return NextResponse.json({ statements: [], selected: null, entries: [], accounts: [], branches: [], can_post: false });
    const { data: accounts, error: bankError } = await auth.supabase.from('cbs_bank_accounts')
        .select(bankFields).eq('branch_code', branch).order('bank_name');
    if (bankError) return NextResponse.json({ error: bankError.message }, { status: 500 });
    const { data: statements, error: statementsError } = await auth.supabase.from('cbs_statements')
        .select('*').eq('branch_code', branch).order('statement_date', { ascending: false }).limit(60);
    if (statementsError) return NextResponse.json({ error: statementsError.message }, { status: 500 });
    const requestedId = searchParams.get('statement');
    const selected = (statements || []).find((s) => s.id === requestedId) || statements?.find((s) => s.status === 'OPEN') || statements?.[0] || null;
    const { data: entries, error: entriesError } = selected
        ? await auth.supabase.from('cbs_entries').select('*').eq('statement_id', selected.id).order('entry_date').order('created_at').order('id')
        : { data: [], error: null };
    if (entriesError) return NextResponse.json({ error: entriesError.message }, { status: 500 });
    return NextResponse.json({ statements: statements || [], selected, entries: entries || [], accounts: accounts || [],
        branches: auth.isBranchScoped ? (branches || []).filter((b) => b.code === branch) : branches || [],
        can_post: ['admin', 'employee'].includes(String(auth.user.role).toLowerCase()) });
}

export async function POST(request: Request) {
    const auth = await requireAuthz({ roles: ['admin', 'employee'] });
    if (!auth.ok) return auth.response;
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid CBS data' }, { status: 400 }); }
    const action = (body as { action?: unknown } | null)?.action;
    if (action === 'allocate_bank') {
        const parsed = z.object({
            statement_id: z.uuid(),
            amounts: z.record(z.uuid(), z.number().finite()),
        }).safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: 'Check the opening amounts' }, { status: 400 });
        const { error } = await auth.supabase.rpc('cbs_allocate_bank_opening', {
            p_id: parsed.data.statement_id, p_amounts: parsed.data.amounts,
        });
        return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json({ ok: true });
    }
    if (action === 'add_bank') {
        const parsed = bankSchema.safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
        const forbidden = auth.forbidIfForeignBranch(parsed.data.branch_code);
        if (forbidden) return forbidden;
        const { data, error } = await auth.supabase.from('cbs_bank_accounts')
            .insert(parsed.data).select(bankFields).single();
        if (error) return NextResponse.json({ error: error.code === '23505'
            ? 'This account is already saved for this branch' : 'Could not add this bank account' }, { status: 400 });
        return NextResponse.json(data, { status: 201 });
    }
    if (action === 'open') {
        const parsed = openSchema.safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
        const forbidden = auth.forbidIfForeignBranch(parsed.data.branch_code);
        if (forbidden) return forbidden;
        const { data, error } = await auth.supabase.rpc('cbs_open_statement', {
            p_branch: parsed.data.branch_code, p_date: parsed.data.statement_date,
            p_initial_cash: parsed.data.opening_cash ?? null, p_initial_bank: parsed.data.opening_bank ?? null,
        });
        return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data, { status: 201 });
    }
    if (action === 'close') {
        const parsed = closeSchema.safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: 'Invalid CBS statement' }, { status: 400 });
        const { data, error } = await auth.supabase.rpc('cbs_close_statement', { p_id: parsed.data.statement_id });
        return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data);
    }
    if (action === 'save' || action === 'save_voucher') {
        const parsed = saveSchema.safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
        if (action === 'save_voucher') {
            if (parsed.data.id) return NextResponse.json({ error: 'Use the CBS entry to edit an existing voucher' }, { status: 400 });
            parsed.data.entry.direction = 'PAYMENT';
            parsed.data.entry.source_type = null;
            parsed.data.entry.source_id = null;
            parsed.data.entry.doc_ref = `VCH-${randomUUID().toUpperCase()}`;
        }
        const { data: statement, error: statementError } = await auth.supabase.from('cbs_statements')
            .select('id,branch_code,statement_date,status').eq('id', parsed.data.entry.statement_id).single();
        if (statementError || !statement) return NextResponse.json({ error: 'CBS not found' }, { status: 404 });
        const forbidden = auth.forbidIfForeignBranch(statement.branch_code);
        if (forbidden) return forbidden;
        if (statement.status !== 'OPEN') return NextResponse.json({ error: 'Closed CBS cannot be edited' }, { status: 409 });
        if (parsed.data.entry.entry_date !== statement.statement_date) return NextResponse.json({ error: 'Entry date must match CBS date' }, { status: 400 });
        const sourceError = await validateSource(auth.supabase, statement.branch_code, parsed.data.entry);
        if (sourceError) return NextResponse.json({ error: sourceError }, { status: 400 });
        const payload = parsed.data.entry;
        if (parsed.data.id) {
            const { data, error } = await auth.supabase.from('cbs_entries').update(payload)
                .eq('id', parsed.data.id).eq('statement_id', statement.id).select().single();
            return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data);
        }
        const { data, error } = await auth.supabase.from('cbs_entries').insert({ ...payload, created_by: auth.user.id }).select().single();
        return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data, { status: 201 });
    }
    if (action === 'remove') {
        const parsed = removeSchema.safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: 'Invalid entry' }, { status: 400 });
        const { data: entry } = await auth.supabase.from('cbs_entries').select('id,statement_id').eq('id', parsed.data.id).single();
        if (!entry) return NextResponse.json({ error: 'Entry not found' }, { status: 404 });
        const { data: statement } = await auth.supabase.from('cbs_statements').select('branch_code,status').eq('id', entry.statement_id).single();
        if (!statement) return NextResponse.json({ error: 'CBS not found' }, { status: 404 });
        const forbidden = auth.forbidIfForeignBranch(statement.branch_code);
        if (forbidden) return forbidden;
        if (statement.status !== 'OPEN') return NextResponse.json({ error: 'Closed CBS cannot be edited' }, { status: 409 });
        const { error } = await auth.supabase.from('cbs_entries').delete().eq('id', entry.id);
        return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Unknown CBS action' }, { status: 400 });
}

async function validateSource(
    supabase: Awaited<ReturnType<typeof import('@/utils/supabase/server').createClient>>,
    branch: string,
    entry: z.infer<typeof cbsEntrySchema>,
): Promise<string | null> {
    if (!entry.source_type || !entry.source_id) return null;
    const map = {
        CN: ['consignments', 'booking_branch', 'CANCELLED'],
        BILL: ['party_billing_records', 'branch_code', 'CANCELLED'],
        BROKER_BILL: ['broker_challan_billing_records', 'branch_code', 'CANCELLED'],
        CHALLAN: ['challans', 'origin_branch_code', 'CANCELLED'],
        PARTY_RECEIPT: ['party_payment_receipts', 'branch_code', 'REVERSED'],
        LORRY_PAYMENT: ['lorry_hire_payments', 'branch_code', ''],
        BROKER_PAYMENT: ['broker_challan_payment_receipts', 'branch_code', 'REVERSED'],
    } as const;
    const [table, branchColumn, inactiveStatus] = map[entry.source_type];
    const { data, error } = await supabase.from(table).select(`id,${branchColumn}${inactiveStatus ? ',status' : ''}`)
        .eq('id', entry.source_id).single();
    if (error || !data) return 'Source document not found';
    const row = data as unknown as Record<string, unknown>;
    if (String(row[branchColumn] || '').toUpperCase() !== branch.toUpperCase()) return 'Source belongs to another branch';
    if (inactiveStatus && row.status === inactiveStatus) return 'Source document is inactive';
    return null;
}
