import { createHash } from 'node:crypto';
import { z } from 'zod';
import { istDate, isRealDate } from './dates.js';

/**
 * Zerodha's Kite Connect API (https://kite.trade/docs/connect/v3/), used only to read. A sync signs in, reads the day's
 * trades and the holdings, and signs out again. Kite has no read-only access tokens, so the token is held in memory for
 * those few seconds and never stored, logged or returned.
 */
const LOGIN_URL = 'https://kite.zerodha.com/connect/login';
const API_URL = 'https://api.kite.trade';
const TIMEOUT_MS = 15_000;

/** `code` is what the app tells the user: 'expired' (sign in again) or 'failed'. */
export class KiteError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const num = z.coerce.number().finite().catch(0);
const text = z.string().catch('');
const holdingSchema = z.object({
  tradingsymbol: z.string().min(1).max(60),
  exchange: text,
  isin: text,
  quantity: num,
  t1_quantity: num,
  used_quantity: num,
  collateral_quantity: num,
  average_price: num,
  last_price: num,
  mtf: z.object({ quantity: num, used_quantity: num, average_price: num }).nullish().catch(null),
});
const tradeSchema = z.object({
  trade_id: z.coerce.string().min(1).max(60),
  order_id: z.coerce.string().min(1).max(60),
  exchange: text,
  tradingsymbol: z.string().min(1).max(60),
  transaction_type: z.enum(['BUY', 'SELL']),
  average_price: z.coerce.number().finite().positive(),
  quantity: z.coerce.number().finite().positive(),
  fill_timestamp: z.string().nullish().catch(null),
  exchange_timestamp: z.string().nullish().catch(null),
});

/** Bought to keep: normal delivery, and delivery on margin. Intraday (MIS) and derivatives (NRML) aren't holdings. */
const DELIVERY = new Set(['CNC', 'MTF']);
const EXCHANGES = new Set(['NSE', 'BSE']);

/**
 * Kite's holdings and trades as the few fields a sync needs: shares per stock and the day's delivery trades.
 *
 * `quantity` is everything held apart from the day's purchases: settled (Kite already takes off what was sold today),
 * bought the day before and not settled yet, pledged, and on margin. `used` is how many were sold from these today.
 */
export function readKite({ holdings, trades }, now = Date.now()) {
  const list = (schema, rows, what) => {
    if (!Array.isArray(rows)) throw new KiteError('failed', `Kite sent no list of ${what}`);
    return rows.map((r) => {
      const p = schema.safeParse(r);
      // Skipping a row that can't be read would look like missing shares, so stop instead.
      if (!p.success) throw new KiteError('failed', `Kite sent ${what} in a form this app can't read`);
      return p.data;
    });
  };
  const today = istDate(now);
  return {
    holdings: list(holdingSchema, holdings, 'holdings')
      .map((h) => {
        const own = h.quantity + h.t1_quantity + h.collateral_quantity;
        const margin = h.mtf?.quantity ?? 0;
        const used = h.used_quantity + (h.mtf?.used_quantity ?? 0);
        const cost = own * h.average_price + margin * (h.mtf?.average_price ?? 0);
        const quantity = own + margin;
        return {
          ticker: h.tradingsymbol,
          exchange: h.exchange,
          isin: h.isin,
          quantity,
          used,
          avgPrice: quantity > 0 ? cost / quantity : h.average_price,
          lastPrice: h.last_price,
        };
      })
      .filter((h) => h.quantity > 0 || h.used > 0),
    trades: list(tradeSchema, Array.isArray(trades) ? trades.filter((t) => DELIVERY.has(t?.product) && EXCHANGES.has(t?.exchange)) : trades, 'trades')
      .map((t) => {
        // "2026-12-24 10:15:03", already in Indian time.
        const stamp = (t.fill_timestamp || t.exchange_timestamp || '').slice(0, 10);
        const date = isRealDate(stamp) && stamp <= today ? stamp : today;
        return {
          key: `${date}:${t.exchange}:${t.trade_id}`,
          orderId: t.order_id,
          ticker: t.tradingsymbol,
          exchange: t.exchange,
          side: t.transaction_type === 'BUY' ? 'buy' : 'sell',
          quantity: t.quantity,
          price: t.average_price,
          date,
        };
      }),
  };
}

export function createKite(config, { fetch: doFetch = globalThis.fetch } = {}) {
  const { apiKey, apiSecret, users } = config.kite;

  async function call(method, path, { token, form } = {}) {
    let res;
    try {
      res = await doFetch(`${API_URL}${path}`, {
        method,
        headers: { 'X-Kite-Version': '3', ...(token ? { authorization: `token ${apiKey}:${token}` } : {}) },
        ...(form ? { body: new URLSearchParams(form) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new KiteError('failed', 'Kite could not be reached');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.status !== 'success') {
      // Kite's own message can name the account or token, so only its kind is kept.
      const kind = String(body?.error_type ?? '').replace(/[^A-Za-z]/g, '').slice(0, 40);
      throw new KiteError(res.status === 403 ? 'expired' : 'failed', `Kite answered ${res.status} ${kind}`.trim());
    }
    return body.data;
  }

  return {
    enabled: config.kite.enabled,
    /** Whether this user may sync (see KITE_USERS). */
    allows: (user) => config.kite.enabled && (!users.length || users.includes(user.email.toLowerCase())),
    /** Kite's sign-in page. It returns to the app's registered redirect URL with a request_token and our `state`. */
    loginUrl(state) {
      const q = new URLSearchParams({ v: '3', api_key: apiKey, redirect_params: new URLSearchParams({ state }).toString() });
      return `${LOGIN_URL}?${q}`;
    },
    /** Exchange the one-time request token, read the holdings and the day's trades, and sign out whatever happens. */
    async read(requestToken) {
      const checksum = createHash('sha256').update(`${apiKey}${requestToken}${apiSecret}`).digest('hex');
      const session = await call('POST', '/session/token', { form: { api_key: apiKey, request_token: requestToken, checksum } });
      const token = session?.access_token;
      if (!token) throw new KiteError('failed', 'Kite sent no access token');
      try {
        const [holdings, trades] = await Promise.all([call('GET', '/portfolio/holdings', { token }), call('GET', '/trades', { token })]);
        return readKite({ holdings, trades });
      } finally {
        await call('DELETE', `/session/token?${new URLSearchParams({ api_key: apiKey, access_token: token })}`, { token }).catch(() => {
          console.error(JSON.stringify({ level: 'error', msg: 'kite sign-out failed' }));
        });
      }
    },
  };
}
