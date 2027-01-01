// The API returns trades in execution order. A sale can only involve buyers
// since the holding last reached zero, never someone who bought later.
export function filterHolding(asset, recipientKey, selected) {
  const owners = new Set();
  const active = new Set();
  const saleOwners = new Map();
  const sharedSales = [];
  const trades = [];
  const pending = asset.pending;
  const original = pending && asset.trades.find((trade) => trade.id === pending.id);
  let pendingBuyers;
  let held = 0;
  let openStart = 0;
  let sharedBalance = false;
  for (const trade of asset.trades) {
    // A new sale can be backdated. Edits and deletions use the original sale's buyers.
    if (pending?.type === 'sell' && !original && !pendingBuyers && trade.timestamp > pending.timestamp) {
      pendingBuyers = [...active].filter(selected);
    }
    if (trade.type === 'buy') {
      const owner = recipientKey(trade);
      owners.add(owner);
      active.add(owner);
      held += trade.quantityMicros;
      if (selected(owner)) trades.push(trade);
      continue;
    }
    const buyers = [...active].filter(selected);
    const complete = buyers.length === active.size;
    saleOwners.set(trade, buyers);
    if (complete) trades.push(trade);
    else if (buyers.length) {
      sharedSales.push(trade);
      sharedBalance = true;
    }
    held -= trade.quantityMicros;
    if (!held) {
      // A full sale settles the balance even if past profit cannot be split.
      active.clear();
      openStart = trades.length;
      sharedBalance = false;
    }
  }

  const pendingOwner = pending?.type === 'buy' && recipientKey(pending);
  if (pendingOwner) owners.add(pendingOwner);
  if (!owners.size) owners.add(recipientKey({}));
  const recipients = [...owners].filter(selected);
  if (!recipients.length) return null;
  const row = { recipients, saleOwners, editing: !!original };
  if (recipients.length === owners.size) return { ...row, asset };

  const hidePending = pending?.type === 'sell'
    ? !(saleOwners.get(original) ?? pendingBuyers ?? [...active].filter(selected)).length
    : pendingOwner && !selected(pendingOwner);
  const openTrades = trades.slice(openStart);
  const profit = trades.reduce((sum, trade) => sum + (trade.profitPaise || 0), 0);
  const cost = openTrades.reduce((sum, trade) => sum + (trade.type === 'buy'
    ? trade.cashPaise : trade.profitPaise - trade.cashPaise), 0);
  return {
    ...row, sharedSales,
    asset: {
      ...asset, trades, totalTrades: asset.trades.length, hidePending,
      quantityMicros: sharedBalance ? null : netUnits(openTrades),
      costPaise: sharedBalance ? null : cost,
      profitPaise: sharedSales.length ? null : profit,
    },
  };
}

function netUnits(trades) {
  return trades.reduce((sum, t) => sum + (t.type === 'buy' ? t.quantityMicros : -t.quantityMicros), 0);
}

export function activityForYear(rows, year, recipientKey) {
  if (!year) return rows;
  const inYear = (trade) => trade.timestamp?.slice(0, 4) === year;
  return rows.flatMap(({ asset, recipients, saleOwners, sharedSales = [] }) => {
    const trades = asset.trades.filter(inYear);
    const sharedSale = sharedSales.some(inYear);
    const hidePending = asset.hidePending || !asset.pending || !inYear(asset.pending);
    if (!trades.length && hidePending && !sharedSale) return [];

    // Annual activity can include sales of units purchased in earlier years.
    const purchases = trades.filter((trade) => trade.type === 'buy');
    const buyers = new Set(purchases.map(recipientKey));
    if (!hidePending && asset.pending.type === 'buy') buyers.add(recipientKey(asset.pending));
    for (const [sale, owners] of saleOwners) {
      if (inYear(sale)) owners.forEach((id) => buyers.add(id));
    }
    return [{
      recipients: buyers.size ? [...buyers] : recipients,
      asset: {
        ...asset, trades, totalTrades: asset.totalTrades ?? asset.trades.length,
        currentQuantity: asset.quantityMicros,
        quantityMicros: sharedSale ? null : netUnits(trades),
        costPaise: purchases.reduce((sum, trade) => sum + trade.cashPaise, 0),
        profitPaise: sharedSale ? null : trades.reduce((sum, t) => sum + (t.profitPaise || 0), 0),
      },
    }];
  });
}

export function total(rows, field) {
  if (rows.some(({ asset }) => asset[field] == null)) return null;
  return rows.reduce((sum, { asset }) => sum + asset[field], 0);
}

export function groupHoldings(rows, labels) {
  const groups = new Map();
  for (const row of rows) {
    const { asset } = row;
    const label = labels.find((item) => item.id === asset.assetLabelId);
    const name = label?.name || asset.name.split(' · ')[0];
    const key = JSON.stringify([asset.assetLabelId || name, asset.unit]);
    if (!groups.has(key)) groups.set(key, { key, name, unit: asset.unit, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    rows: group.rows.sort((a, b) => a.asset.name.localeCompare(b.asset.name)),
    quantityMicros: total(group.rows, 'quantityMicros'),
    costPaise: total(group.rows, 'costPaise'),
    profitPaise: total(group.rows, 'profitPaise'),
  })).sort((a, b) => b.costPaise - a.costPaise || a.name.localeCompare(b.name));
}
