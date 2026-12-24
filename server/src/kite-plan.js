import { inKiteCompare } from './brokers.js';
import { isFund } from './mf.js';

/**
 * Compares what Kite returned with one portfolio and says what is missing from it. Nothing is saved here.
 *
 * The rule that keeps purchases from being added twice: a trade is only suggested when the portfolio is short of those
 * shares. Someone who already typed in today's purchase has the shares, so it is listed as already there instead.
 * Purchases and sales marked as with another broker are left out of the comparison.
 */
const EPS = 0.0001;
const round = (v, dp = 4) => Math.round(v * 10 ** dp) / 10 ** dp;
const same = (a, b) => Math.abs(a - b) < EPS;
/** Two prices this close (a share of the price) are taken as the same purchase: people round, or add the charges. */
const PRICE_TOLERANCE = 0.02;
/** Every combination of this many orders of one stock is tried when working out which are already in the portfolio. */
const MAX_COMBINED = 10;

const net = (orders) => orders.reduce((s, o) => s + (o.side === 'buy' ? o.quantity : -o.quantity), 0);

/** The trades of one order are one purchase or sale, at their average price. */
function groupOrders(trades) {
  const orders = new Map();
  for (const t of trades) {
    const id = `${t.side}:${t.date}:${t.orderId}`;
    const o = orders.get(id) ?? { id, side: t.side, date: t.date, quantity: 0, value: 0, tradeKeys: [] };
    o.quantity += t.quantity;
    o.value += t.quantity * t.price;
    o.tradeKeys.push(t.key);
    orders.set(id, o);
  }
  return [...orders.values()].map((o) => ({ ...o, quantity: round(o.quantity), value: round(o.value, 2), price: o.value / o.quantity }));
}

/**
 * Split a stock's unsaved orders into the ones the portfolio lacks (`fresh`) and the ones it seems to have already
 * (`already`). `gap` is how many more shares Kite has than the portfolio; `entered` are the purchases and sales the user
 * typed in themselves, as [{side, date, quantity, price}].
 */
function sortOrders(orders, gap, entered) {
  const left = [...entered];
  const typedIn = new Set();
  for (const o of orders) {
    const i = left.findIndex(
      (e) => e.side === o.side && e.date === o.date && same(e.quantity, o.quantity) && Math.abs(e.price - o.price) <= o.price * PRICE_TOLERANCE,
    );
    if (i >= 0) {
      left.splice(i, 1);
      typedIn.add(o);
    }
  }
  const pick = (fresh) => ({ fresh, already: orders.filter((o) => !fresh.includes(o)) });
  const rest = orders.filter((o) => !typedIn.has(o));
  if (same(gap, net(rest))) return pick(rest);
  if (same(gap, 0)) return pick([]);
  // Some were typed in differently (another date, or two orders as one): find the ones that make up the gap.
  if (rest.length <= MAX_COMBINED) {
    for (let mask = 2 ** rest.length - 2; mask > 0; mask--) {
      const some = rest.filter((_, i) => mask & (1 << i));
      if (same(gap, net(some))) return pick(some);
    }
  }
  return same(gap, net(orders)) ? pick(orders) : pick(rest);
}

/**
 * snapshot: {holdings, trades} from Kite, each with the portfolio `symbol` and `name` it was matched to.
 * holdings: the portfolio's holdings with their purchases; sales: its sales on the days the trades are from.
 * saved: trade keys saved by earlier syncs; offsets: symbol -> shares the user said to leave out of the comparison;
 * splitPending: symbols with a split still to be confirmed.
 *
 * Returns {items, held} (held: symbol -> all shares held, with any broker), items being
 *   buy / sell: an order of the day. `suggested` when the portfolio lacks it; `already` when it seems to be there;
 *   missing: shares in Kite from an earlier day, with an estimated cost where it can be worked out;
 *   extra: shares in the portfolio that Kite doesn't have (sold on an earlier day, or held with another broker);
 *   split: quantities can't be compared until the split is confirmed.
 * `offset` on missing and extra is what to store to leave that difference out from now on.
 */
