/**
 * Which purchases a sale or an import uses when a stock is with more than one broker. The server decides; this lets the
 * screens show it before anything is saved. The same rules are in server/src/brokers.js, and a server test compares them.
 */

/** Kite is Zerodha's app, so what a Kite sync finds is with this broker. */
export const KITE_BROKER = 'Zerodha';

export const knownBrokers = (lots) => [...new Set(lots.map((l) => l.broker).filter(Boolean))];

/** A stock's purchases as the queues sales are taken from: one while they name at most one broker, else one per broker. */
export function brokerGroups(lots) {
  if (!lots.length) return [];
  const known = knownBrokers(lots);
  if (known.length <= 1) return [{ broker: known[0] ?? null, lots }];
  const unset = lots.filter((l) => !l.broker);
  return [...known.map((broker) => ({ broker, lots: lots.filter((l) => l.broker === broker) })), ...(unset.length ? [{ broker: null, lots: unset }] : [])];
}

/** The purchases a statement's rows for one stock take the place of. brokers: each row's broker, null when not said. */
export function replacedBy(lots, brokers) {
  const known = knownBrokers(lots);
  const unsaid = brokers.length === 1 && !brokers[0];
  if (unsaid && known.length > 1) return { status: 'which_broker', brokers: known };
  if (unsaid || !known.length || new Set([...known, ...brokers.filter(Boolean)]).size === 1) return { status: 'ok', lots };
  return { status: 'ok', lots: lots.filter((l) => brokers.includes(l.broker ?? null)) };
}

/** Purchases per broker as they are marked, those with none last: [{broker, lots, quantity, invested}]. */
export const byBroker = (lots) =>
  [...knownBrokers(lots).sort((a, b) => a.localeCompare(b)), null]
    .map((broker) => ({ broker, lots: lots.filter((l) => (l.broker ?? null) === broker) }))
    .filter((g) => g.lots.length)
    .map((g) => ({
      ...g,
      quantity: Math.round(g.lots.reduce((s, l) => s + l.quantity, 0) * 1e4) / 1e4,
      invested: g.lots.reduce((s, l) => s + l.invested, 0),
    }));
