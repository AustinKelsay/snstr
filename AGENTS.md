# Repository Guidelines

## Project Structure & Module Organization

- `src/` — pure ESM TypeScript library code by NIP in `src/nipXX/` (e.g., `src/nip46/`). Core client stack lives in `src/nip01/{relay,relayPool,client}.ts` and `src/signer/`. Shared types in `src/types/`, utilities in `src/utils/`. Export surfaces in `src/index.ts` and `package.json#exports`.
- `tests/` — Vitest 5 tests mirror `src/` by NIP (`tests/nipXX/`) plus focused tests like `tests/utils/*.test.ts`.
- `examples/` — runnable TypeScript examples covering core APIs and all 23 supported NIPs (`npm run build:examples`).
- `dist/` — compiled ESM output; do not edit.
- `scripts/` — helper scripts (e.g., `scripts/verify-pack.mjs`, `scripts/promote-to-main.sh`).

## Build, Test, and Development Commands

- `npm ci` — install dependencies from `package-lock.json` (requires Node >= 22 LTS).
- `npm run build` — clean and compile ESM TypeScript to `dist/`.
- `npm run build:examples` — typecheck all examples against the built `dist/` package exports.
- `npm run typecheck` — strict TypeScript check across `src/` and `tests/`.
- `npm run pack:verify` — verify `package.json#exports`, universal runtime purity (0 Node built-ins, `process`-free imports), and isolated ESM consumer install/typecheck.
- `npm test` | `npm run test:watch` | `npm run test:coverage` — run the routine Vitest lane, watch mode, or coverage.
- `npm run test:slow` | `npm run test:all` | `npm run test:coverage:all` — run the security/performance lane or complete test/coverage suite.
- `npm run lint` — ESLint 10 (`@typescript-eslint`) over `src/`, `tests/`, `examples/`.
- `npm run format` | `npm run format:check` — Prettier 3 for `src/`, `tests/`, `examples/`.
- `npm run example` | `npx tsx examples/<path>.ts` — run examples; default is `examples/basic-example.ts`.
- `npm run promote` — maintainers: promote `staging` → `main`.

## Coding Style & Naming Conventions

- Language: TypeScript (strict, `NodeNext` ESM). Prefer explicit types; avoid `any`.
- Formatting: Prettier, 2-space indent; run `npm run format` before pushing.
- Linting: ESLint 10 flat config (`eslint.config.mjs`); intentionally unused vars prefixed with `_`.
- Naming: `camelCase` for variables/functions; `PascalCase` for types/classes. New NIP code goes under `src/nipXX/` and is exported via `src/index.ts` and `package.json#exports`.

## Testing Guidelines

- Framework: Vitest 5, Node 22+ environment.
- Naming: `*.test.ts` or `*.spec.ts`; mirror the `src/` layout.
- Coverage: keep or improve; use `npm run test:coverage:all` before review so slow-lane files remain covered.
- Use test vectors and the ephemeral `NostrRelay` (`snstr/testing`); never include real credentials.

## Commit & Pull Request Guidelines

- Commits: Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`), imperative and concise.
- Branches: create from `staging` using `feature/<name>` or `fix/<name>`; PRs target `staging`.
- PR checklist: clear what/why, linked issues (e.g., `#123`), tests and examples updated if behavior changes. Run `npm run lint && npm run typecheck && npm run test:all && npm run build && npm run build:examples && npm run pack:verify` before opening.

## Security & Configuration Tips

- Do not commit private keys, secrets, or real credentials.
- Prefer `.env` files ignored by Git; document required vars in examples or readme.
- Keep all library modules outside `src/testing/` and `src/utils/ephemeral-relay*` universal (no Node built-ins, no unguarded `process.env`, no bare `.unref()`).

## Agent-Specific Notes

- This AGENTS.md applies repo-wide. A deeper `AGENTS.md` overrides within its folder subtree. Follow the structure and style above when adding files and exports.