export function planSync({ snapshot, holdings, sales = [], saved = new Set(), offsets = new Map(), splitPending = new Set() }) {
  const stocks = new Map();
  const stock = (symbol, name) => {
    if (!stocks.has(symbol)) stocks.set(symbol, { symbol, name, inKite: false, quantity: 0, used: 0, cost: 0, lastPrice: 0, trades: [], held: null });
    return stocks.get(symbol);
  };
  // A stock can come twice, as its NSE and its BSE line.
  for (const h of snapshot.holdings) {
    const s = stock(h.symbol, h.name);
    s.inKite = true;
    s.quantity += h.quantity;
    s.used += h.used;
    s.cost += h.quantity * h.avgPrice;
    s.lastPrice = h.lastPrice || s.lastPrice;
  }
  for (const t of snapshot.trades) {
    const s = stock(t.symbol, t.name);
    s.inKite = true;
    s.trades.push(t);
  }
  for (const h of holdings) if (!isFund(h.symbol)) stock(h.symbol, h.name).held = h;

  const items = [];
  const held = new Map();
  for (const s of [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol))) {
    const base = { symbol: s.symbol, name: s.held?.name ?? s.name };
    held.set(s.symbol, s.held?.quantity ?? 0);
    const mine = (s.held?.lots ?? []).filter(inKiteCompare);
    const have = s.held?.lots ? round(mine.reduce((a, l) => a + l.quantity, 0)) : s.held?.quantity ?? 0;
    const all = groupOrders(s.trades);
    const bought = all.filter((o) => o.side === 'buy').reduce((a, o) => a + o.quantity, 0);
    const sold = all.filter((o) => o.side === 'sell').reduce((a, o) => a + o.quantity, 0);
    // Kite's holdings leave out the day's purchases, and already leave out what was sold from them today (`used`). Any
    // other sale came out of the day's own purchases.
    const inKite = s.quantity + bought - Math.max(0, sold - s.used);
    const offset = offsets.get(s.symbol) ?? 0;
    const gap = round(inKite + offset - have);

    const orders = groupOrders(s.trades.filter((t) => !saved.has(t.key)));
    // What the user typed in for those days, leaving out what earlier syncs saved.
    const days = new Set(all.map((o) => o.date));
    const entered = [
      ...mine.filter((l) => days.has(l.purchase_date)).map((l) => ({ side: 'buy', date: l.purchase_date, quantity: l.quantity, price: l.invested / l.quantity })),
      ...sales.filter((x) => x.symbol === s.symbol && inKiteCompare(x) && days.has(x.saleDate)).map((x) => ({ side: 'sell', date: x.saleDate, quantity: x.quantity, price: x.salePrice })),
    ];
    for (const o of groupOrders(s.trades.filter((t) => saved.has(t.key)))) {
      const i = entered.findIndex((e) => e.side === o.side && e.date === o.date && same(e.quantity, o.quantity) && Math.abs(e.price - o.price) <= o.price * 0.0001);
      if (i >= 0) entered.splice(i, 1);
    }

    const pending = splitPending.has(s.symbol);
    // Before a split is confirmed the portfolio is in old shares, so only what was typed in can be compared.
    const { fresh, already } = pending ? sortOrders(orders, NaN, entered) : sortOrders(orders, gap, entered);
    const rest = pending ? 0 : round(gap - net(fresh));
    for (const o of orders) {
      // More shares here than in Kite even after this purchase: it may be one of them, under another date.
      const unsure = o.side === 'buy' && rest < 0 && -rest >= o.quantity - EPS;
      const isFresh = fresh.includes(o);
      items.push({
        ...base, id: `${o.id}:${s.symbol}`, type: o.side, date: o.date, quantity: o.quantity, price: round(o.price, 4), value: o.value,
        tradeKeys: o.tradeKeys, already: already.includes(o), suggested: isFresh && !unsure, unsure: isFresh && unsure,
      });
    }
    if (pending) {
      items.push({ ...base, id: `split:${s.symbol}`, type: 'split' });
      continue;
    }
    if (same(rest, 0)) continue;
    const shared = { ...base, quantity: Math.abs(rest), lastPrice: s.lastPrice || null, inKite: s.inKite, offset: round(offset - rest) };
    if (rest > 0) items.push({ ...shared, id: `missing:${s.symbol}`, type: 'missing', estimate: estimateCost(s, mine, days, rest, have, offset) });
    else items.push({ ...shared, id: `extra:${s.symbol}`, type: 'extra' });
  }
  return { items, held };
}

/**
 * What `quantity` missing shares probably cost: Kite's total cost less what the portfolio's other shares cost. null when
 * the shares compared aren't the same ones, or the answer is far from Kite's average price (so something else is off).
 */
function estimateCost(s, mine, days, quantity, have, offset) {
  const avg = s.quantity > 0 ? s.cost / s.quantity : 0;
  if (!(avg > 0)) return null;
  if (have === 0) return round(avg * quantity, 2);
  const older = mine.filter((l) => !days.has(l.purchase_date));
  const olderQty = older.reduce((a, l) => a + l.quantity, 0);
  if (offset !== 0 || !same(olderQty + quantity, s.quantity)) return null;
  const cost = s.cost - older.reduce((a, l) => a + l.invested, 0);
  const each = cost / quantity;
  return each > avg / 3 && each < avg * 3 ? round(cost, 2) : null;
}
