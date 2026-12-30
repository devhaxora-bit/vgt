'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export type BankAccount = {
    id: string; branch_code: string; bank_name: string; bank_branch: string; last_four: string; ifsc: string;
};

export function bankLabel(account: BankAccount) {
    return [account.bank_name, '•••• ' + account.last_four, account.bank_branch].join(' · ');
}

export function BankAccounts({ branch, accounts, canAdd, onAdded, compact = false }: {
    branch: string; accounts: BankAccount[]; canAdd: boolean; compact?: boolean;
    onAdded: (account: BankAccount) => void;
}) {
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    return <Dialog open={open} onOpenChange={value => { if (!saving) setOpen(value); }}>
        <Button type="button" variant={compact ? 'link' : 'outline'} className={compact ? 'h-auto p-0' : ''}
            onClick={() => { setError(''); setOpen(true); }}>
            {compact ? '+ Add bank account' : 'Bank accounts (' + accounts.length + ')'}
        </Button>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
                <DialogTitle>Bank accounts · {branch}</DialogTitle>
                <DialogDescription>Use these accounts for bank receipts and payments at this transport branch.</DialogDescription>
            </DialogHeader>
            {accounts.length ? <ul className="divide-y rounded-md border">
                {accounts.map(a => <li key={a.id} className="break-words px-3 py-2 text-sm">
                    <strong>{bankLabel(a)}</strong>
                    <p className="text-muted-foreground">IFSC {a.ifsc}</p>
                </li>)}
            </ul> : <p className="text-sm text-muted-foreground">No bank accounts added yet.</p>}
            {canAdd && <form className="space-y-4" onSubmit={async event => {
                event.preventDefault();
                // This dialog can be opened inside the CBS entry form.
                event.stopPropagation();
                const fields = new FormData(event.currentTarget);
                setError('');
                setSaving(true);
                try {
                    const response = await fetch('/api/cbs', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ...Object.fromEntries(fields), action: 'add_bank', branch_code: branch }),
                    });
                    const result = await response.json();
                    if (!response.ok) { setError(result.error); return; }
                    onAdded(result);
                    setOpen(false);
                } catch { setError('Could not save the bank account. Please try again.'); }
                finally { setSaving(false); }
            }}>
                <h3 className="font-semibold">Add bank account</h3>
                <div className="grid gap-3 min-[440px]:grid-cols-2">
                    <Label className="grid gap-2">Bank name<Input name="bank_name" required maxLength={80} placeholder="e.g. State Bank of India" /></Label>
                    <Label className="grid gap-2">Bank branch<Input name="bank_branch" required maxLength={80} placeholder="e.g. Vizianagaram Main" /></Label>
                    <Label className="grid gap-2">Account number<Input name="account_number" autoComplete="off" required inputMode="numeric" pattern="[0-9]{6,24}" maxLength={24} /></Label>
                    <Label className="grid gap-2">IFSC code<Input name="ifsc" required className="uppercase" pattern="[a-zA-Z]{4}0[a-zA-Z0-9]{6}" maxLength={11} placeholder="e.g. SBIN0001234" /></Label>
                </div>
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save bank account'}</Button>
            </form>}
        </DialogContent>
    </Dialog>;
}
