'use client';
import { useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { LorryHirePaymentForm } from '@/components/features/lorry-hire/LorryHirePaymentForm';
import type { LorryHireData } from '@/lib/types/lorryHire.types';

export default function PaymentPage() {
    const { id } = useParams<{ id: string }>();
    const params = useSearchParams();
    const router = useRouter();
    const [data, setData] = useState<LorryHireData>();
    const [error, setError] = useState('');
    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            try {
                const res = await fetch('/api/lorry-hire', { cache: 'no-store', signal: controller.signal });
                const result = await res.json();
                if (!res.ok) throw Error(result.error);
                setData(result);
            } catch(e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load challan');
            }
        }
        void load();
        return () => controller.abort();
    }, []);
    const challan = data?.challans.find((c) => c.id === id);
    const type = params.get('type') === 'advance' ? 'ADVANCE' : 'BALANCE';
    return <main className="space-y-3 p-3">
        <div className="text-xs text-muted-foreground"><Link href="/dashboard/lorry-hire">Lorry hire payments</Link> / New payment</div>
        <h1 className="text-lg font-semibold">Debit voucher · {type === 'ADVANCE' ? 'Advance' : 'Balance'} lorry hire payment</h1>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!data && !error && <p>Loading challan…</p>}
        {data && !challan && <p role="alert">Challan unavailable for your branch.</p>}
        {challan && (data?.can_pay ? <LorryHirePaymentForm challan={challan} paymentType={type} onCancel={() => router.push('/dashboard/lorry-hire')}
            onSaved={async () => { toast.success('Lorry hire payment posted to CBS'); router.push('/dashboard/cbs?branch=' + encodeURIComponent(challan.origin_branch_code)); }} />
            : <p>An administrator can record hire payments.</p>)}
    </main>;
}
