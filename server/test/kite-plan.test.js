import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSync } from '../src/kite-plan.js';
import { readKite, KiteError } from '../src/kite.js';

const TODAY = '2026-12-24';
const inKite = (symbol, quantity, avgPrice = 100, more = {}) => ({ symbol, name: symbol, quantity, used: 0, avgPrice, lastPrice: 110, ...more });
let id = 0;
const trade = (symbol, side, quantity, price, more = {}) => {
  id += 1;
  return { symbol, name: symbol, side, quantity, price, date: TODAY, orderId: `o${id}`, key: `${TODAY}:NSE:${id}`, ...more };
};
const holding = (symbol, ...lots) => ({
  symbol,
  name: symbol,
  quantity: lots.reduce((s, l) => s + l[0], 0),
  invested: lots.reduce((s, l) => s + l[1], 0),
  lots: lots.map(([quantity, invested, purchase_date]) => ({ quantity, invested, purchase_date })),
});
const plan = (holdings, trades, mine, more = {}) => planSync({ snapshot: { holdings, trades }, holdings: mine, ...more }).items;
const brief = (items) => items.map((i) => [i.type, i.symbol, i.quantity, i.already ? 'already' : i.suggested ? 'suggested' : i.unsure ? 'unsure' : '']);

test("today's purchase is suggested, for a new stock and for one already held", () => {
  const items = plan([inKite('OLD.NS', 10)], [trade('NEW.NS', 'buy', 3, 50), trade('OLD.NS', 'buy', 2, 120)], [holding('OLD.NS', [10, 1000, '2026-01-05'])]);
  assert.deepEqual(brief(items), [['buy', 'NEW.NS', 3, 'suggested'], ['buy', 'OLD.NS', 2, 'suggested']]);
  assert.equal(items[1].value, 240);
});

test('the fills of one order are one purchase at their average price', () => {
  const [item, ...rest] = plan([], [trade('A.NS', 'buy', 4, 100, { orderId: 'x' }), trade('A.NS', 'buy', 6, 101, { orderId: 'x' })], []);
  assert.equal(rest.length, 0);
  assert.deepEqual([item.quantity, item.value, item.price, item.tradeKeys.length], [10, 1006, 100.6, 2]);
});

test('a purchase typed in by hand is not suggested again', () => {
  // Same date and price; with charges added to the amount; under another date; and two orders typed in as one.
  const bought = [trade('A.NS', 'buy', 20, 150.5)];
  for (const lot of [[20, 3010, TODAY], [20, 3018, TODAY], [20, 3010, '2026-12-23'], [20, 3010, null]]) {
    assert.deepEqual(brief(plan([], bought, [holding('A.NS', lot)])), [['buy', 'A.NS', 20, 'already']], JSON.stringify(lot));
  }
  const two = [trade('A.NS', 'buy', 10, 100), trade('A.NS', 'buy', 12, 101)];
  assert.deepEqual(brief(plan([], two, [holding('A.NS', [22, 2212, TODAY])])), [['buy', 'A.NS', 10, 'already'], ['buy', 'A.NS', 12, 'already']]);
});

test("yesterday's purchase typed in by hand matches Kite's unsettled shares, and only today's is suggested", () => {
  const items = plan([inKite('A.NS', 30, 101)], [trade('A.NS', 'buy', 5, 104)], [holding('A.NS', [10, 1000, '2026-12-11'], [20, 2030, '2026-12-23'])]);
  assert.deepEqual(brief(items), [['buy', 'A.NS', 5, 'suggested']]);
});

test('one of two orders typed in: only the other is suggested', () => {
  const orders = [trade('A.NS', 'buy', 5, 100), trade('A.NS', 'buy', 7, 101)];
  assert.deepEqual(brief(plan([], orders, [holding('A.NS', [7, 707, TODAY])])), [['buy', 'A.NS', 5, 'suggested'], ['buy', 'A.NS', 7, 'already']]);
  assert.deepEqual(brief(plan([], orders, [holding('A.NS', [7, 707, '2026-12-20'])])), [['buy', 'A.NS', 5, 'suggested'], ['buy', 'A.NS', 7, 'already']], 'under another date');
  // Two orders of the same size and price, one typed in.
  const twins = [trade('A.NS', 'buy', 5, 100), trade('A.NS', 'buy', 5, 100)];
  assert.deepEqual(brief(plan([], twins, [holding('A.NS', [5, 500, TODAY])])).map((i) => i[3]).sort(), ['already', 'suggested']);
});

