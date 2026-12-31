import { roundMoney } from '@/lib/money';

export const SUPPLEMENT_CHARGES = [
    ['unloading', 'Unloading'], ['detention', 'Detention'],
    ['extra_km', 'Extra km'], ['loading', 'Loading'],
    ['door_collection', 'Door collection'], ['door_delivery', 'Door delivery'],
    ['traffic_challan', 'Traffic challan'], ['other_charges', 'Other charges'],
    ['added_other', 'Added Other Charges'], ['vehicle_cancel', 'Vehicle Cancellation Charges'],
] as const;
export type SupplementCharge = typeof SUPPLEMENT_CHARGES[number][0];
export type SupplementCharges = Record<SupplementCharge, number>;
export const supplementTotal = (values: Partial<SupplementCharges>) => roundMoney(
    SUPPLEMENT_CHARGES.reduce((sum, [key]) => sum + Number(values[key] || 0), 0));
export function supplementDelta(before: SupplementCharges, after: SupplementCharges) {
    const deltas = {} as SupplementCharges;
    for (const [key] of SUPPLEMENT_CHARGES) {
        if (!Number.isFinite(after[key]) || !Number.isInteger(after[key]) || after[key] < 0 || after[key] > 999999999999) throw new Error('Enter valid non-negative charge amounts');
        deltas[key] = roundMoney(after[key]) - roundMoney(before[key]);
    }
    return { deltas, amount: supplementTotal(deltas) };
}
