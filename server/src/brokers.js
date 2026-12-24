/**
 * Which broker each purchase is with. India's tax rules match a sale to the oldest shares in the same demat account
 * (CBDT circular 768 of 1998), so a stock held with two brokers has two separate queues, not one.
 *
 * A purchase's broker is optional. While a stock's purchases name at most one broker they are all one queue, so people
 * with a single broker never have to set it. Once two are named, each has its own queue, and purchases with no broker
 * are kept apart from both until one is set.
 */

/** Kite is Zerodha's app, so what a Kite sync finds is with this broker. */
export const KITE_BROKER = 'Zerodha';
/** Whether a purchase or sale is compared with what is in Kite: not once it is known to be with another broker. */
export const inKiteCompare = (x) => !x.broker || x.broker === KITE_BROKER;

/** Offered as you type. Any other name works too. */
export const COMMON_BROKERS = [
  KITE_BROKER, 'Groww', 'Upstox', 'Angel One', 'Dhan', 'ICICI Direct', 'HDFC Securities', 'Kotak Securities', 'SBI Securities',
  'Axis Direct', 'Motilal Oswal', 'Sharekhan', '5paisa', 'Fyers', 'Paytm Money', 'INDmoney',
];
const ALSO_KNOWN = new Map([['kite', KITE_BROKER], ['zerodha kite', KITE_BROKER], ['angel', 'Angel One'], ['angelone', 'Angel One'], ['icicidirect', 'ICICI Direct']]);

export const MAX_BROKER = 40;

/** One spelling per broker: "groww " is Groww, and a name the user has used before keeps its spelling. '' is null. */
export function canonicalBroker(raw, used = []) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return null;
  const key = name.toLowerCase();
  return [...used, ...COMMON_BROKERS].find((b) => b.toLowerCase() === key) ?? ALSO_KNOWN.get(key) ?? name;
}

export const knownBrokers = (lots) => [...new Set(lots.map((l) => l.broker).filter(Boolean))];

/** A stock's purchases as the queues sales are taken from: [{broker, lots}], each keeping the order given. */
export function brokerGroups(lots) {
  if (!lots.length) return [];
  const known = knownBrokers(lots);
  if (known.length <= 1) return [{ broker: known[0] ?? null, lots }];
  const unset = lots.filter((l) => !l.broker);
  return [...known.map((broker) => ({ broker, lots: lots.filter((l) => l.broker === broker) })), ...(unset.length ? [{ broker: null, lots: unset }] : [])];
}

/**
 * The purchases a sale from `broker` may use. broker: a name, null for "no broker set", or undefined when it wasn't said.
 * Returns {status: 'ok', broker, lots, separate} (separate: the stock is with other brokers too, whose shares are left
 * alone), or {status: 'which_broker', brokers} when it has to be said.
 */
export function pickLots(lots, broker) {
  const known = knownBrokers(lots);
  if (broker === undefined) {
    if (known.length > 1) return { status: 'which_broker', brokers: known };
    return { status: 'ok', broker: known[0] ?? null, lots, separate: false };
  }
  const separate = new Set(broker ? [...known, broker] : known).size > 1;
  return { status: 'ok', broker, lots: separate ? lots.filter((l) => (l.broker ?? null) === broker) : lots, separate };
}

/**
 * The purchases a statement's rows for one stock take the place of. brokers: each row's broker, null when it isn't said.
 * While no purchase has a broker the rows replace all of them, as they do with a single broker. Otherwise each row
 * replaces only its own broker's. Returns {status: 'ok', lots} or {status: 'which_broker', brokers}.
 */
export function replacedBy(lots, brokers) {
  const known = knownBrokers(lots);
  const unsaid = brokers.length === 1 && !brokers[0];
  if (unsaid && known.length > 1) return { status: 'which_broker', brokers: known };
  if (unsaid || !known.length || new Set([...known, ...brokers.filter(Boolean)]).size === 1) return { status: 'ok', lots };
  return { status: 'ok', lots: lots.filter((l) => brokers.includes(l.broker ?? null)) };
}

const sum = (lots) => lots.reduce((s, l) => s + l.quantity, 0);
const EPS = 0.0001;
/**
 * Whether a stock is known to be partly in Kite and partly elsewhere (`offset` shares), while some purchases don't say
 * which. A sale would then use up whichever is oldest, so the brokers have to be set first.
 */
export const needsBrokers = (lots, offset) => offset > EPS && offset < sum(lots) - EPS && lots.some((l) => !l.broker);

/** Combinations are tried for up to this many purchases of one stock. */
const MAX_COMBINED = 12;

/**
 * For purchases with no broker, what the Kite sync suggests: Map(lot id -> 'kite' | 'elsewhere'). Only a starting point
 * for the user to check. holdings: one portfolio's; offsets: symbol -> shares marked as not in Kite; settled: symbols
 * whose quantity agrees with what Kite just returned.
 *
 * When only some shares are in Kite, the purchases that add up to the rest are the ones elsewhere, but only if exactly
 * one combination does.
 */
export function brokerHints({ holdings, offsets, settled }) {
  const hints = new Map();
  for (const h of holdings) {
    const unset = h.lots.filter((l) => !l.broker);
    const away = Math.max(0, offsets.get(h.symbol) ?? 0);
    if (!unset.length || (away < EPS && !settled.has(h.symbol))) continue;
    const mark = (elsewhere) => unset.forEach((l) => hints.set(l.id, elsewhere.includes(l) ? 'elsewhere' : 'kite'));
    if (away < EPS) mark([]);
    else if (Math.abs(sum(unset) - away) < EPS) mark(unset);
    else if (unset.length <= MAX_COMBINED && away < sum(unset)) {
      const fits = [];
      for (let mask = 1; mask < 2 ** unset.length - 1 && fits.length < 2; mask++) {
        const some = unset.filter((_, i) => mask & (1 << i));
        if (Math.abs(sum(some) - away) < EPS) fits.push(some);
      }
      if (fits.length === 1) mark(fits[0]);
    }
  }
  return hints;
}

/** Why a sale or an import can't use the purchases it asked for, in words. `out` is the store's refusal. */
export function brokerProblem(out) {
  if (out.status === 'set_brokers') return 'some of these shares are held elsewhere: set the broker of each purchase first, so the right ones are used';
  if (out.status === 'which_broker') return `you hold this with ${out.brokers.join(' and ')}: choose which one`;
  if (out.status === 'too_many' && out.separate) {
    const where = out.broker ? `with ${out.broker}` : 'with no broker set';
    return `you only have ${out.held} shares ${where}${out.broker && out.unset ? ` (${out.unset} more have no broker set, so set it on those first)` : ''}`;
  }
  return null;
}