test('trades saved by an earlier sync are left out, and a second identical order is still found', () => {
  const first = trade('A.NS', 'buy', 5, 100);
  const second = trade('A.NS', 'buy', 5, 100);
  const saved = new Set([first.key]);
  assert.deepEqual(plan([], [first], [holding('A.NS', [5, 500, TODAY])], { saved }), []);
  assert.deepEqual(brief(plan([], [first, second], [holding('A.NS', [5, 500, TODAY])], { saved })), [['buy', 'A.NS', 5, 'suggested']]);
  // The rest of an order that had only partly filled at the first sync.
  const part = trade('B.NS', 'buy', 4, 100, { orderId: 'p' });
  const remainder = trade('B.NS', 'buy', 6, 100, { orderId: 'p' });
  assert.deepEqual(brief(plan([], [part, remainder], [holding('B.NS', [4, 400, TODAY])], { saved: new Set([part.key]) })), [['buy', 'B.NS', 6, 'suggested']]);
});

test("a sale is suggested once, whether from older shares or the day's own", () => {
  // 60 held, 40 more bought yesterday, 50 sold today: Kite shows 10 + 40, with 50 used.
  const mine = [holding('A.NS', [60, 6000, '2026-01-05'], [40, 4000, '2026-12-23'])];
  const sold = trade('A.NS', 'sell', 50, 120);
  const kite = [inKite('A.NS', 50, 100, { used: 50 })];
  assert.deepEqual(brief(plan(kite, [sold], mine)), [['sell', 'A.NS', 50, 'suggested']]);
  // Typed in already.
  const after = [holding('A.NS', [10, 1000, '2026-01-05'], [40, 4000, '2026-12-23'])];
  assert.deepEqual(brief(plan(kite, [sold], after, { sales: [{ symbol: 'A.NS', saleDate: TODAY, quantity: 50, salePrice: 120 }] })), [['sell', 'A.NS', 50, 'already']]);
  // Bought and sold the same day: both are offered, and neither once both are entered.
  const day = [trade('B.NS', 'buy', 5, 100), trade('B.NS', 'sell', 5, 104)];
  assert.deepEqual(brief(plan([], day, [])), [['buy', 'B.NS', 5, 'suggested'], ['sell', 'B.NS', 5, 'suggested']]);
  // Everything sold today.
  assert.deepEqual(brief(plan([inKite('C.NS', 0, 100, { used: 8 })], [trade('C.NS', 'sell', 8, 90)], [holding('C.NS', [8, 800, '2026-02-02'])])), [['sell', 'C.NS', 8, 'suggested']]);
});

test("a sale from an earlier day does not count twice while Kite still shows it as used", () => {
  assert.deepEqual(plan([inKite('A.NS', 10, 100, { used: 50 })], [], [holding('A.NS', [10, 1000, '2026-01-05'])]), []);
});

test('shares bought on an earlier day are listed as missing, with their cost worked out when it can be', () => {
  // Kite: 15 at 110 = 1650; here 10 for 1000, so the other 5 cost 650.
  const [m, ...rest] = plan([inKite('A.NS', 15, 110)], [], [holding('A.NS', [10, 1000, '2026-01-05'])]);
  assert.equal(rest.length, 0);
  assert.deepEqual([m.type, m.quantity, m.estimate], ['missing', 5, 650]);
  assert.equal(plan([inKite('B.NS', 4, 250)], [], [])[0].estimate, 1000, 'a stock not held at all');
  // Kite's price and the amounts here don't fit together: no guess.
  assert.equal(plan([inKite('A.NS', 15, 110)], [], [holding('A.NS', [10, 1649, '2026-01-05'])])[0].estimate, null);
  // Missing shares next to a purchase of today.
  assert.deepEqual(brief(plan([inKite('A.NS', 15)], [trade('A.NS', 'buy', 2, 100)], [holding('A.NS', [10, 1000, '2026-01-05'])])), [['buy', 'A.NS', 2, 'suggested'], ['missing', 'A.NS', 5, '']]);
});

