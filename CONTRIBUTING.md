# Contributing to Claude Context Dashboard

Thanks for your interest in improving this project.

## Development setup

1. Install dependencies:

```bash
npm install
```

2. Create local env files:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

3. Start local development:

```bash
npm run dev
```

## Project structure

- `backend/`: proxy server and SSE event stream
- `frontend/`: dashboard UI
- `shared/`: shared TypeScript types

## Contribution workflow

1. Create a focused branch from `master`.
2. Keep changes scoped to one concern.
3. Run validation before opening a PR.
4. Open a PR with a clear summary and test notes.

## Validation checklist

Run these before submitting:

```bash
npm run typecheck
npm run build
```

If your change affects the dashboard UX, also verify manually in the browser (connected state, empty state, and error state).

## Pull request checklist

- Explain why the change is needed.
- Describe what changed.
- Include verification steps/results.
- Link related issue(s) when applicable.

## Commit messages

Use clear, concise commit messages that describe intent (why), not only file changes.

## Security issues

Please do **not** report security vulnerabilities in public issues. Follow [`SECURITY.md`](./SECURITY.md).
