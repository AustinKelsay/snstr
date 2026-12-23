# SNSTR Eval Framework & Hermetic Local Relay Lab

Hermetic, oracle-backed evaluation harness measuring real `snstr` protocol compliance, chaos/fault resilience, performance, runtime portability (Node, Bun, headless Ardia browser), downstream consumer compatibility, and runnable documentation examples.

## Quick Commands

| Command | Network / Docker | Purpose |
| --- | --- | --- |
| `npm run eval:validate` | Offline (CI-safe) | Verifies manifests, env definitions, adversarial grader calibration (0 false passes / 0 false misses across `known-good`, `empty`, and `plausible-wrong`), and `evals/scorecard.json` Schema v1. |
| `npm run eval:run` | Local Docker + Go + `nak` | Boots the Hermetic Local Relay Lab, executes all 5 suites resumably into gitignored `evals/results/<run-id>/`, and prints hard-gate + soft-metric summaries. |
| `npm run eval:compare` | Offline | Provenance-checked comparison of the latest run against `evals/baseline.json` (rejects mismatched suite/grader digests unless `--force`). |
| `node evals/env/lab.mjs --probe` | Local Docker + Go + `nak` | Boots the 3-relay lab, runs one independent `nak` oracle probe, and cleanly tears down only its own containers/process. |

### Runner Flags

```sh
# Resume an interrupted run without re-executing completed suites
node evals/run.mjs --resume <run-id>

# Run a single suite
node evals/run.mjs --suites nip-compliance

# Emit committed scorecard and baseline pinned to HEAD
node evals/run.mjs --write-scorecard --write-baseline
```

## Hermetic Local Relay Lab (`evals/env/`)

Every live run boots an isolated stack from empty state with ephemeral tmpfs storage and loopback-only ephemeral ports:

1. **`strfry`** (`ghcr.io/hoytech/strfry`, digest-pinned, tmpfs LMDB)
2. **`nostr-rs-relay`** (`scsibug/nostr-rs-relay`, digest-pinned, tmpfs SQLite)
3. **`chaos-relay`** (`evals/env/chaos-relay/`, Go 1.27 binary compiled locally) — real TCP HTTP + WebSocket Nostr relay with BIP-340 Schnorr verification, NIP-01/09/11/20/42/70/86, NIP-98 HTTP auth, and HTTP `/control` API for deterministic fault injection
4. **`nak`** CLI independent reference oracle for event verification, NIP-04/44 crypto interop, NIP-11 relay info, and NIP-19/21 cross-checks

Teardown stops only the Docker Compose project and child process spawned by the run.

## Suites (24 Deterministic Hard Gates + Soft Metrics)

1. **`nip-compliance` (10 hard gates):** NIP-01 mixed-relay tie-break (replaceable & addressable, both arrival orders), NIP-09 deletion + unauthorized deletion block, NIP-11 HTTP info + `nak relay` check, NIP-17/44/04 bidirectional `nak` interop, NIP-19/21 bidirectional `nak` check, NIP-42 AUTH challenge/sign/retry, NIP-46 Bunker + RemoteSignerClient over real `strfry`, NIP-47 NWC over real `strfry`, NIP-70 protected event rejection + author-only AUTH, NIP-86 JSON-RPC + NIP-98 HTTP auth.
2. **`chaos-lifecycle` (5 hard gates):** Mixed 5-relay `PublishReport` partition (healthy `strfry`, slow-EOSE `chaos-relay`, `CLOSED auth-required:`, `OK false rate-limited:`, blackhole TCP), mid-stream malformed ingress & disconnect/reconnect recovery, zero-handle-leak natural exit code 0 under **Node** and **Bun**, and real headless **Ardia** browser ESM + WebCrypto + native WebSocket round-trip against `strfry`.
3. **`benchmarks` (3 hard gates + 9 soft metrics):** `signEvent`, `verifySignature`, NIP-44 (100B / 4KB / 64KB), NIP-19 round-trip ops/sec, 50-event burst to `strfry`, 3-relay fan-in dedupe, and 500-cycle subscription heap leak check (`--expose-gc`).
4. **`consumer-contracts` (4 hard gates):** Packs local `snstr` tarball, installs into a disposable temp copy of `nostr-agent-interface` (never mutating the original repo), runs NAI's test suite, runs live local-relay publish/readback, and asserts zero git mutation on the source repo.
5. **`docs-examples` (2 hard gates):** Typechecks `examples/` (`npm run build:examples`), executes all 27 runnable examples with exit code 0, and verifies core docs snippets live against `strfry`.

## Requirements for Live Runs

- Node.js >= 22, Bun, Go 1.27, Docker Desktop/Engine, `nak` (`go install github.com/fiatjaf/nak@latest`), and Ardia (`CHROME_BIN=/Users/plebdev/.local/bin/ardia-automation` on macOS).
- CI only runs `npm run eval:validate` (offline, zero Docker/network cost).
