import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'subtle' }) {
  const styles = {
    primary: 'bg-accent text-slate-950 hover:bg-teal-300 font-semibold',
    ghost: 'border border-line bg-white/[0.03] text-slate-100 hover:border-accent/50 hover:text-accent',
    subtle: 'bg-white/[0.05] text-slate-200 hover:bg-white/[0.09]',
    danger: 'bg-red-500/15 text-red-300 border border-red-500/30 hover:bg-red-500/25',
  }[variant];
  return <button {...props} className={`btn-focus inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`} />;
}
export function LinkButton({ to, variant = 'primary', className = '', children }: { to: string; variant?: 'primary' | 'ghost'; className?: string; children: ReactNode }) {
  const styles = variant === 'primary'
    ? 'bg-accent text-slate-950 hover:bg-teal-300 font-semibold'
    : 'border border-line bg-white/[0.03] text-slate-100 hover:border-accent/50 hover:text-accent';
  return <Link to={to} className={`btn-focus inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm transition ${styles} ${className}`}>{children}</Link>;
}
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}
export function MetricCard({ label, value, sub, accent = false }: { label: string; value: string; sub?: string; accent?: boolean }) {
  return (
    <div className="card p-5">
      <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">{label}</p>
      <p className={`mt-2 text-3xl font-bold tracking-tight ${accent ? 'text-accent' : 'text-slate-50'}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}
const STATUS_STYLE: Record<string, string> = {
  COMPLETED: 'bg-emerald-400/10 text-emerald-300 border-emerald-400/30',
  PROCESSING: 'bg-sky-400/10 text-sky-300 border-sky-400/30',
  QUEUED: 'bg-amber-400/10 text-amber-300 border-amber-400/30',
  FAILED: 'bg-red-400/10 text-red-300 border-red-400/30',
  CANCELLED: 'bg-slate-400/10 text-slate-300 border-slate-400/30',
};
export function StatusBadge({ status }: { status: string }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[status] ?? STATUS_STYLE.CANCELLED}`}>
    {status === 'PROCESSING' && <span className="live-dot h-1.5 w-1.5 rounded-full bg-sky-300" />}{status}
  </span>;
}
export function SeverityBadge({ severity }: { severity: string }) {
  const s = severity.toLowerCase();
  const style = s === 'critical' ? 'bg-red-500/15 text-red-300 border-red-500/40'
    : s === 'high' ? 'bg-orange-400/10 text-orange-300 border-orange-400/30'
    : s === 'medium' ? 'bg-amber-400/10 text-amber-300 border-amber-400/30'
    : 'bg-sky-400/10 text-sky-300 border-sky-400/30';
  return <span className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${style}`}>{severity}</span>;
}
export function DemoBadge({ className = '' }: { className?: string }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 ${className}`}>
    <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />Demo Mode — synthetic results, not live inference
  </span>;
}
export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return <div className="card flex flex-col items-center gap-2 px-6 py-14 text-center">
    <div aria-hidden className="mb-1 flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-panel2 text-xl text-slate-500">◌</div>
    <h3 className="font-semibold text-slate-100">{title}</h3>
    <p className="max-w-sm text-sm text-slate-400">{body}</p>{action}
  </div>;
}
export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return <div role="status" className="flex items-center gap-3 px-2 py-14 text-sm text-slate-400">
    <span className="h-5 w-5 animate-spin rounded-full border-2 border-line border-t-accent" />{label}
  </div>;
}
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <div role="alert" className="card border-red-500/30 bg-red-500/[0.05] p-5">
    <h3 className="font-semibold text-red-300">Something went wrong</h3>
    <p className="mt-1 text-sm text-slate-300">{message}</p>
    {onRetry && <Button variant="ghost" className="mt-4" onClick={onRetry}>Try again</Button>}
  </div>;
}
export function ProgressBar({ value, label }: { value: number; label?: string }) {
  return <div>
    {label && <div className="mb-1 flex justify-between text-xs text-slate-400"><span>{label}</span><span>{Math.round(value)}%</span></div>}
    <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  </div>;
}
export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  return <div className="flex items-start justify-between gap-4">
    <div><p className="text-sm font-medium text-slate-100">{label}</p>{description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}</div>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={`btn-focus relative h-6 w-11 shrink-0 rounded-full transition ${checked ? 'bg-accent' : 'bg-white/10'}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  </div>;
}
export function Tabs<T extends string>({ tabs, value, onChange, ariaLabel }: { tabs: Array<{ id: T; label: string }>; value: T; onChange: (v: T) => void; ariaLabel: string }) {
  return <div role="tablist" aria-label={ariaLabel} className="flex flex-wrap gap-1 rounded-xl border border-line bg-panel2 p-1">
    {tabs.map(t => <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
      className={`btn-focus rounded-lg px-3.5 py-2 text-sm transition ${value === t.id ? 'bg-accent font-semibold text-slate-950' : 'text-slate-300 hover:bg-white/[0.05]'}`}>{t.label}</button>)}
  </div>;
}
export function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
    <div className="glass anim-slide-in w-full max-w-lg rounded-2xl p-6" onClick={e => e.stopPropagation()}>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button onClick={onClose} aria-label="Close dialog" className="btn-focus rounded-lg px-2 py-1 text-slate-400 hover:text-white">✕</button>
      </div>{children}
    </div>
  </div>;
}
export function PageHeader({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div><h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>{sub && <p className="mt-1 text-sm text-slate-400">{sub}</p>}</div>
    {action}
  </header>;
}
export function Logo({ compact = false }: { compact?: boolean }) {
  return <span className="inline-flex items-center gap-2.5">
    <span aria-hidden className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/40 bg-accent/10">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="3" y="6" width="18" height="12" rx="2" stroke="#2dd4bf" strokeWidth="1.8"/><circle cx="12" cy="12" r="3" fill="#2dd4bf"/><path d="M3 6l3-3M21 6l-3-3" stroke="#38bdf8" strokeWidth="1.8" strokeLinecap="round"/></svg>
    </span>
    {!compact && <span className="text-base font-bold tracking-tight">TrafficVision <span className="text-accent">AI</span></span>}
  </span>;
}
