// Latest allowed purchase date (today in India, matching the server's rule).
export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const niceDate = (d) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const shares = (q) => Number(q.toFixed(4)).toLocaleString('en-IN', { maximumFractionDigits: 4 });
/** Mutual funds are stored as "MF:" plus their AMFI scheme code. */
export const isFund = (symbol) => symbol.toUpperCase().startsWith('MF:');
/** What to call a holding or sale in messages: a fund's symbol is only a code, so it goes by name. */
export const labelOf = (x) => (isFund(x.symbol) ? x.name : x.symbol);
/** The plan and option at the end of a fund's name: " - Direct Plan - Growth", "-Regular-IDCW Payout". */
const PLAN = /(\s*[-–]\s*((direct|regular|growth|cumulative|idcw|dividend|payout|reinvestment|plan|option)\b[\s.]*)+)+$/i;
/**
 * Short names for lists and charts: a stock's ticker without its exchange, and a fund's name without its plan and option.
 * Two holdings that would read the same keep their full names. rows: [{symbol, name}]; returns symbol => name.
 */
export function shortNames(rows) {
  const ticker = (symbol) => symbol.replace(/\.(NS|BO)$/, '');
  const short = (x) => (isFund(x.symbol) ? x.name.replace(PLAN, '') : ticker(x.symbol));
  const count = new Map();
  for (const r of rows) count.set(short(r), (count.get(short(r)) ?? 0) + 1);
  const names = new Map(rows.map((r) => [r.symbol, count.get(short(r)) > 1 ? labelOf(r) : short(r)]));
  return (symbol) => names.get(symbol) ?? ticker(symbol);
}
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
