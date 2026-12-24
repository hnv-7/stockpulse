let csrfToken = '';
export const setCsrfToken = (t) => { csrfToken = t || ''; };

// The portfolio the reports are about: 'all', or one portfolio's id. Paths built with scoped() carry it.
let scope = 'all';
export const setScope = (s) => { scope = s == null ? 'all' : String(s); };
const scoped = (path) => (scope === 'all' ? path : `${path}${path.includes('?') ? '&' : '?'}portfolio=${encodeURIComponent(scope)}`);

/** '?range=3m&kind=funds' from the values that are set. kind: 'stocks' or 'funds', left out for both together. */
const query = (params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  return q ? `?${q}` : '';
};

async function request(method, path, body) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['x-csrf-token'] = csrfToken;
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Upload a broker statement (xlsx / csv / json / pdf) as-is; the server reads it and returns what would change. */
async function previewImport(file, portfolioId) {
  const q = portfolioId ? `?portfolio=${encodeURIComponent(portfolioId)}` : '';
  const res = await fetch(`/api/holdings/import/preview${q}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-csrf-token': csrfToken },
    credentials: 'same-origin',
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not read the file (${res.status})`);
  return data;
}

export const api = {
  previewImport,
  importHoldings: (items, portfolioId) => request('POST', `/holdings/import${portfolioId ? `?portfolio=${portfolioId}` : ''}`, { items }),
  exportUrl: () => `/api${scoped('/holdings/export')}`,
  me: () => request('GET', '/me'),
  updateSettings: (s) => request('PUT', '/me/settings', s),
  telegramLink: () => request('POST', '/me/telegram/link'),
  telegramTest: () => request('POST', '/me/telegram/test'),
  telegramDisconnect: () => request('DELETE', '/me/telegram'),
  logout: () => request('POST', '/auth/logout'),
  deleteAccount: () => request('DELETE', '/me'),
  portfolios: () => request('GET', '/portfolios'),
  addPortfolio: (name) => request('POST', '/portfolios', { name }),
  renamePortfolio: (id, name) => request('PUT', `/portfolios/${id}`, { name }),
  removePortfolio: (id) => request('DELETE', `/portfolios/${id}`),
  report: (period) => request('GET', scoped(`/report?period=${period}`)),
  portfolioHistory: (range, kind) => request('GET', scoped(`/portfolio/history${query({ range, kind })}`)),
  benchmark: (period, kind) => request('GET', scoped(`/benchmark${query({ period, kind })}`)),
  capitalGains: (fy) => request('GET', scoped(`/capital-gains${fy ? `?fy=${fy}` : ''}`)),
  allocation: (kind) => request('GET', scoped(`/allocation${query({ kind })}`)),
  setTargets: (targets) => request('PUT', scoped('/allocation/targets'), { targets }),
  dividends: () => request('GET', scoped('/dividends')),
  events: () => request('GET', scoped('/events')),
  benchmarkHistory: (range, kind) => request('GET', scoped(`/benchmark/history${query({ range, kind })}`)),
  markets: () => request('GET', '/markets'),
  marketSector: (key) => request('GET', `/markets/sectors/${encodeURIComponent(key)}`),
  stockHistory: (symbol, range) =>
    request('GET', scoped(`/stocks/${encodeURIComponent(symbol)}/history?range=${range}`)),
  search: (q) => request('GET', `/search?q=${encodeURIComponent(q)}`),
  holdings: () => request('GET', scoped('/holdings')),
  addHolding: (h) => request('POST', '/holdings', h),
  updateHolding: (id, h) => request('PUT', `/holdings/${id}`, h),
  moveHolding: (id, portfolioId) => request('POST', `/holdings/${id}/move`, { portfolioId }),
  updateLot: (id, lotId, l) => request('PUT', `/holdings/${id}/lots/${lotId}`, l),
  removeLot: (id, lotId) => request('DELETE', `/holdings/${id}/lots/${lotId}`),
  removeHolding: (id) => request('DELETE', `/holdings/${id}`),
  brokers: () => request('GET', '/brokers'),
  setLotBrokers: (groups) => request('PUT', '/brokers/lots', { groups }),
  sell: (id, s) => request('POST', `/holdings/${id}/sell`, s),
  sales: (kind) => request('GET', scoped(`/sales${query({ kind })}`)),
  updateSale: (id, s) => request('PUT', `/sales/${id}`, s),
  removeSale: (id) => request('DELETE', `/sales/${id}`),
  watchlist: () => request('GET', '/watchlist'),
  addWatch: (w) => request('POST', '/watchlist', w),
  updateWatch: (id, w) => request('PUT', `/watchlist/${id}`, w),
  removeWatch: (id) => request('DELETE', `/watchlist/${id}`),
  splits: () => request('GET', '/splits'),
  applySplit: (id, ratio) => request('POST', `/splits/${id}/apply`, ratio),
  dismissSplit: (id) => request('POST', `/splits/${id}/dismiss`),
  kite: () => request('GET', '/kite'),
  kiteApply: (takenAt, items) => request('POST', '/kite/apply', { takenAt, items }),
  kiteLeaveOut: (takenAt, symbols) => request('POST', '/kite/leave-out', { takenAt, symbols }),
  kiteSettings: (s) => request('PUT', '/kite/settings', s),
  kiteDone: () => request('DELETE', '/kite/review'),
  kiteForget: () => request('DELETE', '/kite'),
  rules: () => request('GET', '/rules'),
  addRule: (r) => request('POST', '/rules', r),
  updateRule: (id, r) => request('PUT', `/rules/${id}`, r),
  removeRule: (id) => request('DELETE', `/rules/${id}`),
  notifications: () => request('GET', '/notifications'),
  markRead: () => request('POST', '/notifications/read'),
  clearNotifications: (ids) => request('POST', '/notifications/clear', { ids }),
  clearAllNotifications: () => request('DELETE', '/notifications'),
  refresh: () => request('POST', '/refresh'),
};
