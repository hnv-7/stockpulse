import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { istDate, addDays } from '../src/dates.js';
import * as server from '../src/brokers.js';
import * as client from '../../client/src/brokers.js';
import { harvesting, openPositions } from '../src/capital-gains.js';
import { planSync } from '../src/kite-plan.js';

const today = istDate();
const ago = (days) => addDays(today, -days);
const lot = (id, broker, quantity = 1) => ({ id, broker, quantity, invested: quantity * 10 });
const ids = (lots) => lots.map((l) => l.id);

/** AAA: 10 bought at 100 with Groww, then 10 at 150 with Zerodha. */
async function twoBrokers(u) {
  await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 10, invested: 1000, purchaseDate: ago(300), broker: 'Groww' });
  return (await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 10, invested: 1500, purchaseDate: ago(100), broker: 'Zerodha', merge: true })).body;
}
const sell = (u, id, more) => u.call('POST', `/api/holdings/${id}/sell`, { quantity: 4, salePrice: 160, saleDate: today, ...more });
const lotsOf = async (u, symbol = 'AAA.NS') => (await u.call('GET', '/api/holdings')).body.find((h) => h.symbol === symbol)?.lots.map((l) => [l.broker, l.quantity, l.invested, l.purchase_date]);
async function withApp(fn, options) {
  const t = await setup(options);
  try {
    await fn(await t.login('a@example.test'), t);
  } finally {
    await t.close();
  }
}

test('one queue until two brokers are named; then one each, and purchases with none apart', () => {
  const lots = [lot(1, null), lot(2, 'Groww'), lot(3, null)];
  assert.deepEqual(server.brokerGroups(lots).map((g) => [g.broker, ids(g.lots)]), [['Groww', [1, 2, 3]]]);
  const mixed = [...lots, lot(4, 'Zerodha')];
  assert.deepEqual(server.brokerGroups(mixed).map((g) => [g.broker, ids(g.lots)]), [['Groww', [2]], ['Zerodha', [4]], [null, [1, 3]]]);

  assert.deepEqual(ids(server.pickLots(lots, undefined).lots), [1, 2, 3]);
  assert.deepEqual(ids(server.pickLots(lots, 'Groww').lots), [1, 2, 3]);
  assert.deepEqual(ids(server.pickLots(lots, 'Zerodha').lots), [], 'the other shares may all be with Groww');
  assert.deepEqual(server.pickLots(mixed, undefined), { status: 'which_broker', brokers: ['Groww', 'Zerodha'] });
  assert.deepEqual(ids(server.pickLots(mixed, null).lots), [1, 3]);
});

test('broker names get one spelling', () => {
  const names = [[' groww ', []], ['KITE', []], ['my  bank', ['My Bank']], ['New One', []], ['', []], [null, []]];
  assert.deepEqual(names.map(([raw, used]) => server.canonicalBroker(raw, used)), ['Groww', 'Zerodha', 'My Bank', 'New One', null, null]);
});

test('the screens group purchases exactly as the server does', () => {
  assert.equal(client.KITE_BROKER, server.KITE_BROKER);
  const names = [null, 'Groww', 'Zerodha'];
  const sets = [[]];
  for (let size = 1; size <= 3; size++) for (let k = 0; k < 3 ** size; k++) sets.push(Array.from({ length: size }, (_, i) => lot(i, names[Math.floor(k / 3 ** i) % 3])));
  for (const lots of sets) {
    assert.deepEqual(client.brokerGroups(lots), server.brokerGroups(lots));
    for (const rows of [[null], ['Groww'], ['Upstox'], ['Groww', null], ['Groww', 'Zerodha']]) assert.deepEqual(client.replacedBy(lots, rows), server.replacedBy(lots, rows));
  }
});

test('a sale uses up the oldest purchases with its own broker, and undoing it restores them', () =>
  withApp(async (u) => {
    const h = await twoBrokers(u);
    const before = await lotsOf(u);
    assert.match((await sell(u, h.id)).body.error, /with Groww and Zerodha: choose which one/);
    assert.match((await sell(u, h.id, { broker: 'Zerodha', quantity: 11 })).body.error, /only have 10 shares with Zerodha/);
    assert.match((await sell(u, h.id, { broker: 'Upstox' })).body.error, /only have 0 shares with Upstox/);

    // Groww's shares are older, but these were sold from Zerodha: cost 4 x 150.
    const { sale } = (await sell(u, h.id, { broker: 'zerodha' })).body;
    assert.deepEqual([sale.broker, sale.costBasis, sale.realised], ['Zerodha', 600, 40]);
    assert.deepEqual(await lotsOf(u), [['Groww', 10, 1000, ago(300)], ['Zerodha', 6, 900, ago(100)]]);
    // A date before Groww's purchase was the only limit before; now it is Zerodha's that counts.
    assert.match((await sell(u, h.id, { broker: 'Zerodha', saleDate: ago(200) })).body.error, new RegExp(`before a purchase made on ${ago(100)}`));
    assert.equal((await sell(u, h.id, { broker: 'Groww', quantity: 1, saleDate: ago(200) })).status, 200);

    const gains = (await u.call('GET', `/api/capital-gains`)).body.rows.find((r) => r.saleId === sale.id);
    assert.deepEqual([gains.broker, gains.purchaseDate, gains.gain], ['Zerodha', ago(100), 40]);

    // An edit keeps the broker, or moves the sale to another one.
    const edit = (more) => u.call('PUT', `/api/sales/${sale.id}`, { quantity: 5, salePrice: 160, saleDate: today, ...more });
    const kept = (await edit()).body.sale;
    assert.deepEqual([kept.broker, kept.costBasis], ['Zerodha', 750]);
    const moved = (await u.call('PUT', `/api/sales/${kept.id}`, { quantity: 5, salePrice: 160, saleDate: today, broker: 'Groww' })).body.sale;
    assert.deepEqual([moved.broker, moved.costBasis], ['Groww', 500]);

    for (const s of (await u.call('GET', '/api/sales')).body.items) await u.call('DELETE', `/api/sales/${s.id}`);
    assert.deepEqual((await lotsOf(u)).sort(), before.sort());
  }));

