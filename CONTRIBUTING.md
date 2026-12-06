# Contributing

Thanks for helping improve CivicSync. Keep changes focused and preserve the existing TanStack Start conventions.

## Local setup

1. Use Node.js 22.13.0 or newer and npm.
2. Run `npm ci`.
3. Copy `.env.example` to `.env` and set a private `GEMINI_API_KEY` if working on Gemini-backed features. Never commit `.env` or paste secrets into source code, screenshots, issues, or pull requests.
4. Run `npm run dev` to work on the app.

The local SQLite database is created on first server request. It is ignored by Git; back it up separately if you need to preserve local data.

## Project conventions

- Add routes under `src/routes/`; routes are file-based. Do not hand-edit `src/routeTree.gen.ts`.
- Keep database access in the server-only SQLite/data-function layer and keep Gemini calls server-side.
- Use real records and honest empty/loading/error states. Do not add fake counts, fake AI output, or fabricated screenshots.
- Update the README or relevant `docs/` page when behavior, setup, or architecture changes.
- No automated test script is currently defined. Run the available checks for the change and report the commands and actual results.

## Before opening a pull request

```sh
npm run lint
npm run build
```

Describe the motivation, behavior change, checks performed, and any limitations. Do not include local databases, secrets, or personal data.

## Git and Lovable

This repository is connected to Lovable. Keep the published branch in a working state; do not force-push or rewrite published history. Contributors should not commit or push on behalf of the repository owner without authorization.
