import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateBill } from './calculations.js';

test('splits everyone and consumers only in cents and reconciles exactly', () => {
  const result = calculateBill([
    { name: 'Lunch', amount: 10, splitType: 'EVERYONE' },
    { name: 'Tea', amount: 3, splitType: 'CONSUMERS_ONLY', consumerIds: [1, 3] }
  ], [1, 2, 3]);
  assert.equal(result.totalCents, 1300);
  assert.deepEqual(result.totals, { 1: 484, 2: 333, 3: 483 });
  assert.equal(result.items[0].allocations.reduce((s, a) => s + a.cents, 0), 1000);
  assert.equal(result.items[1].allocations.reduce((s, a) => s + a.cents, 0), 300);
});

test('calculates mixed item charges per employee instead of splitting the bill total', () => {
  const result = calculateBill([
    { name: 'Biryani', amount: 2800, splitType: 'EVERYONE' },
    { name: 'Cold Drink', amount: 200, splitType: 'CONSUMERS_ONLY', consumerIds: [1, 2, 3] },
    { name: 'Water', amount: 99.99, splitType: 'CONSUMERS_ONLY', consumerIds: [4, 5] }
  ], [1, 2, 3, 4, 5]);

  assert.equal(result.totalCents, 309999);
  assert.deepEqual(result.items.map((item) => item.allocations.map((allocation) => allocation.cents)), [
    [56000, 56000, 56000, 56000, 56000],
    [6667, 6667, 6666],
    [5000, 4999]
  ]);
  assert.deepEqual(result.totals, { 1: 62667, 2: 62667, 3: 62666, 4: 61000, 5: 60999 });
  assert.equal(Object.values(result.totals).reduce((sum, cents) => sum + cents, 0), result.totalCents);
});

test('charges only selected consumers and leaves other participants at zero for that item', () => {
  const result = calculateBill([
    { name: 'Biryani', amount: 3000, splitType: 'EVERYONE' },
    { name: 'Cold drink', amount: 200, splitType: 'CONSUMERS_ONLY', consumerIds: [1, 2, 3] },
    { name: 'Water', amount: 100, splitType: 'CONSUMERS_ONLY', consumerIds: [4, 5] }
  ], [1, 2, 3, 4, 5]);

  assert.deepEqual(result.items[1].allocations, [
    { employeeId: 1, cents: 6667 },
    { employeeId: 2, cents: 6667 },
    { employeeId: 3, cents: 6666 }
  ]);
  assert.deepEqual(result.items[2].allocations, [
    { employeeId: 4, cents: 5000 },
    { employeeId: 5, cents: 5000 }
  ]);
  assert.deepEqual(result.totals, { 1: 66667, 2: 66667, 3: 66666, 4: 65000, 5: 65000 });
  assert.equal(Object.values(result.totals).reduce((sum, cents) => sum + cents, 0), 330000);
});
