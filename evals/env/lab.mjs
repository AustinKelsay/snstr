#!/usr/bin/env node
/**
 * Hermetic Local Relay Lab launcher for snstr evals.
 *
 * Boots:
 *  - strfry (pinned Docker image, ephemeral tmpfs DB, loopback ephemeral port)
 *  - nostr-rs-relay (pinned Docker image, ephemeral tmpfs DB, loopback ephemeral port)
 *  - chaos-relay (local Go binary with NIP-01/09/11/20/42/70/86 + /control API)
 * And verifies the independent `nak` CLI oracle is available.
 *
 * Tears down ONLY the Docker Compose project and child process spawned by this instance.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ENV_DIR = __dirname;
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const COMPOSE_FILE = path.join(ENV_DIR, "docker-compose.yml");
export const CHAOS_DIR = path.join(ENV_DIR, "chaos-relay");
export const CHAOS_BIN = path.join(CHAOS_DIR, "chaos-relay");

export const PINNED_NAK_MODULE = "github.com/fiatjaf/nak@v0.23.0";

export const PINNED_IMAGES = {
  strfry:
    "ghcr.io/hoytech/strfry@sha256:413f3a2fd63034ddda351c9d15b2ab12518d118be1f0799ab8503048b7511c8d",
  nostrRs:
    "scsibug/nostr-rs-relay@sha256:48d54c2d2781577cf3ed2951112f0953dc2c5e7c9d2ea20c64e8c0fa37d16e4d",
};

function runSync(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  }).trim();
}

export function resolveNakBinary({ autoInstall = true } = {}) {
  const candidates = [];
  if (process.env.NAK_BIN) candidates.push(process.env.NAK_BIN);
  try {
    const found = runSync("which", ["nak"]);
    if (found) candidates.push(found);
  } catch {
    // not in PATH
  }
  try {
    const gopath = runSync("go", ["env", "GOPATH"]);
    if (gopath) {
      candidates.push(path.join(gopath, "bin", "nak"));
    }
  } catch {
    // go not available
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      const version = runSync(candidate, ["--version"]);
      return { path: candidate, version };
    }
  }

  if (autoInstall) {
    execFileSync("go", ["install", PINNED_NAK_MODULE], {
      stdio: "inherit",
    });
    const gopath = runSync("go", ["env", "GOPATH"]);
    const installed = path.join(gopath, "bin", "nak");
    if (fs.existsSync(installed)) {
      const version = runSync(installed, ["--version"]);
      return { path: installed, version };
    }
  }

  throw new Error(
    `nak binary not found. Install via \`go install ${PINNED_NAK_MODULE}\`.`,
  );
}

export function ensureChaosRelayBinary() {
  const mainGo = path.join(CHAOS_DIR, "main.go");
  const goMod = path.join(CHAOS_DIR, "go.mod");
  let needsBuild = !fs.existsSync(CHAOS_BIN);
  if (!needsBuild) {
    const binMtime = fs.statSync(CHAOS_BIN).mtimeMs;
    const srcMtime = Math.max(
      fs.statSync(mainGo).mtimeMs,
      fs.statSync(goMod).mtimeMs,
    );
    if (srcMtime > binMtime) {
      needsBuild = true;
    }
  }

  if (needsBuild) {
    execFileSync("go", ["build", "-o", CHAOS_BIN, "."], {
      cwd: CHAOS_DIR,
      stdio: "pipe",
    });
  }
  return CHAOS_BIN;
}

function parseComposePort(output) {
  // Output looks like "127.0.0.1:54321"
  const line = output.trim().split(/\r?\n/)[0]?.trim() ?? "";
  const match = line.match(/:(\d+)$/);
  if (!match) {
    throw new Error(`Unable to parse published port from: ${JSON.stringify(output)}`);
  }
  return Number(match[1]);
}

async function waitForRelayReady(httpUrl, { timeoutMs = 20000, label = "relay" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(httpUrl, {
        headers: { Accept: "application/nostr+json" },
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const doc = await res.json();
        if (doc && typeof doc === "object") {
          return doc;
        }
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${label} at ${httpUrl}: ${lastError}`);
}

async function spawnChaosRelay({ onSpawn } = {}) {
  const bin = ensureChaosRelayBinary();
  const child = spawn(bin, ["-host", "127.0.0.1", "-port", "0"], {
    cwd: CHAOS_DIR,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let spawnFailed = false;
  let settled = false;

  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString();
  });

  const banner = await new Promise((resolve, reject) => {
    let stdoutBuf = "";
    const cleanup = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onError);
      child.stdout.off("data", onStdout);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const timer = setTimeout(() => {
      fail(
        new Error(
          `chaos-relay did not emit readiness banner within 10s (stderr: ${stderrBuf})`,
        ),
      );
    }, 10000);

    const onError = (err) => {
      spawnFailed = true;
      fail(
        new Error(
          `Failed to spawn chaos-relay (${bin}): ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    };
    const onExit = (code, sig) => {
      fail(
        new Error(
          `chaos-relay exited early (code=${code}, sig=${sig}, stderr=${stderrBuf})`,
        ),
      );
    };
    const onStdout = (chunk) => {
      stdoutBuf += chunk.toString();
      const nl = stdoutBuf.indexOf("\n");
      if (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        try {
          const parsed = JSON.parse(line);
          if (parsed && parsed.ready && parsed.port) {
            if (settled) return;
            settled = true;
            cleanup();
            child.on("error", () => {});
            resolve(parsed);
          }
        } catch (err) {
          fail(
            new Error(
              `Invalid chaos-relay banner ${JSON.stringify(line)}: ${err}`,
            ),
          );
        }
      }
    };

    child.once("error", onError);
    child.once("exit", onExit);
    child.stdout.on("data", onStdout);
    onSpawn?.(child, () => spawnFailed);
  });

  return { child, banner };
}

export function collectToolVersions() {
  const safe = (cmd, args) => {
    try {
      return runSync(cmd, args);
    } catch {
      return "unavailable";
    }
  };
  return {
    platform: `${os.platform()}/${os.arch()}`,
    node: process.version,
    bun: safe("bun", ["-v"]),
    go: safe("go", ["version"]),
    docker: safe("docker", ["info", "--format", "{{.ServerVersion}}"]),
  };
}

export async function startLab({ autoInstallNak = true } = {}) {
  const nak = resolveNakBinary({ autoInstall: autoInstallNak });
  const projectName = `snstr-eval-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;

  let composeStarted = false;
  let chaosChild = null;
  let chaosSpawnFailed = () => false;
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);

    const chaosRunning =
      chaosChild &&
      Boolean(chaosChild.pid) &&
      !chaosSpawnFailed() &&
      chaosChild.exitCode === null &&
      chaosChild.signalCode === null &&
      !chaosChild.killed;
    if (chaosRunning) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            chaosChild.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 3000);
        chaosChild.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
        try {
          if (!chaosChild.kill("SIGTERM")) {
            clearTimeout(killTimer);
            resolve();
          }
        } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }

    if (composeStarted) {
      try {
        execFileSync(
          "docker",
          [
            "compose",
            "-f",
            COMPOSE_FILE,
            "-p",
            projectName,
            "down",
            "-v",
            "--remove-orphans",
            "--timeout",
            "5",
          ],
          { cwd: ENV_DIR, stdio: "pipe" },
        );
      } catch {
        // Best effort teardown on shutdown
      }
    }
  };

  const onSignal = () => {
    void stop().finally(() => process.exit(130));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    // 1. Start Docker relays (isolated compose project, ephemeral tmpfs DBs, loopback ephemeral ports).
    // Mark composeStarted BEFORE invoking `up` so partial failures always tear down created containers/networks.
    composeStarted = true;
    execFileSync(
      "docker",
      ["compose", "-f", COMPOSE_FILE, "-p", projectName, "up", "-d"],
      { cwd: ENV_DIR, stdio: "pipe" },
    );

    const strfryPort = parseComposePort(
      runSync("docker", [
        "compose",
        "-f",
        COMPOSE_FILE,
        "-p",
        projectName,
        "port",
        "strfry",
        "7777",
      ]),
    );
    const nostrRsPort = parseComposePort(
      runSync("docker", [
        "compose",
        "-f",
        COMPOSE_FILE,
        "-p",
        projectName,
        "port",
        "nostr-rs-relay",
        "8080",
      ]),
    );

    // 2. Start local Go chaos-relay; register handle immediately on spawn so bad-banner/timeout always kills it.
    const chaos = await spawnChaosRelay({
      onSpawn: (child, isSpawnFailed) => {
        chaosChild = child;
        chaosSpawnFailed = isSpawnFailed;
      },
    });

    const relays = {
      strfry: {
        port: strfryPort,
        url: `ws://127.0.0.1:${strfryPort}`,
        httpUrl: `http://127.0.0.1:${strfryPort}`,
      },
      nostrRs: {
        port: nostrRsPort,
        url: `ws://127.0.0.1:${nostrRsPort}`,
        httpUrl: `http://127.0.0.1:${nostrRsPort}`,
      },
      chaos: {
        port: chaos.banner.port,
        url: chaos.banner.url,
        httpUrl: chaos.banner.httpUrl,
      },
    };

    // 3. Deterministic startup health checks via NIP-11 HTTP JSON
    const [strfryInfo, nostrRsInfo, chaosInfo] = await Promise.all([
      waitForRelayReady(relays.strfry.httpUrl, { label: "strfry" }),
      waitForRelayReady(relays.nostrRs.httpUrl, { label: "nostr-rs-relay" }),
      waitForRelayReady(relays.chaos.httpUrl, { label: "chaos-relay" }),
    ]);

    const chaosControl = {
      async reset() {
        const res = await fetch(`${relays.chaos.httpUrl}/control/reset`, {
          method: "POST",
        });
        if (!res.ok) throw new Error(`chaos reset failed: HTTP ${res.status}`);
        return res.json();
      },
      async setConfig(config, sessionId) {
        const res = await fetch(`${relays.chaos.httpUrl}/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "setConfig",
            sessionId: sessionId ?? "",
            config,
          }),
        });
        if (!res.ok) throw new Error(`chaos setConfig failed: HTTP ${res.status}`);
        return res.json();
      },
      async sendMalformed(frame = "{malformed-chaos-frame", sessionId) {
        const res = await fetch(`${relays.chaos.httpUrl}/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "sendMalformed",
            sessionId: sessionId ?? "",
            frame,
          }),
        });
        if (!res.ok) {
          throw new Error(`chaos sendMalformed failed: HTTP ${res.status}`);
        }
        return res.json();
      },
      async dropAll(sessionId) {
        const res = await fetch(`${relays.chaos.httpUrl}/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "dropAll",
            sessionId: sessionId ?? "",
          }),
        });
        if (!res.ok) throw new Error(`chaos dropAll failed: HTTP ${res.status}`);
        return res.json();
      },
      async health() {
        const res = await fetch(`${relays.chaos.httpUrl}/health`);
        if (!res.ok) throw new Error(`chaos health failed: HTTP ${res.status}`);
        return res.json();
      },
    };

    return {
      projectName,
      relays,
      relayInfo: {
        strfry: strfryInfo,
        nostrRs: nostrRsInfo,
        chaos: chaosInfo,
      },
      nak,
      chaosControl,
      fingerprint() {
        return {
          ...collectToolVersions(),
          nak: nak.version,
          images: PINNED_IMAGES,
        };
      },
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function runCliProbe() {
  const lab = await startLab();
  try {
    // Independent oracle probe via `nak event` + `nak req` across strfry
    const secKey = "01".repeat(32);
    const created = runSync(lab.nak.path, [
      "event",
      "--sec",
      secKey,
      "-k",
      "1",
      "-c",
      "snstr-eval-lab-probe",
      lab.relays.strfry.url,
    ]);
    const verified = runSync(lab.nak.path, ["verify"], { input: created });
    const parsedProbe = JSON.parse(created);
    const fetched = runSync(lab.nak.path, [
      "req",
      "-i",
      parsedProbe.id,
      lab.relays.strfry.url,
    ]);
    const fetchedEvent = JSON.parse(fetched.split(/\r?\n/)[0]);
    if (fetchedEvent.id !== parsedProbe.id) {
      throw new Error("Oracle probe readback mismatch");
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          projectName: lab.projectName,
          relays: lab.relays,
          relayNames: {
            strfry: lab.relayInfo.strfry.name,
            nostrRs: lab.relayInfo.nostrRs.name,
            chaos: lab.relayInfo.chaos.name,
          },
          nak: lab.nak,
          probeEventId: parsedProbe.id,
          probeVerified: verified === "" || verified.includes(parsedProbe.id),
          fingerprint: lab.fingerprint(),
        },
        null,
        2,
      ),
    );
  } finally {
    await lab.stop();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes("--probe")) {
    runCliProbe().catch((err) => {
      console.error("[lab] probe failed:", err);
      process.exit(1);
    });
  } else {
    console.log("Usage: node evals/env/lab.mjs --probe");
  }
}
