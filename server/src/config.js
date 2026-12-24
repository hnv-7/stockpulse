const int = (v, d) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : d;
};

/** Read lazily so tests (and Vercel) can set env vars before first use. */
export function getConfig(env = process.env) {
  const baseUrl = (env.APP_BASE_URL || `http://localhost:${int(env.PORT, 4000)}`).replace(/\/+$/, '');
  return {
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 4000),
    baseUrl,
    secureCookies: baseUrl.startsWith('https://'),
    databaseUrl: env.DATABASE_URL || '',
    cronSecret: env.CRON_SECRET || '',
    timezone: 'Asia/Kolkata',
    maxHoldingsPerUser: int(env.MAX_HOLDINGS_PER_USER, 50),
    maxWatchlistPerUser: int(env.MAX_WATCHLIST_PER_USER, 50),
    maxRulesPerUser: int(env.MAX_RULES_PER_USER, 20),
    sessionDays: 30,
    google: {
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    },
    // Telegram alerts: a bot from @BotFather, and a secret Telegram sends back with every webhook call.
    telegram: {
      botToken: env.TELEGRAM_BOT_TOKEN || '',
      botUsername: (env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, ''),
      webhookSecret: env.TELEGRAM_WEBHOOK_SECRET || '',
      get enabled() {
        return !!(this.botToken && this.botUsername && this.webhookSecret);
      },
    },
    // Kite sync: the key and secret of a Kite Connect app. A Personal (free) app only works for its owner's Zerodha
    // account, so `users` can limit the button to some sign-in emails; empty means everyone.
    kite: {
      apiKey: env.KITE_API_KEY || '',
      apiSecret: env.KITE_API_SECRET || '',
      users: (env.KITE_USERS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
      get enabled() {
        return !!(this.apiKey && this.apiSecret);
      },
    },
    smtp: {
      host: env.SMTP_HOST || '',
      port: int(env.SMTP_PORT, 587),
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
      from: env.SMTP_FROM || env.SMTP_USER || '',
    },
  };
}
