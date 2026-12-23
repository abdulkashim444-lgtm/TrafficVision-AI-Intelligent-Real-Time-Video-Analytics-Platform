export const fmtNum = (n?: number | null) => n == null || Number.isNaN(n) ? '—' : new Intl.NumberFormat().format(Math.round(n));
export const fmtBytes = (b?: number | null) => {
  if (b == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0; let v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
};
export const fmtDuration = (s?: number | null) => {
  if (s == null || Number.isNaN(s)) return '—';
  const m = Math.floor(s / 60); const sec = Math.floor(s % 60);
  return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
};
export const fmtClock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const fmtPct = (v?: number | null) => v == null ? '—' : `${Math.round((v <= 1 ? v * 100 : v))}%`;
export const fmtDate = (d?: string | number | null) => {
  if (d == null) return '—';
  const date = typeof d === 'number' ? new Date(d > 1e12 ? d : d * 1000) : new Date(d);
  return Number.isNaN(date.getTime()) ? String(d) : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};
export const titleCase = (s: string) => s.replace(/[_-]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
