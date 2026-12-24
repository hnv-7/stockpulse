// Latest allowed purchase date (today in India, matching the server's rule).
export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const niceDate = (d) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const shares = (q) => Number(q.toFixed(4)).toLocaleString('en-IN', { maximumFractionDigits: 4 });
/** Mutual funds are stored as "MF:" plus their AMFI scheme code. */
export const isFund = (symbol) => symbol.toUpperCase().startsWith('MF:');
/** What to call a holding or sale in messages: a fund's symbol is only a code, so it goes by name. */
export const labelOf = (x) => (isFund(x.symbol) ? x.name : x.symbol);
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
