# TrafficVision AI — Web Frontend

React + TypeScript + Vite + Tailwind CSS frontend for TrafficVision AI:
landing page, auth, and the full `/app` workspace (Overview, New Analysis,
Live Monitoring with canvas detection overlay + zone editor, Analyses,
Alerts, Zones, Analytics, Reports, API keys, Settings).

## Run

```bash
npm install
npm run dev        # http://localhost:5173
```

The backend is expected at `http://localhost:8000` (FastAPI). Override with
`VITE_API_URL` — copy `.env.example` to `.env`. In dev, Vite also proxies
`/api`, `/ws` and `/health` to `localhost:8000`.

No backend handy? Use **Continue in Demo Mode** on the login page, or open
`/app/live/demo` — a deterministic synthetic scene, always badged
"Demo Mode — synthetic results, not live inference".

## Verify

```bash
npm run typecheck
npm run build
```

## Notes

- Dependencies are intentionally light: react, react-dom, react-router-dom.
  Charts are hand-rolled SVG; the live overlay is canvas + `requestAnimationFrame`
  (metrics state throttled to ~4/s, no per-frame React renders).
- JWT is stored in `localStorage` as `tv_token`; demo flag as `tv_demo`.
- List endpoints are handled defensively (bare array or `{items,total}`).
