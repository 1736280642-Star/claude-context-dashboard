# Claude Context Dashboard

Claude Context Dashboard is a local-first dashboard for observing Claude-compatible `/v1/messages` traffic. It proxies message requests, streams responses back to the client, and visualizes token usage, active context window state, response latency, and context composition in real time.

The project is de
signed for developers who want to understand how much context each turn consumes before shipping Claude-powered products, agents, or workflows.
<img width="841" height="1171" alt="image" src="https://github.com/user-attachments/assets/166aa030-4698-4d30-ae35-b73598fa0b3f" />


## What it shows

- Active context window usage: used tokens, remaining tokens, and capacity percentage
- Per-window summaries: model, turn count, latest latency, average latency, and burn rate
- Token breakdown by source type: system, skill, memory, user, assistant, and tool layers
- Live updates through Server-Sent Events
- Persisted dashboard state in `backend/data/dashboard-state.json`
- Proxy-compatible `/v1/messages` endpoint for Claude-style clients

## Architecture

```text
Claude client / SDK
        |
        | POST /v1/messages
        v
backend Express proxy
        |
        | forwards request
        v
Claude-compatible upstream API
        |
        | response / stream
        v
backend token collector ----> SSE /events ----> React dashboard
```

Workspace layout:

```text
backend/   Express proxy, SSE event stream, persisted dashboard state
frontend/  React + Vite dashboard UI
shared/    Shared TypeScript event and snapshot types
```

## Quick start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy the example files:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Then edit `backend/.env` and set your upstream API credentials.

Required backend variables:

```bash
ANTHROPIC_AUTH_TOKEN=your_api_key_here
ANTHROPIC_UPSTREAM_BASE_URL=https://api.anthropic.com
```

Do not commit real API keys.

### 3. Start development servers

```bash
npm run dev
```

Default URLs:

- Frontend: `http://localhost:5173`
- Backend: `http://localhost:3001`
- Health check: `http://localhost:3001/health`

### 4. Send traffic through the proxy

Point your Claude-compatible client at the backend proxy:

```bash
ANTHROPIC_BASE_URL=http://localhost:3001
ANTHROPIC_AUTH_TOKEN=your_api_key_here
```

Requests to `POST http://localhost:3001/v1/messages` are forwarded to `ANTHROPIC_UPSTREAM_BASE_URL`, while the dashboard receives live token and window updates.

## Scripts

```bash
npm run dev        # start backend and frontend in development mode
npm run build      # build shared, backend, and frontend packages
npm run typecheck  # run TypeScript checks for all workspaces
```

## Environment files

- `backend/.env.example` documents backend proxy settings.
- `frontend/.env.example` documents frontend API settings.
- `.env` files are ignored by git.

## Docker Compose

A Docker Compose entrypoint is provided for deployment-style local runs:

```bash
docker compose up --build
```

See `DEPLOY.md` for production deployment notes, reverse proxy guidance, and security constraints.

## Security notes

This project can proxy authenticated Claude-compatible API traffic. Treat it as sensitive infrastructure.

- Never expose the backend publicly without authentication, network restrictions, or a trusted reverse proxy.
- Never commit `backend/.env`, `frontend/.env`, or real API keys.
- Prefer deploying behind HTTPS.
- Restrict CORS with `FRONTEND_ORIGIN`.
- Keep `backend/data/` out of git because it may contain request-derived usage metadata.

## Current limitations

- Context layer breakdown is estimated from token usage metadata rather than exact upstream prompt segmentation.
- The dashboard observes requests that go through this proxy only.
- It is intended for observability and debugging, not billing reconciliation.

## Open source collaboration

- Contribution guide: [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- Security policy: [`SECURITY.md`](./SECURITY.md)
- Changelog: [`CHANGELOG.md`](./CHANGELOG.md)
- Code of conduct: [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md)

## License

MIT License. See [`LICENSE`](./LICENSE).