test('shares Kite does not have are listed as extra, and leaving them out hides them without hiding new trades', () => {
  const mine = [holding('A.NS', [10, 1000, '2026-01-05']), holding('G.NS', [3, 300, '2026-01-05']), holding('MF:1234', [5.5, 500, '2026-01-05'])];
  const kite = [inKite('A.NS', 6)];
  const items = plan(kite, [], mine);
  assert.deepEqual(items.map((i) => [i.type, i.symbol, i.quantity, i.inKite]), [['extra', 'A.NS', 4, true], ['extra', 'G.NS', 3, false]], 'mutual funds are not compared');
  const offsets = new Map(items.map((i) => [i.symbol, i.offset]));
  assert.deepEqual(plan(kite, [], mine, { offsets }), []);
  assert.deepEqual(brief(plan(kite, [trade('A.NS', 'buy', 2, 100)], mine, { offsets })), [['buy', 'A.NS', 2, 'suggested']]);
  // Missing shares can be left out the same way.
  const [m] = plan([inKite('Z.NS', 9)], [], []);
  assert.deepEqual(plan([inKite('Z.NS', 9)], [], [], { offsets: new Map([['Z.NS', m.offset]]) }), []);
});

test('with shares at another broker, a purchase that may already be entered is not ticked', () => {
  // 10 here, all elsewhere; Kite has only today's 5.
  const items = plan([], [trade('A.NS', 'buy', 5, 100)], [holding('A.NS', [10, 1000, '2026-01-05'])]);
  assert.deepEqual(brief(items), [['buy', 'A.NS', 5, 'unsure'], ['extra', 'A.NS', 10, '']]);
});

test('while a split is unconfirmed, quantities are not compared but new trades still show', () => {
  const items = plan([inKite('A.NS', 20)], [trade('A.NS', 'buy', 2, 50)], [holding('A.NS', [10, 1000, '2026-01-05'])], { splitPending: new Set(['A.NS']) });
  assert.deepEqual(brief(items), [['buy', 'A.NS', 2, 'suggested'], ['split', 'A.NS', undefined, '']]);
});

test('reading Kite: unsettled, pledged and margin shares count; intraday and derivatives do not', () => {
  const now = Date.parse('2026-12-24T15:00:00+05:30');
  const row = { tradingsymbol: 'A', exchange: 'NSE', isin: 'INE000A01010', quantity: 10, t1_quantity: 40, used_quantity: 50, collateral_quantity: 5, average_price: 100, last_price: 120 };
  const t = { trade_id: '7', order_id: '9', exchange: 'NSE', tradingsymbol: 'A', product: 'CNC', transaction_type: 'BUY', average_price: 10.5, quantity: 2, fill_timestamp: '2026-12-24 10:15:03' };
  const r = readKite(
    {
      holdings: [row, { ...row, tradingsymbol: 'M', quantity: 0, t1_quantity: 0, used_quantity: 0, collateral_quantity: 0, average_price: 0, mtf: { quantity: 8, used_quantity: 0, average_price: 50 } }, { ...row, tradingsymbol: 'GONE', quantity: 0, t1_quantity: 0, used_quantity: 0, collateral_quantity: 0 }],
      trades: [t, { ...t, trade_id: '8', product: 'MIS' }, { ...t, trade_id: '9', product: 'NRML', exchange: 'NFO', average_price: 0 }, { ...t, trade_id: '10', product: 'MTF', transaction_type: 'SELL', fill_timestamp: null }],
    },
    now,
  );
  assert.deepEqual(r.holdings.map((h) => [h.ticker, h.quantity, h.used, h.avgPrice]), [['A', 55, 50, 100], ['M', 8, 0, 50]]);
  assert.deepEqual(r.trades.map((x) => [x.key, x.side, x.quantity, x.date]), [['2026-12-24:NSE:7', 'buy', 2, '2026-12-24'], ['2026-12-24:NSE:10', 'sell', 2, '2026-12-24']]);
  // A row that can't be read stops the sync rather than looking like missing shares.
  assert.throws(() => readKite({ holdings: [{ exchange: 'NSE' }], trades: [] }), KiteError);
  assert.throws(() => readKite({ holdings: [], trades: [{ ...t, quantity: 'x' }] }), KiteError);
  assert.throws(() => readKite({ holdings: null, trades: [] }), KiteError);
});
