import assert from 'node:assert/strict';
import test from 'node:test';
import { SUPPLEMENT_CHARGES, supplementDelta, type SupplementCharges } from '../../lib/supplementaryBilling';
const blank = () => Object.fromEntries(SUPPLEMENT_CHARGES.map(([key]) => [key, 0])) as SupplementCharges;
test('revised charge prices yield only the signed difference', () => {
    const before = { ...blank(), unloading: 400, detention: 500 };
    const after = { ...before, unloading: 300, detention: 700 };
    const delta = supplementDelta(before, after);
    assert.equal(delta.amount, 100); assert.equal(delta.deltas.unloading, -100); assert.equal(delta.deltas.detention, 200);
    assert.deepEqual(before, { ...blank(), unloading: 400, detention: 500 });
});
test('reduction is a credit and unchanged charges have zero impact', () => {
    const before = { ...blank(), loading: 1000 };
    assert.equal(supplementDelta(before, { ...before, loading: 200 }).amount, -800);
    assert.equal(supplementDelta(before, before).amount, 0);
});
test('invalid, fractional and negative edited values cannot silently become zero charges', () => {
    for (const value of [NaN, Infinity, -1, 1.25, 1e20]) {
        assert.throws(() => supplementDelta(blank(), { ...blank(), loading: value }));
    }
});
