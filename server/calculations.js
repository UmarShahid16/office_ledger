export function calculateBill(items, participantIds) {
  if (!participantIds.length) throw new Error('A bill needs at least one participant.');
  const totals = Object.fromEntries(participantIds.map((id) => [String(id), 0]));
  const calculatedItems = items.map((item, itemIndex) => {
    const amount = Math.round(Number(item.amount) * 100);
    if (!Number.isInteger(amount) || amount < 0) throw new Error('Item amounts must be valid positive numbers.');
    const consumers = item.splitType === 'CONSUMERS_ONLY' ? item.consumerIds : participantIds;
    if (!consumers?.length) throw new Error(`Select consumers for ${item.name}.`);
    const uniqueConsumers = [...new Set(consumers.map(String))].filter((id) => totals[id] !== undefined);
    if (!uniqueConsumers.length) throw new Error(`Select valid consumers for ${item.name}.`);
    const base = Math.floor(amount / uniqueConsumers.length);
    const remainder = amount % uniqueConsumers.length;
    const allocations = uniqueConsumers.map((employeeId, index) => {
      const cents = base + (index < remainder ? 1 : 0);
      totals[employeeId] += cents;
      return { employeeId: Number(employeeId), cents };
    });
    return { ...item, amountCents: amount, allocations, splitType: item.splitType || 'EVERYONE', itemIndex };
  });
  return { totalCents: calculatedItems.reduce((sum, item) => sum + item.amountCents, 0), totals, items: calculatedItems };
}
