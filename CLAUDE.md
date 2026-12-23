# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

SNSTR (Secure Nostr Software Toolkit for Renegades) is a pure-ESM, zero-polyfill TypeScript library for the Nostr protocol (Node >= 22 LTS, browsers, React Native, Bun, Deno, Edge). It implements 23 NIPs with modular subpath exports (`snstr`, `snstr/client`, `snstr/pool`, `snstr/relay`, `snstr/signer`, `snstr/nip02`..`snstr/nip86`, `snstr/testing`).

## Agent skills

### Issue tracker

Issues and PRDs live in GitHub Issues; external PRs are not a triage request surface. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default Matt Pocock skill label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repo with root `GLOSSARY.md` and root `docs/adr/` decisions. See `docs/agents/domain.md`.

## Essential Commands

### Build and Development
```bash
npm run build                    # Clean and compile pure ESM + .d.ts to dist/
npm run build:examples           # Typecheck all 27 examples against dist/
npm run typecheck                # Strict TS typecheck over src/ and tests/
npm run pack:verify              # Verify exports, universal runtime purity (0 Node built-ins / no process), and tarball consumer install
npm run lint                     # Run ESLint 10 across src/, tests/, examples/
npm run format                   # Format code with Prettier 3
```

### Testing
```bash
npm test                         # Run the routine Vitest lane
npm run test:slow                # Run security/performance load tests
npm run test:all                 # Run the complete routine + slow inventory
npm run test:watch               # Run routine tests in watch mode
npm run test:coverage            # Generate routine coverage
npm run test:coverage:all        # Generate complete coverage for review/CI
npx vitest run tests/nip01       # Run tests for a specific NIP directory
```

### Examples
```bash
npm run example                  # Run examples/basic-example.ts
npx tsx examples/nip46/remote-signing.ts
npx tsx examples/nip47/wallet-connect.ts
```

## Architecture Overview

### Core Components

**Main Client Stack:**
- `NostrClient` & `createClient()` (`src/nip01/client.ts`) — Signer-first high-level client composing `RelayPool` + optional `Signer` (`LocalKeySigner`, `Nip07Signer`, `Nip46Signer`, or custom)
- `RelayPool` (`src/nip01/relayPool.ts`) — Sole multi-relay coordinator (`PublishReport`, `SubscriptionHandle`, `stream()`, `fetchMany()`, `fetchOne()`, deduplication, `AbortSignal`)
- `Relay` (`src/nip01/relay.ts`) — Individual relay connection strictly implementing `RelayInterface` with `RelayStatus`, per-instance `webSocket`, `AbortSignal`, and `Disposable`
- `Signer` (`src/signer/index.ts`) — Universal `LocalKeySigner`, `Nip07Signer`, `Nip46Signer`

**Key Architecture Patterns:**
- Each NIP lives in `src/nipXX/` and is exported via both `src/index.ts` and `package.json#exports` (`snstr/nipXX`)
- All universal crypto runs synchronously/universally on `@noble/curves` v2, `@noble/hashes` v2, `@noble/ciphers` v2, and `@scure/base` v2 (zero Node built-ins or `crypto-js`)
- Shared utilities in `src/utils/` and `src/types/`
- Security validation via `src/utils/security-validator.ts` and `src/nip01/validation.ts`

### Rate Limiting and Security

- Built-in sliding-window rate limiting on `NostrClient` (`ClientRateLimits` for `subscribe`, `publish`, `fetch`)
- Security validation for all inputs via `src/utils/security-validator.ts`
- Comprehensive event signature verification (synchronous `verifySignatureSync` when inside sync paths like NIP-17)

### Testing Infrastructure

- Vitest 5 in Node >= 22 environment
- Ephemeral `NostrRelay` (`snstr/testing`) with in-memory transport fallback and optional `ws` TCP mode
- Integration tests and security/performance suites organized by NIP under `tests/nipXX/`

## Development Guidelines

### Code Organization
- Follow existing NIP directory structure (`src/nipXX/`)
- Export public APIs through `src/index.ts` and `package.json#exports`
- Use TypeScript strict mode (`NodeNext` ESM with `.js` relative import specifiers)
- Keep all modules outside `src/testing/` and `src/utils/ephemeral-relay*` 100% universal (no Node built-ins, no unguarded `process.env`, no bare `.unref()` — use `maybeUnref`)

### Security Requirements
- Never expose private keys in logs or error messages
- All user inputs must go through security validation
- Use the existing security validator for input sanitization

### Testing Requirements
- All new features and bug fixes require tests
- Use `NostrRelay` (`snstr/testing`) for offline relay-dependent tests
- Follow the test organization pattern (`tests/nipXX/`)

### Example Guidelines
- Keep examples self-contained, offline-runnable (using `NostrRelay` or injected `fetch`/`webSocket`), and listed in `examples/README.md`
- Ensure `npm run build:examples` and `npm run lint` pass with zero errors

## Dependencies and Build System

- **TypeScript 5.9** — Compiled to pure ESM in `dist/` (`"type": "module"`, `"sideEffects": false`)
- **Vitest 5** — Testing framework
- **ESLint 10 + Prettier 3** — Code quality and formatting
- **Noble v2 & Scure v2** — Cryptographic operations (`@noble/curves`, `@noble/hashes`, `@noble/ciphers`, `@scure/base`)
- **Native WebSocket** — Built into Node 22+, browsers, RN, Bun, Deno, Edge (plus per-instance `webSocket` injection)
