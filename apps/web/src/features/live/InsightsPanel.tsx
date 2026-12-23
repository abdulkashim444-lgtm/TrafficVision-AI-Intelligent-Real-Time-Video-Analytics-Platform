import { useState } from 'react';
import { Button } from '../../components/ui';
import { api } from '../../lib/api';
import type { AiInsights } from '../../lib/types';

/**
 * AI scene insights panel. Gemini (when GEMINI_API_KEY is configured on the
 * backend) summarizes sampled keyframes; otherwise the backend returns a
 * clearly-labeled local heuristic summary. Detection/tracking is always local.
 */
export function InsightsPanel({ analysisId, insights, onInsights }: {
  analysisId: string;
  insights?: AiInsights;
  onInsights: (i: AiInsights) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<{ text: string; source: string } | null>(null);
  const [asking, setAsking] = useState(false);

  async function generate() {
    setBusy(true); setError(null);
    try { onInsights(await api.generateInsights(analysisId)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not generate insights.'); }
    finally { setBusy(false); }
  }

  async function ask() {
    if (question.trim().length < 3) return;
    setAsking(true); setError(null);
    try {
      const r = await api.askAnalysis(analysisId, question.trim());
      setAnswer({ text: r.answer, source: r.source });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not answer.'); }
    finally { setAsking(false); }
  }

  return (
    <section className="card p-5" aria-label="AI scene insights">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold tracking-wide">
          AI Scene Insights
          <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest text-slate-400">
            {insights ? insights.label ?? 'AI estimate' : 'Optional · Gemini'}
          </span>
        </h2>
        <Button variant="ghost" disabled={busy} onClick={generate}>
          {busy ? 'Generating…' : insights ? 'Regenerate' : 'Generate insights'}
        </Button>
      </div>

      {!insights && (
        <p className="mt-3 text-sm text-slate-400">
          Generate a scene summary, cleanliness estimate and recommendations. With
          <span className="font-mono text-slate-300"> GEMINI_API_KEY </span>
          set on the backend, Gemini reads a few sampled keyframes (never per-frame);
          without it, you get a local heuristic summary. Real-time detection and
          tracking always run locally (OpenCV/YOLO).
        </p>
      )}

      {insights && (
        <div className="mt-3 space-y-3 text-sm leading-relaxed text-slate-300">
          <p>{insights.scene_summary}</p>
          {insights.cleanliness && (
            <p>
              Cleanliness estimate:{' '}
              <span className="font-semibold text-accent">
                {insights.cleanliness.score != null ? `${Math.round(insights.cleanliness.score)}/100` : 'n/a'}
              </span>{' '}
              ({insights.cleanliness.status ?? '—'}) — AI estimate, verify before acting.
              {insights.cleanliness.litter_observations && <> {insights.cleanliness.litter_observations}</>}
            </p>
          )}
          {insights.safety_observations && <p>Safety: {insights.safety_observations}</p>}
          {(insights.recommendations?.length ?? 0) > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {insights.recommendations!.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          )}
          <p className="text-xs text-slate-500">
            Source: {insights.source === 'gemini'
              ? `Gemini (${insights.model ?? 'flash'}) · ${insights.keyframes_used ?? 0} sampled keyframes`
              : 'local heuristic fallback (Gemini not configured or unavailable)'}
          </p>
        </div>
      )}

      <div className="mt-4 border-t border-line pt-4">
        <label htmlFor="ask-q" className="label">Ask about this analysis</label>
        <div className="flex gap-2">
          <input id="ask-q" className="input flex-1" value={question}
            onChange={e => setQuestion(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void ask(); }}
            placeholder="e.g. When was traffic heaviest, and were there alerts?" />
          <Button disabled={asking || question.trim().length < 3} onClick={ask}>
            {asking ? 'Asking…' : 'Ask'}
          </Button>
        </div>
        {answer && (
          <p className="mt-3 rounded-xl bg-panel2 p-3 text-sm text-slate-300" aria-live="polite">
            {answer.text}
            <span className="mt-1 block text-xs text-slate-500">
              {answer.source === 'gemini' ? 'Answered by Gemini from analysis data (AI estimate).' : 'Local fallback — configure GEMINI_API_KEY for AI Q&A.'}
            </span>
          </p>
        )}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    </section>
  );
}
