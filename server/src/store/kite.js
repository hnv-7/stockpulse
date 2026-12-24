import { n, user } from './rows.js';

/** Kite sync: what was last fetched, which trades are already saved, and shares the user said to leave out. */
export function kiteQueries(db, { one, many }) {
  return {
    /** The user's Kite row, or null if they have never synced. `snapshot` is null once reviewed or expired. */
    async getKiteLink(userId) {
      const r = await one('SELECT portfolio_id, synced_at, snapshot, snapshot_at, remind FROM kite_links WHERE user_id = $1', [userId]);
      return r && {
        portfolioId: n(r.portfolio_id),
        syncedAt: n(r.synced_at),
        snapshot: typeof r.snapshot === 'string' ? JSON.parse(r.snapshot) : r.snapshot ?? null,
        snapshotAt: n(r.snapshot_at),
        remind: r.remind,
      };
    },
    /** Keep what Kite just returned for the user to review, replacing any earlier one. */
    async saveKiteSnapshot(userId, snapshot, now) {
      await db.query(
        `INSERT INTO kite_links (user_id, synced_at, snapshot, snapshot_at) VALUES ($1, $2, $3::jsonb, $2)
         ON CONFLICT (user_id) DO UPDATE SET synced_at = $2, snapshot = $3::jsonb, snapshot_at = $2`,
        [userId, now, JSON.stringify(snapshot)],
      );
    },
    async clearKiteSnapshot(userId) {
      await db.query('UPDATE kite_links SET snapshot = NULL, snapshot_at = NULL WHERE user_id = $1', [userId]);
    },
    /** Drop every snapshot taken before `before` that nobody finished reviewing. */
    async pruneKiteSnapshots(before) {
      await db.query('UPDATE kite_links SET snapshot = NULL, snapshot_at = NULL WHERE snapshot_at < $1', [before]);
    },
    /** A setting left undefined keeps its value. Does nothing for a user who has never synced. */
    async updateKiteLink(userId, { portfolioId, remind }) {
      await db.query(
        'UPDATE kite_links SET portfolio_id = COALESCE($2, portfolio_id), remind = COALESCE($3, remind) WHERE user_id = $1',
        [userId, portfolioId ?? null, remind ?? null],
      );
    },
    /** Forget the Kite connection. Saved trades stay on record, so syncing again later doesn't add them twice. */
    async removeKiteLink(userId) {
      await db.tx(async (t) => {
        await t.query('DELETE FROM kite_links WHERE user_id = $1', [userId]);
        await t.query('DELETE FROM kite_offsets WHERE user_id = $1', [userId]);
      });
    },
    /** Which of these trade keys are already saved, as a Set. */
    async savedKiteTrades(userId, keys) {
      if (!keys.length) return new Set();
      const rows = await many('SELECT trade_key FROM kite_trades WHERE user_id = $1 AND trade_key = ANY($2::text[])', [userId, keys]);
      return new Set(rows.map((r) => r.trade_key));
    },
    /** symbol -> shares to leave out of the comparison with Kite (see kite_offsets). */
    async kiteOffsets(userId, portfolioId) {
      const rows = await many('SELECT symbol, quantity FROM kite_offsets WHERE user_id = $1 AND portfolio_id = $2', [userId, portfolioId]);
      return new Map(rows.map((r) => [r.symbol, n(r.quantity)]));
    },
    async setKiteOffset(userId, portfolioId, symbol, quantity) {
      await db.query(
        `INSERT INTO kite_offsets (user_id, portfolio_id, symbol, quantity) VALUES ($1, $2, $3, $4)
         ON CONFLICT (portfolio_id, symbol) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [userId, portfolioId, symbol, quantity],
      );
    },
    /** Users to remind on `date`: reminders on, Telegram connected, not reminded yet, and not synced since `since`. */
    async listKiteReminders(date, since) {
      return (
        await many(
          `SELECT u.* FROM users u JOIN kite_links k ON k.user_id = u.id
            WHERE k.remind AND u.telegram_chat_id IS NOT NULL AND (k.reminded_on IS NULL OR k.reminded_on < $1::date)
              AND (k.synced_at IS NULL OR k.synced_at < $2)
            ORDER BY u.id`,
          [date, since],
        )
      ).map(user);
    },
    async markKiteReminded(userId, date) {
      await db.query('UPDATE kite_links SET reminded_on = $2::date WHERE user_id = $1', [userId, date]);
    },
  };
}
