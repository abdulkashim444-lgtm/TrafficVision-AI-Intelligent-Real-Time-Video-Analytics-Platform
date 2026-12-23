import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { LinkButton, Logo } from '../components/ui';
import { useAuth } from '../lib/auth';

function HeroVisual() {
  const ref = useRef<SVGGElement>(null);
  useEffect(() => {
    let raf = 0; const start = performance.now();
    const tick = (now: number) => {
      const t = (now - start) / 1000;
      ref.current?.querySelectorAll<SVGGElement>('[data-move]').forEach(el => {
        const speed = Number(el.dataset.move); const base = Number(el.dataset.base ?? 0);
        const span = 900; const x = ((base + speed * t) % span + span) % span - 160;
        el.setAttribute('transform', `translate(${x} 0)`);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  const box = (x: number, y: number, w: number, h: number, label: string, color: string) => (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="4" fill="none" stroke={color} strokeWidth="2" />
      <rect x={x} y={y - 20} width={label.length * 7.4 + 12} height="18" rx="3" fill={color} />
      <text x={x + 6} y={y - 7} fontSize="11" fontWeight="700" fill="#070b10" fontFamily="monospace">{label}</text>
    </g>
  );
  return (
    <figure className="glass relative overflow-hidden rounded-3xl shadow-glow" aria-label="Illustrative product visual of live detection">
      <svg viewBox="0 0 720 430" className="block w-full" role="img">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#0b1622" /><stop offset="1" stopColor="#10202f" />
          </linearGradient>
        </defs>
        <rect width="720" height="430" fill="url(#sky)" />
        {[30, 120, 230, 470, 580].map((x, i) => (
          <g key={x}><rect x={x} y={70 + (i % 3) * 18} width="78" height="150" fill="#0e1a27" stroke="rgba(148,184,214,.15)" />
            {Array.from({ length: 12 }, (_, j) => <rect key={j} x={x + 10 + (j % 3) * 22} y={86 + (i % 3) * 18 + Math.floor(j / 3) * 30} width="11" height="14" fill={j % 4 === 0 ? '#fbbf24' : '#1c3247'} opacity="0.85" />)}
          </g>
        ))}
        <rect y="218" width="720" height="26" fill="#16242f" />
        <rect y="244" width="720" height="186" fill="#0a1119" />
        {[292, 344, 396].map(y => <line key={y} x1="0" x2="720" y1={y} y2={y} stroke="#334155" strokeWidth="3" strokeDasharray="34 26" />)}
        <g ref={ref}>
          <g data-move="95" data-base="80">
            <rect x="0" y="300" width="118" height="46" rx="10" fill="#1d4ed8" /><rect x="22" y="282" width="66" height="28" rx="8" fill="#2563eb" />
            <circle cx="28" cy="348" r="11" fill="#0f172a" stroke="#475569" strokeWidth="3" /><circle cx="92" cy="348" r="11" fill="#0f172a" stroke="#475569" strokeWidth="3" />
            {box(-6, 276, 132, 80, 'Car #17 · 94%', '#2dd4bf')}
          </g>
          <g data-move="-70" data-base="560">
            <rect x="0" y="252" width="170" height="54" rx="8" fill="#065f46" /><rect x="8" y="260" width="150" height="20" rx="4" fill="#0b2e24" />
            <circle cx="34" cy="308" r="11" fill="#0f172a" stroke="#475569" strokeWidth="3" /><circle cx="138" cy="308" r="11" fill="#0f172a" stroke="#475569" strokeWidth="3" />
            {box(-6, 246, 184, 70, 'Bus #8 · 91%', '#38bdf8')}
          </g>
          <g data-move="130" data-base="420">
            <rect x="0" y="368" width="104" height="42" rx="10" fill="#7f1d1d" /><rect x="20" y="352" width="58" height="24" rx="8" fill="#991b1b" />
            <circle cx="24" cy="412" r="10" fill="#0f172a" stroke="#475569" strokeWidth="3" /><circle cx="82" cy="412" r="10" fill="#0f172a" stroke="#475569" strokeWidth="3" />
            {box(-6, 346, 118, 74, 'Car #23 · 89%', '#2dd4bf')}
          </g>
          <g data-move="34" data-base="300">
            <circle cx="14" cy="196" r="9" fill="#fda4af" /><rect x="6" y="206" width="16" height="34" rx="6" fill="#be185d" />
            <rect x="7" y="238" width="6" height="22" fill="#1e293b" /><rect x="16" y="238" width="6" height="22" fill="#1e293b" />
            {box(-2, 184, 34, 80, 'Person #41 · 92%', '#fbbf24')}
          </g>
        </g>
        <rect x="470" y="244" width="210" height="150" fill="rgba(251,191,36,.06)" stroke="#fbbf24" strokeDasharray="6 5" rx="4" />
        <text x="480" y="264" fontSize="11" fontWeight="700" fill="#fbbf24" fontFamily="monospace">ZONE · JUNCTION A</text>
      </svg>
      <div className="absolute left-4 top-4 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-[11px] font-semibold">
        <span className="live-dot h-2 w-2 rounded-full bg-red-400" /> LIVE AI ANALYSIS
      </div>
      <div className="absolute right-4 top-4 flex gap-2 text-[11px] font-semibold">
        <span className="rounded-full bg-black/60 px-3 py-1">24 FPS</span>
        <span className="rounded-full bg-black/60 px-3 py-1 text-accent">9 objects</span>
        <span className="rounded-full bg-black/60 px-3 py-1 text-amber-300">Density: Moderate</span>
      </div>
      <figcaption className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[11px] text-slate-500">
        <span>Product visual — illustrative</span><span className="font-mono">track IDs · confidence · zones · face blur</span>
      </figcaption>
    </figure>
  );
}

const MODES = [
  { name: 'Traffic', desc: 'Vehicle counts, density, congestion and lane behaviour at junctions and corridors.', note: 'Strongest with OpenCV motion + YOLO classes when a model is installed.' },
  { name: 'People', desc: 'Pedestrian flow, crowd density and restricted-area presence — without identifying anyone.', note: 'Faces are blurred by default; no identity recognition, ever.' },
  { name: 'Safety', desc: 'Wrong-way movement, person-in-zone and stopped-vehicle style rule alerts.', note: 'Rule-based alerts with explainable reasons, thresholds and confidence.' },
  { name: 'Environmental', desc: 'Cleanliness estimation and litter hotspots for public-space monitoring.', note: 'An AI estimate, clearly labelled — not a measurement.' },
  { name: 'Custom', desc: 'Your own zones, rules and thresholds on any supported video source.', note: 'Rectangle, polygon and line zones with per-zone rules.' },
];
const PIPELINE = ['Video', 'AI', 'Detection', 'Tracking', 'Intelligence', 'Alerts', 'Analytics', 'Report'];
const FEATURES = [
  ['Live detection overlay', 'Bounding boxes, class labels, confidence and persistent track IDs rendered on canvas at frame rate.'],
  ['Zones & rules', 'Draw rectangle, polygon or line zones and trigger explainable alerts when rules fire.'],
  ['Privacy by default', 'Face blur on by default, no identity recognition, and a privacy center that says exactly what is stored.'],
  ['Honest models', 'OpenCV motion runs live with no GPU. YOLO activates when weights are installed. Demo output is always badged synthetic.'],
  ['Analytics & reports', 'Density timelines, class distribution, peak periods — exportable as JSON, CSV or PDF.'],
  ['API-first', 'REST + WebSocket streaming, API keys, and interactive docs at /docs on your backend.'],
];

export default function Landing() {
  const { user, demo } = useAuth();
  const startTo = user || demo ? '/app/new' : '/register';
  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-slate-950">Skip to content</a>
      <header className="sticky top-0 z-40 border-b border-line bg-ink/85 backdrop-blur">
        <nav aria-label="Primary" className="mx-auto flex max-w-7xl items-center justify-between px-5 py-3.5">
          <Link to="/" aria-label="TrafficVision AI home"><Logo /></Link>
          <div className="hidden items-center gap-7 text-sm text-slate-300 md:flex">
            <a className="hover:text-accent" href="#modes">Modes</a>
            <a className="hover:text-accent" href="#pipeline">Pipeline</a>
            <a className="hover:text-accent" href="#models">Models & honesty</a>
            <a className="hover:text-accent" href="#privacy">Privacy</a>
          </div>
          <div className="flex items-center gap-2.5">
            <Link to="/guest" className="btn-focus hidden rounded-xl px-3.5 py-2 text-sm font-semibold text-emerald-300 hover:text-emerald-200 sm:block">Guest mode</Link>
            <Link to="/login" className="btn-focus rounded-xl px-3.5 py-2 text-sm text-slate-200 hover:text-accent">Sign in</Link>
            <LinkButton to={startTo} className="px-4 py-2.5">Start Analyzing</LinkButton>
          </div>
        </nav>
      </header>

      <main id="main">
        <section className="mx-auto grid max-w-7xl items-center gap-12 px-5 pb-20 pt-14 lg:grid-cols-2 lg:pt-20">
          <div className="anim-slide-in">
            <p className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/10 px-3 py-1 text-xs font-semibold text-accent">
              <span className="live-dot h-1.5 w-1.5 rounded-full bg-accent" /> Real-time video intelligence
            </p>
            <h1 className="mt-6 text-5xl font-extrabold leading-[1.04] tracking-tight sm:text-6xl">
              See More.<br />Understand Faster.<br /><span className="text-accent">Act Smarter.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-400">
              TrafficVision AI turns ordinary traffic and public-space video into detections, tracks,
              zone alerts and analytics — with privacy protection on by default and honest labelling
              of what each model can and cannot do.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <LinkButton to={startTo}>Start Analyzing →</LinkButton>
              <LinkButton to="/guest">Try as Guest — no login</LinkButton>
              <LinkButton to="/app/live/demo" variant="ghost">Explore Demo</LinkButton>
            </div>
            <dl className="mt-10 grid max-w-lg grid-cols-3 gap-4 text-center sm:text-left">
              {[['No GPU needed', 'OpenCV motion live'], ['Face blur ON', 'privacy by default'], ['REST + WS', 'API-first platform']].map(([a, b]) => (
                <div key={a}><dt className="font-bold text-slate-50">{a}</dt><dd className="mt-0.5 text-xs text-slate-500">{b}</dd></div>
              ))}
            </dl>
          </div>
          <HeroVisual />
        </section>

        <section id="modes" className="border-y border-line bg-panel/50">
          <div className="mx-auto max-w-7xl px-5 py-20">
            <h2 className="text-3xl font-bold tracking-tight">Five analysis modes, honest capabilities</h2>
            <p className="mt-3 max-w-2xl text-slate-400">Each mode tunes classes, metrics and alert rules. What runs depends on the model you pick — we label it plainly instead of overpromising.</p>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {MODES.map(m => (
                <article key={m.name} className="card p-5 transition hover:border-accent/40">
                  <h3 className="font-bold text-accent">{m.name}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-300">{m.desc}</p>
                  <p className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-slate-500">{m.note}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="pipeline" className="mx-auto max-w-7xl px-5 py-20">
          <h2 className="text-3xl font-bold tracking-tight">From pixels to decisions</h2>
          <ol className="mt-10 flex flex-wrap items-center gap-y-4" aria-label="Processing pipeline">
            {PIPELINE.map((step, i) => (
              <li key={step} className="flex items-center">
                <span className={`rounded-2xl border px-4 py-3 text-sm font-semibold ${i === 1 ? 'border-accent/50 bg-accent/10 text-accent' : 'border-line bg-panel text-slate-200'}`}>
                  <span className="mr-2 font-mono text-xs text-slate-500">{String(i + 1).padStart(2, '0')}</span>{step}
                </span>
                {i < PIPELINE.length - 1 && <span aria-hidden className="mx-1.5 text-slate-600">→</span>}
              </li>
            ))}
          </ol>
          <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(([title, body]) => (
              <article key={title} className="card p-6">
                <h3 className="font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{body}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="models" className="border-y border-line bg-panel/50">
          <div className="mx-auto grid max-w-7xl gap-10 px-5 py-20 lg:grid-cols-2">
            <div>
              <h2 className="text-3xl font-bold tracking-tight">Models, labelled honestly</h2>
              <p className="mt-4 leading-relaxed text-slate-400">
                Too many “AI” demos quietly show canned output. TrafficVision AI badges every result with the
                model that produced it, so you always know whether you are looking at live inference or a synthetic preview.
              </p>
            </div>
            <ul className="space-y-3">
              {[
                ['OpenCV Motion — live', 'Background-subtraction motion detection and tracking. Runs anywhere, no GPU, no weights download. Classes are motion-based estimates.', 'text-accent border-accent/30'],
                ['YOLO — optional', 'Full object classification when YOLO weights are installed on the backend. The UI says so when they are not.', 'text-sky-300 border-sky-400/30'],
                ['Demo — synthetic', 'A deterministic animated scene for exploring the product. Always badged “Demo Mode — synthetic results, not live inference”.', 'text-amber-300 border-amber-400/30'],
              ].map(([t, b, cls]) => (
                <li key={t} className={`card border-l-4 p-5 ${cls}`}><h3 className="font-semibold text-slate-50">{t}</h3><p className="mt-1 text-sm text-slate-400">{b}</p></li>
              ))}
            </ul>
          </div>
        </section>

        <section id="privacy" className="mx-auto max-w-7xl px-5 py-20">
          <div className="card grid gap-8 p-8 sm:p-12 lg:grid-cols-[1fr_auto] lg:items-center">
            <div>
              <h2 className="text-3xl font-bold tracking-tight">Privacy is a feature, not a footnote</h2>
              <ul className="mt-5 space-y-2.5 text-slate-300">
                <li>✓ Face blur enabled by default on every analysis</li>
                <li>✓ No facial recognition or identity matching — we count and track movement, not people</li>
                <li>✓ A privacy center in Settings: what is detected, what is stored, and one-click delete</li>
              </ul>
            </div>
            <div className="flex flex-col gap-3">
              <LinkButton to={startTo}>Start Analyzing →</LinkButton>
              <LinkButton to="/app/live/demo" variant="ghost">Explore Demo</LinkButton>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-8 text-sm text-slate-500">
          <Logo />
          <p>TrafficVision AI — video intelligence with honest models and privacy by default.</p>
          <nav aria-label="Footer" className="flex gap-5">
            <Link className="hover:text-accent" to="/login">Sign in</Link>
            <Link className="hover:text-accent" to="/app/live/demo">Demo</Link>
            <Link className="hover:text-accent" to="/register">Register</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
