import { SUPPLEMENT_CHARGES } from '@/lib/supplementaryBilling';
import { formatMoney } from '@/lib/money';

type Supplement = { amount: number; parent_bill_ref_no?: string; supplement_before?: Record<string, number>;
    supplement_after?: Record<string, number>; supplement_delta?: Record<string, number>;
    credited_amount?: number; credit_used_amount?: number };
export function SupplementaryBillDetails({ record }: { record: Supplement }) {
    return <div className="space-y-4 p-6">
        <p className="font-semibold">Supplementary {record.amount < 0 ? 'credit' : 'bill'} against {record.parent_bill_ref_no}</p>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b"><th className="py-2 text-left">Charge</th><th className="text-right">Before</th><th className="text-right">After</th><th className="text-right">Difference</th></tr></thead>
            <tbody>{SUPPLEMENT_CHARGES.map(([key, label]) => <tr key={key} className="border-b"><td className="py-2">{label}</td><td className="text-right">₹{formatMoney(record.supplement_before?.[key])}</td><td className="text-right">₹{formatMoney(record.supplement_after?.[key])}</td><td className="text-right font-mono">₹{formatMoney(record.supplement_delta?.[key])}</td></tr>)}</tbody>
        </table></div>
        <p className="flex justify-between font-bold"><span>Ledger {record.amount < 0 ? 'reduction' : 'addition'}</span><span>₹{formatMoney(record.amount)}</span></p>
        {record.amount < 0 && <p className="text-sm text-muted-foreground">Credit applied ₹{formatMoney(record.credit_used_amount)} · Available party credit ₹{formatMoney(Math.max(0, -record.amount - Number(record.credit_used_amount || 0)))}</p>}
        <p className="text-sm text-muted-foreground">CN freight and saved CN charges are unchanged.</p>
    </div>;
}
