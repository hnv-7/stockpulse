import { istDate, istDayStart, marketStatus } from './dates.js';
import { BENCHMARK } from './benchmark.js';
import { resolveSymbols } from './import-mapping.js';
import { isFund } from './mf.js';
import { planSync } from './kite-plan.js';
import { brokerHints, brokerProblem, needsBrokers } from './brokers.js';

const log = (level, msg, extra = {}) => console.log(JSON.stringify({ level, msg, ...extra }));

/** What Kite returned can be reviewed for this long; after that the figures are too old to compare. */
export const SNAPSHOT_MS = 24 * 3600 * 1000;
const CLOSE_MS = (15 * 60 + 30) * 60_000;
/** "INFY" for INFY.NS, INFY.BO and Kite's INFY-BE. */
const tickerOf = (s) => s.toUpperCase().replace(/\.(NS|BO)$/, '').replace(/-(EQ|BE|BZ|SM|ST|T0|X1|XT|IL)$/, '');

/** The Kite sync: fetch, compare with a portfolio, save what the user confirms, and the after-close reminder. */
export function createKiteSync({ store, tracker, config, notifier, lookups, kite }) {
  /** Give Kite's rows the symbols this app uses: the one already held for that ticker, else looked up. */
  async function matchSymbols(userId, { holdings, trades }) {
    const known = new Map((await store.listHoldings(userId)).map((h) => [tickerOf(h.symbol), h]));
    const wanted = new Map();
    for (const r of [...holdings, ...trades]) {
      const t = tickerOf(r.ticker);
      // Prefer the row that has an ISIN (holdings do), which helps when the ticker alone isn't found.
      if (!known.has(t) && !wanted.has(t)) wanted.set(t, { symbolRaw: r.ticker, isin: r.isin ?? '', exchange: r.exchange, name: '' });
    }
    const tickers = [...wanted.keys()];
    const found = await resolveSymbols([...wanted.values()], { lookupQuote: lookups.quote, search: lookups.search });
    const matched = new Map([...known].map(([t, h]) => [t, { symbol: h.symbol, name: h.name }]));
    const unmatched = [];
    found.forEach((m, i) => {
      if (m.error) unmatched.push({ ticker: tickers[i] });
      else matched.set(tickers[i], { symbol: m.symbol, name: m.name || tickers[i] });
    });
    const use = (rows) => rows.filter((r) => matched.has(tickerOf(r.ticker))).map((r) => ({ ...r, ...matched.get(tickerOf(r.ticker)) }));
    return { holdings: use(holdings), trades: use(trades), unmatched };
  }

  async function plan(userId, link) {
    const portfolioId = link.portfolioId ?? (await store.defaultPortfolioId(userId));
    const { snapshot } = link;
    const [holdings, sales, saved, offsets, splits] = await Promise.all([
      store.listHoldings(userId, portfolioId),
      store.listSales(userId, 200, portfolioId, 'stocks'),
      store.savedKiteTrades(userId, snapshot.trades.map((t) => t.key)),
      store.kiteOffsets(userId, portfolioId),
      store.pendingSplits(userId),
    ]);
    const splitPending = new Set(splits.map((s) => s.symbol));
    return { portfolioId, holdings, offsets, ...planSync({ snapshot, holdings, sales, saved, offsets, splitPending }) };
  }

  /** The user's Kite row, without a snapshot that is too old. */
  async function linkOf(userId, now) {
    const link = await store.getKiteLink(userId);
    if (link?.snapshot && now - link.snapshotAt > SNAPSHOT_MS) {
      await store.clearKiteSnapshot(userId);
      return { ...link, snapshot: null, snapshotAt: null };
    }
    return link;
  }

  /** Why a change wasn't saved, in words. */
  const reason = (out) =>
    brokerProblem(out) ??
    ({
      done: 'already saved',
      changed: 'your holding changed meanwhile, so check it again',
      cap: `you can track up to ${config.maxHoldingsPerUser} stocks`,
      missing: 'you don\'t hold this stock in this portfolio',
      too_many: `you only hold ${out.held} shares`,
      before_purchase: `the sale date is before a purchase made on ${out.date} (shares are sold oldest first)`,
    })[out.status] ?? 'could not be saved';

  /** A stock new to the portfolio needs its price now, and its past closes if nobody else holds it. */
  async function prepareNew(symbol) {
    const quote = await lookups.quote(symbol).catch(() => null);
    if (quote) await store.saveSnapshots([{ symbol, ts: Date.now(), price: quote.price }]);
    await tracker.backfill(symbol).catch(() => 0);
  }

  return {
    /** Read Kite with a fresh request token and keep the result for the user to review. */
    async fetch(userId, requestToken, now = Date.now()) {
      const snapshot = await matchSymbols(userId, await kite.read(requestToken));
      await store.saveKiteSnapshot(userId, snapshot, now);
      log('info', 'kite synced', { holdings: snapshot.holdings.length, trades: snapshot.trades.length, unmatched: snapshot.unmatched.length });
    },

    /** The state the app shows: when it last synced, settings, and what there is to review. */
    async state(userId, now = Date.now()) {
      const link = await linkOf(userId, now);
      if (!link) return { connected: false, syncedAt: null, review: null };
      const base = { connected: true, syncedAt: link.syncedAt, remind: link.remind };
      if (!link.snapshot) return { ...base, review: null };
      const { portfolioId, items } = await plan(userId, link);
      return {
        ...base,
        review: {
          takenAt: link.snapshotAt,
          portfolioId,
          // The trade keys and offsets are the server's business.
          items: items.map(({ tradeKeys, offset, ...i }) => i), // eslint-disable-line no-unused-vars
          unmatched: link.snapshot.unmatched.map((u) => u.ticker),
        },
      };
    },

    /**
     * Save the items the user ticked. Quantities and prices of the day's orders come from Kite's figures, not from the
     * request; for older differences the user supplies what Kite doesn't say (the date, and the cost or sale price).
     * Returns {bought, sold, errors: [{symbol, error}]}, or null when Kite was synced again since `takenAt`.
     */
    async apply(userId, takenAt, chosen, now = Date.now()) {
      const link = await linkOf(userId, now);
      if (!link?.snapshot || link.snapshotAt !== takenAt) return null;
      const { portfolioId, items, held } = await plan(userId, link);
      const byId = new Map(items.map((i) => [i.id, i]));
      // Sales use up the oldest purchases first, so older purchases go in before newer ones, and sales last.
      const order = { missing: 0, buy: 1, sell: 2, extra: 3 };
      const picks = chosen
        .map((c) => ({ ...c, item: byId.get(c.id) }))
        .filter((c) => c.item && c.item.type in order)
        .sort((a, b) => order[a.item.type] - order[b.item.type] || a.item.date?.localeCompare(b.item.date ?? '') || 0);

      const errors = chosen.filter((c) => !byId.has(c.id)).map(() => ({ symbol: null, error: 'one change was already saved or no longer applies' }));
      const fresh = new Set();
      let bought = 0;
      let sold = 0;
      for (const c of picks) {
        const { item } = c;
        const buying = item.type === 'missing' || item.type === 'buy';
        const older = item.type === 'missing' || item.type === 'extra';
        const quantity = older ? Math.min(c.quantity ?? item.quantity, item.quantity) : item.quantity;
        const invalid = older && (!c.date ? 'choose the date' : buying ? !c.invested && 'enter what you paid' : !c.price && 'enter the sale price');
        if (invalid) {
          errors.push({ symbol: item.symbol, error: invalid });
          continue;
        }
        const out = await store.saveKiteChange(
          userId,
          portfolioId,
          {
            type: buying ? 'buy' : 'sell',
            symbol: item.symbol,
            name: item.name,
            quantity,
            date: older ? c.date : item.date,
            ...(buying ? { invested: older ? c.invested : item.value } : { price: older ? c.price : item.price, charges: c.charges ?? 0 }),
            // An order is guarded by its trades. The rest is a difference in shares, so those must be as they were shown.
            ...(older ? { expectHeld: held.get(item.symbol) } : { tradeKeys: item.tradeKeys }),
          },
          { maxHoldings: config.maxHoldingsPerUser },
        );
        if (out.status !== 'ok') {
          errors.push({ symbol: item.symbol, error: reason(out) });
          continue;
        }
        held.set(item.symbol, Math.round((held.get(item.symbol) + (buying ? quantity : -quantity)) * 1e4) / 1e4);
        if (buying) bought++;
        else sold++;
        if (out.isNew) fresh.add(item.symbol);
      }
      await Promise.all([...fresh].map(prepareNew));
      return { bought, sold, errors };
    },

    /** Leave the differences shown for these stocks out from now on (e.g. they are with another broker). */
    async leaveOut(userId, takenAt, symbols, now = Date.now()) {
      const link = await linkOf(userId, now);
      if (!link?.snapshot || link.snapshotAt !== takenAt) return null;
      const { portfolioId, items } = await plan(userId, link);
      const chosen = items.filter((i) => (i.type === 'missing' || i.type === 'extra') && symbols.includes(i.symbol));
      for (const i of chosen) await store.setKiteOffset(userId, portfolioId, i.symbol, i.offset);
      return chosen.length;
    },

    /**
     * What the sync says about purchases with no broker, for the user to check: {hints: {lot id: 'kite' | 'elsewhere'},
     * mixed: {holding id: shares held elsewhere}}. Stocks with a difference still to review have no hints. mixed: see needsBrokers.
     */
    async brokerHints(userId, now = Date.now()) {
      const link = await linkOf(userId, now);
      if (!link) return { hints: {}, mixed: {} };
      const answer = (holdings, offsets, args) => ({
        hints: Object.fromEntries(brokerHints({ holdings, offsets, settled: new Set(), ...args })),
        mixed: Object.fromEntries(holdings.map((h) => [h.id, offsets.get(h.symbol) ?? 0, h.lots]).filter(([, away, lots]) => needsBrokers(lots, away))),
      });
      if (link.snapshot) {
        const { holdings, offsets, items } = await plan(userId, link);
        const open = new Set(items.filter((i) => ['missing', 'extra', 'split'].includes(i.type)).map((i) => i.symbol));
        const checked = holdings.filter((h) => !isFund(h.symbol) && !open.has(h.symbol));
        const { hints } = answer(checked, offsets, { settled: new Set(checked.map((h) => h.symbol)) });
        return { ...answer(holdings, offsets), hints };
      }
      const portfolioId = link.portfolioId ?? (await store.defaultPortfolioId(userId));
      const [holdings, offsets] = await Promise.all([store.listHoldings(userId, portfolioId), store.kiteOffsets(userId, portfolioId)]);
      return answer(holdings, offsets);
    },

    /**
     * After the close on a trading day, remind people who use the sync that Kite only lists trades until the day ends.
     * By Telegram, once a day, and not to anyone who has synced since the close. Returns {users, sent}.
     */
    async remindAll(now = Date.now()) {
      await store.pruneKiteSnapshots(now - SNAPSHOT_MS);
      if (!kite.enabled || !notifier.telegramEnabled) return { users: 0, sent: 0 };
      const today = istDate(now);
      const lastSession = (await store.seriesBounds(BENCHMARK.symbol))?.last;
      if (marketStatus(lastSession, now).closedToday) return { users: 0, sent: 0 };
      const users = (await store.listKiteReminders(today, istDayStart(today) + CLOSE_MS)).filter((u) => kite.allows(u));
      let sent = 0;
      for (const u of users) {
        const r = await notifier.sendTelegram(
          u.telegramChatId,
          'The market has closed. If you bought or sold today, sync Kite so Stock Beat has it. Kite only lists the day\'s trades until tomorrow morning.\n\n' +
            `${config.baseUrl}/api/kite/login\n\nYou can turn this reminder off under Account.`,
        );
        if (r?.blocked) await store.unlinkTelegramChat(u.telegramChatId);
        if (r?.ok) sent++;
        await store.markKiteReminded(u.id, today);
      }
      log('info', 'kite reminders sent', { users: users.length, sent });
      return { users: users.length, sent };
    },
  };
}
