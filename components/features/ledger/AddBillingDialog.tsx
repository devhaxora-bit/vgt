'use client';

import { SupplementaryBillingForm } from './SupplementaryBillingForm';
import { useDocumentNumber } from '@/hooks/useDocumentNumber';
import { notifyDocumentNumberChange } from '@/lib/documentNumberEvents';
import React, { useEffect, useMemo, useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { composeBillRefNo, getBillRefPrefix } from '@/lib/billRef';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { BillingConsignmentPicker } from '@/components/features/ledger/BillingConsignmentPicker';
import { BillingVehicleCancelEditor } from '@/components/features/ledger/BillingVehicleCancelEditor';
import {
    sumVehicleCancelCharges,
    validateVehicleCancelDrafts,
    vehicleCancelDraftToItems,
    type BillingVehicleCancelDraftItem,
} from '@/lib/billingVehicleCancel';
import {
    buildConsignmentBreakup,
    fmtMoney as fmt,
    parseMoney,
    roundMoney,
    type LedgerConsignment,
} from '@/lib/ledgerUi';

// ─── AddBillingDialog ─────────────────────────────────────────────────────────

export function AddBillingDialog({
    open, onClose, partyId, onSuccess, consignments,
    variant = 'dialog',
    partyLabel,
    relatedChallanNos = [],
    onCoveredCnNosChange,
    partyField,
    cnFirst = false,
}: {
    open: boolean;
    onClose: () => void;
    partyId: string;
    onSuccess: () => void;
    consignments: LedgerConsignment[];
    variant?: 'dialog' | 'inline';
    partyLabel?: string;
    relatedChallanNos?: string[];
    onCoveredCnNosChange?: (cnNos: string[]) => void;
    /** Optional party picker rendered at the top of the form (create pages). */
    partyField?: React.ReactNode;
    cnFirst?: boolean;
}) {

    const emptyForm = () => ({
        billing_date: new Date().toISOString().split('T')[0],
        amount: '',
        narration: '',
        covered_cn_nos: [] as string[],
        vehicle_cancel_items: [] as BillingVehicleCancelDraftItem[],
    });
    const [form, setForm] = useState(emptyForm);
    const [saving, setSaving] = useState(false);
    const [billType, setBillType] = useState<'STANDARD' | 'SUPPLEMENTARY'>('STANDARD');
    useEffect(() => { if (!open) setBillType('STANDARD'); }, [open]);
    const resetPartyId = cnFirst ? null : partyId;
    useEffect(() => {
        if (open) setForm(emptyForm());
    }, [open, resetPartyId]);

    const consignmentBreakup = useMemo(
        () => buildConsignmentBreakup(consignments, form.covered_cn_nos),
        [consignments, form.covered_cn_nos]
    );
    const billRefPrefix = useMemo(
        () => getBillRefPrefix(form.billing_date),
        [form.billing_date]
    );

    const enteredOtherChargeAmount = roundMoney(parseMoney(form.amount));
    const vehicleCancelTotal = sumVehicleCancelCharges(vehicleCancelDraftToItems(form.vehicle_cancel_items));
    const finalBillAmount = roundMoney(consignmentBreakup.cnChargeTotal + enteredOtherChargeAmount + vehicleCancelTotal);

    const number = useDocumentNumber(
        open && partyId ? `/api/ledger/${partyId}/billing/next-ref?prefix=${encodeURIComponent(billRefPrefix)}` : null,
        'next_suffix'
    );

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!partyId) {
            toast.error('Select a party first');
            return;
        }
        if (!number.automatic && !number.value.trim()) {
            toast.error('Bill No is required');
            return;
        }

        const vehicleCancelValidationError = validateVehicleCancelDrafts(form.vehicle_cancel_items);
        if (vehicleCancelValidationError) {
            toast.error(vehicleCancelValidationError);
            return;
        }

        if (finalBillAmount <= 0) {
            toast.error('Bill amount must be greater than zero');
            return;
        }
        setSaving(true);
        try {
            const res = await fetch(`/api/ledger/${partyId}/billing`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    billing_date: form.billing_date,
                    bill_ref_no: composeBillRefNo(form.billing_date, number.value),
                    auto_number: number.automatic,
                    cn_first: cnFirst,
                    narration: form.narration,
                    added_other_charges_amount: enteredOtherChargeAmount,
                    vehicle_cancel_items: vehicleCancelDraftToItems(form.vehicle_cancel_items),
                    covered_cn_nos: form.covered_cn_nos.length > 0 ? form.covered_cn_nos : null,
                }),
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to create billing record');
            }
            const saved = await res.json();
            notifyDocumentNumberChange();
            toast.success(`Bill ${saved.bill_ref_no} created`);
            onSuccess();
            onClose();
            setForm(emptyForm());
        } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : 'Failed to create billing record');
        } finally {
            setSaving(false);
        }
    };

    if (!open) return null;

    const title = billType === 'SUPPLEMENTARY' ? 'Create Supplementary Bill' : partyLabel ? `Generate Bill — ${partyLabel}` : 'Create Bill';
    const description = billType === 'SUPPLEMENTARY' ? 'Choose the original bill and edit its extra charges. CN freight stays unchanged.' : cnFirst ? 'Select unbilled CNs, review the billing party, and save.' : 'Select the party, cover unbilled CNs, set bill details, and save.';

    const billTypeField = <div className="min-w-0 space-y-1.5">
        <Label htmlFor="bill-type" className="text-xs font-bold uppercase text-muted-foreground">Bill Type</Label>
        <Select value={billType} onValueChange={value => setBillType(value as 'STANDARD' | 'SUPPLEMENTARY')}>
            <SelectTrigger id="bill-type" className="h-9 w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="STANDARD">Main Bill</SelectItem><SelectItem value="SUPPLEMENTARY">Supplementary</SelectItem></SelectContent>
        </Select>
    </div>;

    const breakupRows = (
        <>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Basic Freight</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.freightTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Unloading</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.unloadingTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Detention</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.detentionTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Extra km</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.extraKmTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Loading</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.loadingChargeTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Door collection</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.doorCollectionTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Door delivery</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.doorDeliveryTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Traffic challan</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.trafficChallanTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Other charges</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.otherChargeTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Total freight</span>
                <span className="font-mono font-semibold">₹{fmt(consignmentBreakup.cnChargeTotal)}</span>
            </div>
            <div className="border-t pt-2 text-xs font-semibold text-muted-foreground">Bill adjustments</div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Added Other Charges</span>
                <span className="font-mono font-semibold">₹{fmt(enteredOtherChargeAmount)}</span>
            </div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Vehicle Cancellation Charges</span>
                <span className="font-mono font-semibold">₹{fmt(vehicleCancelTotal)}</span>
            </div>
            <div className="flex items-center justify-between border-t pt-2 font-bold">
                <span>Final Bill Amount</span>
                <span className="font-mono text-emerald-700">₹{fmt(finalBillAmount)}</span>
            </div>
        </>
    );

    const billMetaFields = (
        <>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-[120px_150px_minmax(0,1fr)]">
                {billTypeField}
                <div className="space-y-1">
                    <Label className="text-xs font-medium text-muted-foreground">Billing Date *</Label>
                    <Input type="date" value={form.billing_date} onChange={e => setForm(f => ({ ...f, billing_date: e.target.value }))} className="h-8 text-xs" required />
                </div>
                <div className="min-w-0 space-y-1 sm:col-span-2 xl:col-span-1">
                    <Label className="text-xs font-medium text-muted-foreground">Bill No *</Label>
                    <div className="flex h-8 overflow-hidden rounded-md border bg-background shadow-sm">
                        <div className="flex items-center border-r bg-muted/40 px-2.5 text-xs font-bold text-muted-foreground">
                            {billRefPrefix}
                        </div>
                        <Input
                            placeholder="Assigned on save"
                            value={number.value}
                            onChange={e => number.setManual(e.target.value)}
                            className="h-full border-0 text-xs shadow-none focus-visible:ring-0"
                            required={!number.automatic}
                        />
                    </div>
                    <p className="text-[11px] text-muted-foreground">{number.automatic ? 'Suggested number · confirmed on save' : 'Manually entered number'}</p>
                </div>
            </div>

            <div className="grid gap-2 md:grid-cols-[1fr_auto] md:items-end">
                <div className="space-y-1">
                    <Label className="text-xs font-medium text-muted-foreground">Add In Other Charges (₹)</Label>
                    <Input type="number" step="0.01" placeholder="0.00" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} className="h-8 font-mono text-xs" />
                </div>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => setForm((current) => ({ ...current, amount: '' }))}
                >
                    Use CN Total
                </Button>
            </div>

            <div className="space-y-1">
                <Label className="text-xs font-medium text-muted-foreground">Description</Label>
                <Input placeholder="Optional description" value={form.narration} onChange={e => setForm(f => ({ ...f, narration: e.target.value }))} className="h-8 text-xs" />
            </div>

            <BillingVehicleCancelEditor
                items={form.vehicle_cancel_items}
                onChange={(vehicle_cancel_items) => setForm((current) => ({ ...current, vehicle_cancel_items }))}
            />
        </>
    );

    const standardFormBody = variant === 'inline' ? (
        <form onSubmit={handleSubmit} className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(340px,38%)]">
            <div className="min-w-0 space-y-2">
                <Card className="min-w-0 gap-0 rounded-md bg-card py-0 shadow-sm">
                    <CardHeader className="border-b bg-muted/50 px-3 py-1.5">
                        <CardTitle className="text-sm font-semibold">CN &amp; Party Details</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 p-2.5">
                        {cnFirst && (
                            <div className="space-y-1">
                                <Label className="text-xs font-medium text-muted-foreground">Select CNs</Label>
                                <BillingConsignmentPicker consignments={consignments} value={form.covered_cn_nos}
                                    onChange={(covered_cn_nos) => {
                                        setForm(f => ({ ...f, covered_cn_nos }));
                                        onCoveredCnNosChange?.(covered_cn_nos);
                                    }} />
                            </div>
                        )}
                        {partyField ? (
                            <div className="space-y-1">
                                <Label className="text-xs font-medium text-muted-foreground">Billing Party *</Label>
                                {partyField}
                            </div>
                        ) : null}
                    </CardContent>
                </Card>

                <Card className="min-w-0 gap-0 rounded-md bg-card py-0 shadow-sm">
                    <CardHeader className="border-b bg-muted/50 px-3 py-1.5">
                        <CardTitle className="text-sm font-semibold">Bill Details</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 p-2.5">
                        {billMetaFields}
                    </CardContent>
                </Card>
            </div>

            <div className="min-w-0 space-y-2">
                {!cnFirst && (
                    <Card className="min-w-0 gap-0 rounded-md bg-card py-0 shadow-sm">
                        <CardHeader className="border-b bg-muted/50 px-3 py-1.5">
                            <CardTitle className="text-sm font-semibold">Covered CNs</CardTitle>
                        </CardHeader>
                        <CardContent className="p-2.5">
                            {!partyId ? (
                                <div className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
                                    Select a party to load unbilled CNs.
                                </div>
                            ) : (
                                <BillingConsignmentPicker
                                    consignments={consignments}
                                    value={form.covered_cn_nos}
                                    onChange={(covered_cn_nos) => {
                                        setForm((f) => ({ ...f, covered_cn_nos }));
                                        onCoveredCnNosChange?.(covered_cn_nos);
                                    }}
                                />
                            )}
                        </CardContent>
                    </Card>
                )}

                {relatedChallanNos.length > 0 && (
                    <Card className="min-w-0 gap-0 rounded-md bg-card py-0 shadow-sm">
                        <CardHeader className="border-b bg-muted/50 px-3 py-1.5">
                            <CardTitle className="text-sm font-semibold">Related Challans</CardTitle>
                        </CardHeader>
                        <CardContent className="p-2.5">
                            <div className="text-xs font-mono break-words">{relatedChallanNos.join(', ')}</div>
                            <div className="mt-1 text-[11px] text-muted-foreground">Shown from challans linked to the selected CNs (informational).</div>
                        </CardContent>
                    </Card>
                )}

                <Card className="min-w-0 gap-0 rounded-md bg-card py-0 shadow-sm">
                    <CardHeader className="border-b bg-muted/50 px-3 py-1.5">
                        <CardTitle className="text-sm font-semibold">Bill Breakup Preview</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-1.5 p-3 text-xs">
                        {breakupRows}
                    </CardContent>
                    <div className="flex justify-end gap-2 border-t bg-muted/30 px-3 py-2">
                        <Button type="submit" size="sm" disabled={saving || !partyId} className="h-8 gap-1.5 text-xs">
                            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            Generate Bill
                        </Button>
                    </div>
                </Card>
            </div>
        </form>
    ) : (
                <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto">
                    <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[1.05fr_0.95fr]">
                        <div className="space-y-4">
                            {cnFirst && (
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold uppercase text-muted-foreground">Select CNs first</Label>
                                    <BillingConsignmentPicker consignments={consignments} value={form.covered_cn_nos}
                                        onChange={(covered_cn_nos) => {
                                            setForm(f => ({ ...f, covered_cn_nos }));
                                            onCoveredCnNosChange?.(covered_cn_nos);
                                        }} />
                                </div>
                            )}
                            {partyField ? (
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold uppercase text-muted-foreground">Party *</Label>
                                    {partyField}
                                </div>
                            ) : null}

                            {billMetaFields}
                        </div>
                        <div className="space-y-4">
                            {!cnFirst && (<div className="space-y-1.5">
                                <Label className="text-xs font-bold uppercase text-muted-foreground">Covered CNs</Label>
                                {!partyId && !cnFirst ? (
                                    <div className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
                                        Select a party to load unbilled CNs.
                                    </div>
                                ) : (
                                    <BillingConsignmentPicker
                                        consignments={consignments}
                                        value={form.covered_cn_nos}
                                        onChange={(covered_cn_nos) => {
                                            setForm((f) => ({ ...f, covered_cn_nos }));
                                            onCoveredCnNosChange?.(covered_cn_nos);
                                        }}
                                    />
                                )}
                            </div>)}

                            {relatedChallanNos.length > 0 && (
                                <div className="rounded-lg border bg-muted/10 px-4 py-3">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Related Challans</div>
                                    <div className="mt-1 text-sm font-mono break-words">{relatedChallanNos.join(', ')}</div>
                                    <div className="mt-1 text-[11px] text-muted-foreground">Shown from challans linked to the selected CNs (informational).</div>
                                </div>
                            )}

                            <div className="rounded-lg border bg-muted/10">
                                <div className="border-b px-4 py-3">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Bill Breakup Preview</div>
                                    <div className="text-xs text-muted-foreground">Every freight-detail charge from the selected CNs is shown below. The entered amount is added on top and shown inside bill other charges.</div>
                                </div>
                                <div className="space-y-2 p-4 text-sm">
                                    {breakupRows}
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className="flex justify-end gap-2 border-t bg-slate-50 px-6 py-4">
                        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
                        <Button type="submit" disabled={saving || !partyId} className="gap-2">
                            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                            Generate Bill
                        </Button>
                    </div>
                </form>
    );

    const formBody = billType === 'STANDARD' ? standardFormBody
        : <SupplementaryBillingForm billTypeField={billTypeField} onSuccess={onSuccess} onClose={onClose} />;

    if (variant === 'inline') {
        return billType === 'SUPPLEMENTARY' ? (
            <Card className="overflow-hidden rounded-md border bg-card shadow-sm">
                <CardContent className="p-0">{formBody}</CardContent>
            </Card>
        ) : formBody;
    }

    return (
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent className="max-w-[95vw] w-[95vw] sm:max-w-[95vw] max-h-[95vh] p-0 overflow-hidden border-none shadow-2xl flex flex-col">
                <DialogHeader className="px-6 py-4 border-b bg-slate-50">
                    <DialogTitle className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-primary" /> {title}
                    </DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {formBody}
            </DialogContent>
        </Dialog>
    );
}

// ─── AddPaymentDialog ─────────────────────────────────────────────────────────