test('selling everything with one broker keeps the rest; a single broker never has to be named', () =>
  withApp(async (u) => {
    const h = await twoBrokers(u);
    const out = (await sell(u, h.id, { broker: 'Groww', quantity: 10 })).body;
    assert.equal(out.closed, false);
    assert.deepEqual([out.holding.quantity, out.holding.invested, out.holding.purchase_date], [10, 1500, ago(100)]);
    assert.equal((await sell(u, h.id, { quantity: 10 })).body.closed, true, 'only Zerodha is left, so it needn\'t be said');
  }));

test('purchases can be labelled in bulk, one at a time, and only by their owner', () =>
  withApp(async (u, t) => {
    for (const [symbol, quantity] of [['AAA.NS', 3], ['BBB.NS', 5]]) await u.call('POST', '/api/holdings', { symbol, quantity, invested: 100, purchaseDate: ago(20) });
    const [aaa, bbb] = (await u.call('GET', '/api/holdings')).body;
    const other = await t.login('b@example.test');
    const groups = [{ broker: 'My Bank', lotIds: [aaa.lots[0].id] }, { broker: 'groww', lotIds: [bbb.lots[0].id] }];
    assert.deepEqual((await other.call('PUT', '/api/brokers/lots', { groups })).body, { count: 0 });
    assert.deepEqual((await lotsOf(u))[0][0], null);
    assert.deepEqual((await u.call('PUT', '/api/brokers/lots', { groups })).body, { count: 2 });
    assert.equal((await lotsOf(u, 'BBB.NS'))[0][0], 'Groww');
    const names = (await u.call('GET', '/api/brokers')).body;
    assert.deepEqual([names.used, names.common.includes('Groww'), names.hints, names.mixed], [['Groww', 'My Bank'], false, {}, {}]);
    assert.deepEqual((await other.call('GET', '/api/brokers')).body.used, []);

    // Editing a purchase without mentioning the broker keeps it; null clears it.
    const put = (path, body) => u.call('PUT', path, { quantity: 4, invested: 120, ...body });
    await put(`/api/holdings/${aaa.id}`, {});
    assert.deepEqual(await lotsOf(u), [['My Bank', 4, 120, ago(20)]]);
    const [now] = (await u.call('GET', '/api/holdings')).body;
    await put(`/api/holdings/${aaa.id}/lots/${now.lots[0].id}`, { broker: null });
    assert.deepEqual(await lotsOf(u), [[null, 4, 120, ago(20)]]);
    assert.equal((await put(`/api/holdings/${aaa.id}`, { broker: 'x'.repeat(41) })).status, 400);
  }));

test('an import only replaces what is held with its own broker', () =>
  withApp(async (u) => {
    await twoBrokers(u);
    const load = (items) => u.call('POST', '/api/holdings/import', { items });
    const row = { symbol: 'AAA.NS', quantity: 12, invested: 1300 };
    assert.match((await load([row])).body.errors[0].error, /with Groww and Zerodha: choose which one/);
    assert.equal((await load([{ ...row, broker: 'Groww' }])).body.updated, 1);
    assert.deepEqual(await lotsOf(u), [['Groww', 12, 1300, ago(300)], ['Zerodha', 10, 1500, ago(100)]], 'and a blank date keeps the earliest');
    await load([{ ...row, quantity: 1, invested: 90, broker: 'Upstox' }]);
    assert.deepEqual((await lotsOf(u)).map((l) => l.slice(0, 2)), [['Groww', 12], ['Zerodha', 10], ['Upstox', 1]]);
    const twice = await load([{ ...row, broker: 'Groww' }, { ...row, broker: 'groww' }]);
    assert.match(twice.body.errors[0].error, /more than once in the file for Groww/);
  }));

