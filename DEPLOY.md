# Deployment Guide

This guide explains how to run Claude Context Dashboard outside of the default development workflow.

## Deployment model

The application has two services:

- `backend`: Express proxy for Claude-compatible `/v1/messages` requests and `/events` SSE updates
- `frontend`: React dashboard built with Vite

The backend must be reachable by both:

1. the frontend dashboard, for `/events` and `/health`
2. the Claude-compatible client, for `/v1/messages`

## Required environment variables

Backend:

```bash
ANTHROPIC_AUTH_TOKEN=your_api_key_here
ANTHROPIC_UPSTREAM_BASE_URL=https://api.anthropic.com
ANTHROPIC_MODEL=claude-sonnet-4-6
PORT=3001
FRONTEND_ORIGIN=http://localhost:5173
CONTEXT_LIMIT=1000000
RECENT_EVENT_LIMIT=400
```

Frontend:

```bash
VITE_API_BASE_URL=http://localhost:3001
```

Use deployment-specific URLs in production.

## Local production build

```bash
npm install
npm run build
npm run typecheck
```

The built assets are emitted to each workspace's `dist/` directory.

## Docker Compose

1. Copy and edit environment files:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

2. Start services:

```bash
docker compose up --build
```

3. Open the dashboard:

```text
http://localhost:5173
```

4. Point your Claude-compatible client at the proxy:

```bash
ANTHROPIC_BASE_URL=http://localhost:3001
ANTHROPIC_AUTH_TOKEN=your_api_key_here
```

## Public deployment checklist

Before exposing the project beyond localhost:

- Put the backend behind HTTPS.
- Restrict access to the backend proxy. It forwards authenticated API traffic and should not be an open public proxy.
- Set `FRONTEND_ORIGIN` to the exact public frontend origin.
- Set `VITE_API_BASE_URL` to the public backend URL.
- Store API keys in the deployment platform's secret manager, not in git.
- Persist or intentionally discard `backend/data/` depending on whether dashboard history should survive restarts.
- Add a license file before publishing the repository.

## Reverse proxy notes

If using Nginx, Caddy, Traefik, or a platform router, make sure Server-Sent Events are not buffered.

Important requirements:

- Keep the `/events` connection open.
- Disable response buffering for `/events`.
- Preserve streaming responses for `/v1/messages`.
- Forward `Authorization`, `x-api-key`, and Anthropic-compatible headers.

## Health check

Use:

```text
GET /health
```

Expected response:

```json
{"ok":true}
```

## Troubleshooting

### Dashboard loads but does not update

Check that:

- the frontend `VITE_API_BASE_URL` points to the backend
- the browser can connect to `GET /events`
- requests are actually going through the backend proxy
- `FRONTEND_ORIGIN` matches the frontend URL

### Proxy returns 502

Check that:

- `ANTHROPIC_UPSTREAM_BASE_URL` is reachable
- the API key is valid
- the upstream supports `/v1/messages`

### Token numbers look stale

Check `backend/data/dashboard-state.json` and confirm its timestamp changes after a proxied request. The dashboard only observes requests routed through this backend.

### CORS errors

Set `FRONTEND_ORIGIN` to the exact frontend origin, including protocol and port.
