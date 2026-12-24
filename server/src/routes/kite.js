import { randomBytes } from 'node:crypto';
import express from 'express';
import { cookie, clearCookie, parseCookies, safeEqual, sha256 } from '../auth.js';
import { HttpError, parse } from '../http.js';
import { kiteApplySchema, kiteLeaveOutSchema, kiteSettingsSchema } from '../schemas.js';

const KITE_COOKIE = 'sp_kite';
/** How long signing in to Kite may take. */
const LOGIN_SEC = 15 * 60;
const STALE = 'Kite was synced again since. Check the new list and save again.';

/**
 * Signing in to Kite: /kite/login sends the browser to Kite, which returns it to /kite/callback (the redirect URL
 * registered with the Kite Connect app). Both are opened by the browser rather than called by the app, so they answer
 * with redirects, and they come before the routes that insist on a session.
 */
export function kiteLoginRoutes(api, { config, limiter, kite, kiteSync }) {
  const secure = config.secureCookies;
  const back = (res, outcome) => res.redirect(302, `/?kite=${outcome}#/holdings`);
  const kiteLimiter = limiter('kite', 15 * 60_000, 30);

  api.get('/kite/login', kiteLimiter, (req, res) => {
    // From the Telegram reminder the browser may be signed out: show the sign-in page.
    if (!req.session) return res.redirect(302, '/#/holdings');
    if (!kite.allows(req.session.user)) return back(res, 'unavailable');
    const state = randomBytes(24).toString('base64url');
    res.append('Set-Cookie', cookie(KITE_COOKIE, state, { secure, maxAgeSec: LOGIN_SEC }));
    res.redirect(302, kite.loginUrl(state));
  });

  api.get('/kite/callback', kiteLimiter, async (req, res) => {
    const saved = parseCookies(req.headers.cookie)[KITE_COOKIE];
    res.append('Set-Cookie', clearCookie(KITE_COOKIE, secure));
    if (!req.session) return res.redirect(302, '/#/holdings');
    if (!kite.allows(req.session.user)) return back(res, 'unavailable');
    const { state, status, request_token: token } = req.query;
    // The answer must belong to a sync this browser started, or a link could load someone else's Kite account here.
    if (!saved || typeof state !== 'string' || !safeEqual(sha256(state), sha256(saved))) return back(res, 'expired');
    if (status !== 'success' || typeof token !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(token)) return back(res, 'cancelled');
    try {
      await kiteSync.fetch(req.session.user.id, token);
      back(res, 'done');
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', msg: 'kite sync failed', error: e?.message }));
      back(res, e?.code === 'expired' ? 'expired' : 'failed');
    }
  });
}

/** Reviewing and saving what a sync found. Needs a session. */
export function kiteRoutes(api, { store, limiter, kite, kiteSync }) {
  const allowed = (req, _res, next) => next(kite.allows(req.session.user) ? undefined : new HttpError(404, 'Kite sync is not set up'));
  const save = limiter('kite-save', 60_000, 20);

  api.get('/kite', allowed, async (req, res) => res.json(await kiteSync.state(req.session.user.id)));

  api.post('/kite/apply', allowed, save, express.json({ limit: '50kb' }), async (req, res) => {
    const { takenAt, items } = parse(kiteApplySchema, req.body);
    const out = await kiteSync.apply(req.session.user.id, takenAt, items);
    if (!out) throw new HttpError(409, STALE);
    res.json(out);
  });

  api.post('/kite/leave-out', allowed, save, async (req, res) => {
    const { takenAt, symbols } = parse(kiteLeaveOutSchema, req.body);
    const count = await kiteSync.leaveOut(req.session.user.id, takenAt, symbols);
    if (count == null) throw new HttpError(409, STALE);
    res.json({ count });
  });

  api.put('/kite/settings', allowed, async (req, res) => {
    const userId = req.session.user.id;
    const s = parse(kiteSettingsSchema, req.body);
    if (s.portfolioId != null && !(await store.ownsPortfolio(userId, s.portfolioId))) throw new HttpError(404, 'portfolio not found');
    await store.updateKiteLink(userId, s);
    res.json(await kiteSync.state(userId));
  });

  // Finished reviewing: what Kite returned isn't needed any more.
  api.delete('/kite/review', allowed, async (req, res) => {
    await store.clearKiteSnapshot(req.session.user.id);
    res.status(204).end();
  });

  api.delete('/kite', allowed, async (req, res) => {
    await store.removeKiteLink(req.session.user.id);
    res.status(204).end();
  });
}