test('the export has a row per broker, and importing it into an empty portfolio brings them all back', () =>
  withApp(async (u, t) => {
    const csvOf = async (who) => (await fetch(`${t.base}/api/holdings/export`, { headers: { cookie: who.session.cookie } })).text();
    await u.call('POST', '/api/holdings', { symbol: 'BBB.NS', quantity: 2, invested: 90, purchaseDate: ago(9) });
    assert.doesNotMatch(await csvOf(u), /Broker/, 'no column until a broker is set');
    await twoBrokers(u);
    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 1, invested: 120, purchaseDate: ago(5), merge: true });
    const csv = await csvOf(u);
    assert.deepEqual(csv.trim().split('\r\n').map((l) => l.split(',').filter((_, i) => i !== 1).join()), [
      'Symbol,Quantity,Invested,Purchase Price,Purchase Date,Broker',
      `AAA.NS,10,1000,100,${ago(300)},Groww`,
      `AAA.NS,10,1500,150,${ago(100)},Zerodha`,
      `AAA.NS,1,120,120,${ago(5)},`,
      `BBB.NS,2,90,45,${ago(9)},`,
    ]);
    const saved = await lotsOf(u);
    for (const who of [await t.login('b@example.test'), u]) {
      const p = await fetch(`${t.base}/api/holdings/import/preview`, { method: 'POST', body: csv, headers: { cookie: who.session.cookie, 'x-csrf-token': who.session.csrfToken, 'content-type': 'application/octet-stream' } });
      const { items } = await p.json();
      assert.equal(items.length, 4);
      const pick = items.map(({ symbol, quantity, invested, purchaseDate, broker }) => ({ symbol, quantity, invested, purchaseDate, broker }));
      assert.deepEqual((await who.call('POST', '/api/holdings/import', { items: pick })).body.errors, []);
      assert.deepEqual(await lotsOf(who), saved);
    }
  }));

test('tax ideas follow each broker\'s own queue', () => {
  const holdings = [{ symbol: 'AAA.NS', name: 'A', lots: [
    { quantity: 10, invested: 3000, purchase_date: '2024-01-10', broker: 'Groww' },
    { quantity: 10, invested: 1000, purchase_date: '2024-02-10', broker: 'Zerodha' },
  ] }];
  const ideas = (hs) => harvesting({ realised: [], lots: openPositions({ holdings: hs, latestBySymbol: new Map([['AAA.NS', 200]]), today: '2026-12-24' }).lots, fy: 2026, today: '2026-12-24' });
  const h = ideas(holdings);
  assert.deepEqual(h.losses.map((l) => [l.broker, l.split, l.quantity, l.loss]), [['Groww', true, 10, -1000]]);
  assert.deepEqual(h.exemption.picks.map((p) => [p.broker, p.split, p.quantity, p.gain]), [['Zerodha', true, 10, 1000]]);
  // As one queue the loss comes first and hides the gain, and together they break even.
  const one = ideas([{ ...holdings[0], lots: holdings[0].lots.map((l) => ({ ...l, broker: null })) }]);
  assert.deepEqual([one.losses.length, one.exemption.picks.length], [0, 0]);
});

test('Kite is only compared with purchases that may be in it', () => {
  const held = (lots) => ({ symbol: 'AAA.NS', name: 'A', quantity: lots.reduce((s, l) => s + l.quantity, 0), lots: lots.map((l) => ({ purchase_date: ago(50), ...l })) });
  const plan = (lots, more = {}) => planSync({ snapshot: { holdings: [{ symbol: 'AAA.NS', name: 'A', quantity: 7, used: 0, avgPrice: 10, lastPrice: 10 }], trades: [] }, holdings: [held(lots)], ...more });
  const none = plan([lot(1, 'Groww', 4), lot(2, 'Zerodha', 5), lot(3, null, 2)]);
  assert.deepEqual(none.items, []);
  assert.equal(none.held.get('AAA.NS'), 11, 'the guard against changes counts every share');
  const missing = plan([lot(1, 'Groww', 4), lot(2, 'Zerodha', 5)]).items[0];
  assert.deepEqual([missing.type, missing.quantity, missing.estimate], ['missing', 2, 20]);
});

test('hints: shares not in Kite are the purchases that add up to them, if only one set does', () => {
  const hint = (lots, away, settled = []) => Object.fromEntries(server.brokerHints({ holdings: [{ symbol: 'A', lots }], offsets: new Map([['A', away]]), settled: new Set(settled) }));
  assert.deepEqual(hint([lot(1, null, 3), lot(2, null, 6)], 3), { 1: 'elsewhere', 2: 'kite' });
  assert.deepEqual(hint([lot(1, null, 3), lot(2, null, 3)], 3), {}, 'either could be');
  assert.deepEqual(hint([lot(1, null, 5), lot(2, null, 6)], 3), {}, 'none fits');
  assert.deepEqual(hint([lot(1, null, 3), lot(2, 'Zerodha', 6)], 3), { 1: 'elsewhere' });
  assert.deepEqual(hint([lot(1, null, 3)], 0), {}, 'nothing is known without a sync');
  assert.deepEqual(hint([lot(1, null, 3)], 0, ['A']), { 1: 'kite' });
  assert.deepEqual([[3, null], [9, null], [0, null], [3, 'Groww']].map(([away, broker]) => server.needsBrokers([lot(1, broker, 3), lot(2, 'Zerodha', 6)], away)), [true, false, false, false]);
});
