'use client';

import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import { PartyAutocomplete } from '@/components/PartyAutocomplete';
import { AddBillingDialog } from '@/components/features/ledger/AddBillingDialog';
import { Button } from '@/components/ui/button';
import { PageLoader } from '@/components/ui/loader';
import type { Party } from '@/lib/types/party.types';
import type { LedgerConsignment } from '@/lib/ledgerUi';
import { normalizeCnKey } from '@/lib/utils/cnKey';

type BillableCn = LedgerConsignment & { billing_party_id: string | null; billing_party?: string };

export default function CreateBillPage() {
    const router = useRouter();
    const [selectedParty, setSelectedParty] = useState<Party | null>(null);
    const [partyInput, setPartyInput] = useState('');
    const [consignments, setConsignments] = useState<BillableCn[]>([]);
    const [parties, setParties] = useState<Party[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [covered, setCovered] = useState<string[]>([]);
    const [relatedChallanNos, setRelatedChallanNos] = useState<string[]>([]);
    const manualParty = useRef(false);
    const partyName = useRef('');

    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            try {
                const res = await fetch('/api/ledger/billable-cns', { cache: 'no-store', signal: controller.signal });
                const json = await res.json();
                if (!res.ok) throw new Error(json.error || 'Failed to load unbilled CNs');
                if (controller.signal.aborted) return;
                setConsignments(json.consignments);
                setParties(json.parties);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Failed to load CNs');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        })();
        return () => controller.abort();
    }, []);

    const selectedCns = consignments.filter(c => covered.some(n => normalizeCnKey(n) === normalizeCnKey(c.cn_no)));
    const sourcePartyIds = new Set(selectedCns.map(c => c.billing_party_id));
    const mixedParties = sourcePartyIds.size > 1;
    const overriding = selectedCns.some(c => c.billing_party_id !== selectedParty?.id);

    const selectCns = (numbers: string[]) => {
        setCovered(numbers);
        if (manualParty.current) return;
        const rows = consignments.filter(c => numbers.some(n => normalizeCnKey(n) === normalizeCnKey(c.cn_no)));
        const ids = new Set(rows.map(c => c.billing_party_id));
        const party = ids.size === 1 ? parties.find(p => p.id === rows[0]?.billing_party_id) || null : null;
        partyName.current = party?.name || '';
        setSelectedParty(party);
        setPartyInput(party?.name || '');
    };

    useEffect(() => {
        setRelatedChallanNos([]);
        if (!covered.length) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const res = await fetch(`/api/challans/by-cns?cns=${encodeURIComponent(covered.join(','))}`, { signal: controller.signal });
                if (!res.ok) return;
                const json = await res.json();
                if (!controller.signal.aborted) setRelatedChallanNos(Array.from(new Set<string>(
                    (json.data || []).map((row: { challan_no: string }) => row.challan_no).filter(Boolean))));
            } catch { /* Informational links only. */ }
        })();
        return () => controller.abort();
    }, [covered]);

    const details = selectedParty ? [
        ['Party code', selectedParty.code],
        ['Address', [selectedParty.address, selectedParty.city, selectedParty.state, selectedParty.pincode].filter(Boolean).join(', ')],
        ['GST number', selectedParty.gstin], ['Phone', selectedParty.phone],
        ['Email', selectedParty.email], ['Branch', selectedParty.branch_code],
    ] : [];
    const partyField = (
        <div className="space-y-3">
            <PartyAutocomplete value={partyInput} allowCreate={false} placeholder="Billing party — filled from selected CNs"
                onValueChange={(value) => {
                    setPartyInput(value);
                    if (value !== partyName.current) { setSelectedParty(null); manualParty.current = true; }
                }}
                onSelect={(party) => {
                    manualParty.current = true;
                    partyName.current = party?.name || '';
                    setSelectedParty(party?.id === 'new' ? null : party);
                    setPartyInput(party?.name || '');
                }} />
            {selectedParty && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md border bg-muted/10 p-3 text-sm">
                {details.map(([label, value]) => <React.Fragment key={label}><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{value || '—'}</dd></React.Fragment>)}
            </dl>}
            {mixedParties && !selectedParty && <p className="text-sm text-amber-800">These CNs have different billing parties. Select the party that should receive this bill.</p>}
            {selectedParty && overriding && <p className="text-sm text-amber-800">Saving will move the selected CNs to {selectedParty.name}&apos;s billing ledger and create this bill there.</p>}
            {manualParty.current && <Button type="button" variant="outline" size="sm" onClick={() => { manualParty.current = false; selectCns(covered); }}>Use party from CNs</Button>}
        </div>
    );

    return (
        <div className="min-h-full bg-muted/30">
            <div className="mx-auto max-w-[1920px] space-y-2 p-2 md:px-4">
                {loading ? <PageLoader label="Loading unbilled CNs…" />
                    : error ? <div role="alert" className="rounded-md border bg-card p-4 text-destructive">{error}</div>
                    : <AddBillingDialog open cnFirst variant="inline" partyId={selectedParty?.id || ''}
                        partyLabel={selectedParty?.name} consignments={consignments} relatedChallanNos={relatedChallanNos}
                        onCoveredCnNosChange={selectCns} partyField={partyField} onClose={() => undefined}
                        onSuccess={() => { toast.success('Bill created'); router.push('/dashboard/invoicing'); }} />}
            </div>
        </div>
    );
}
