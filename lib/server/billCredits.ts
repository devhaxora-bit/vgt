import type { createClient } from '@/utils/supabase/server';
import { fetchAllRows } from './fetchAllRows';

export async function withBillCredits<T extends { id: string }>(supabase: Awaited<ReturnType<typeof createClient>>, bills: T[]) {
    const credit = new Map<string, number>(); const used = new Map<string, number>();
    if (bills.length) {
        // Fetch by party RLS rather than a truncated result set; only attach
        // application totals to documents the caller has already authorized.
        const { data, error } = await fetchAllRows(() => supabase.from('bill_credit_applications')
            .select('id,billing_record_id,credit_bill_id,amount').eq('status', 'ACTIVE').order('id'));
        if (error) throw new Error(error);
        for (const a of data) {
            credit.set(a.billing_record_id, (credit.get(a.billing_record_id) || 0) + Number(a.amount));
            used.set(a.credit_bill_id, (used.get(a.credit_bill_id) || 0) + Number(a.amount));
        }
    }
    return bills.map(b => ({ ...b, credited_amount: credit.get(b.id) || 0, credit_used_amount: used.get(b.id) || 0 }));
}
