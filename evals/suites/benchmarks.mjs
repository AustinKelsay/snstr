import path from "node:path";
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSignedEvent, createTextNote } from "../../dist/nip01/event.js";
import { RelayPool } from "../../dist/nip01/relayPool.js";
import {
  decode as decodeNip19,
  encodeProfile,
  encodePublicKey,
} from "../../dist/nip19/index.js";
import {
  decrypt as decrypt44,
  encrypt as encrypt44,
} from "../../dist/nip44/index.js";
import {
  generateKeypair,
  verifySignatureSync,
} from "../../dist/utils/crypto.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

async function measureOpsPerSec(iterations, fn) {
  // Warmup
  for (let i = 0; i < Math.min(10, iterations); i++) {
    await fn(i);
  }
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    await fn(i);
  }
  const elapsedSec = Math.max((performance.now() - start) / 1000, 1e-6);
  return iterations / elapsedSec;
}

function runHeapCheckSubprocess(strfryUrl, cycles = 500) {
  const script = `
import { RelayPool } from ${JSON.stringify(path.join(REPO_ROOT, "dist/nip01/relayPool.js"))};
import { generateKeypair } from ${JSON.stringify(path.join(REPO_ROOT, "dist/utils/crypto.js"))};

const relayUrl = process.env.EVAL_STRFRY_URL;
const cycles = Number(process.env.EVAL_CYCLES || 500);
const keys = await generateKeypair();
const pool = new RelayPool([relayUrl], {
  relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
});
await pool.connect([relayUrl]);

// Warmup 25 cycles before baseline GC
for (let i = 0; i < 25; i++) {
  let resolveEose;
  const eoseP = new Promise((r) => (resolveEose = r));
  const h = await pool.subscribe(
    [relayUrl],
    [{ kinds: [1], authors: [keys.publicKey], limit: 1 }],
    {
      onEvent: () => {},
      onEose: () => resolveEose(),
      eoseTimeoutMs: 3000,
    },
  );
  await eoseP;
  h.close();
  await h.closed;
}

global.gc();
const heapBefore = process.memoryUsage().heapUsed;

for (let i = 0; i < cycles; i++) {
  let resolveEose;
  const eoseP = new Promise((r) => (resolveEose = r));
  const h = await pool.subscribe(
    [relayUrl],
    [{ kinds: [1], authors: [keys.publicKey], limit: 1 }],
    {
      onEvent: () => {},
      onEose: () => resolveEose(),
      eoseTimeoutMs: 3000,
    },
  );
  await eoseP;
  h.close();
  await h.closed;
}

await pool.close();
global.gc();
const heapAfter = process.memoryUsage().heapUsed;
const deltaMb = (heapAfter - heapBefore) / (1024 * 1024);
console.log(JSON.stringify({ cycles, heapBefore, heapAfter, sub_500_cycles_heap_delta_mb: deltaMb }));
`;

  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--expose-gc", "--input-type=module", "-e", script],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          EVAL_STRFRY_URL: strfryUrl,
          EVAL_CYCLES: String(cycles),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 60000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      let parsed = {};
      try {
        parsed = JSON.parse(
          stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "{}",
        );
      } catch {
        parsed = {};
      }
      resolve({
        exitCode: code,
        cycles: Number(parsed.cycles ?? 0),
        sub_500_cycles_heap_delta_mb: Number(
          parsed.sub_500_cycles_heap_delta_mb ?? NaN,
        ),
        stderr: stderr.slice(0, 400),
      });
    });
  });
}

export async function runBenchmarks(lab) {
  const { strfry, nostrRs, chaos } = lab.relays;
  await lab.chaosControl.reset();

  const alice = await generateKeypair();
  const bob = await generateKeypair();

  // ------------------------------------------------------------------
  // 1. Deterministic crypto & NIP-44 / NIP-19 throughput benchmarks
  // ------------------------------------------------------------------
  let cryptoErrors = 0;
  const sampleNote = await createSignedEvent(
    createTextNote("benchmark-verify-note", alice.privateKey),
    alice.privateKey,
  );
  const msg100B = "A".repeat(100);
  const msg4KB = "B".repeat(4096);
  const msg64KB = "C".repeat(60000);

  const signOps = await measureOpsPerSec(150, async (i) => {
    const ev = await createSignedEvent(
      createTextNote(`bench-sign-${i}`, alice.privateKey),
      alice.privateKey,
    );
    if (ev.id.length !== 64) cryptoErrors++;
  });

  const verifyOps = await measureOpsPerSec(250, () => {
    if (!verifySignatureSync(sampleNote.id, sampleNote.sig, sampleNote.pubkey)) {
      cryptoErrors++;
    }
  });

  const nip44_100b = await measureOpsPerSec(150, () => {
    const c = encrypt44(msg100B, alice.privateKey, bob.publicKey);
    const p = decrypt44(c, bob.privateKey, alice.publicKey);
    if (p !== msg100B) cryptoErrors++;
  });

  const nip44_4kb = await measureOpsPerSec(100, () => {
    const c = encrypt44(msg4KB, alice.privateKey, bob.publicKey);
    const p = decrypt44(c, bob.privateKey, alice.publicKey);
    if (p !== msg4KB) cryptoErrors++;
  });

  const nip44_64kb = await measureOpsPerSec(30, () => {
    const c = encrypt44(msg64KB, alice.privateKey, bob.publicKey);
    const p = decrypt44(c, bob.privateKey, alice.publicKey);
    if (p !== msg64KB) cryptoErrors++;
  });

  const nip19Ops = await measureOpsPerSec(500, () => {
    const npub = encodePublicKey(alice.publicKey);
    const nprof = encodeProfile({
      pubkey: alice.publicKey,
      relays: ["wss://relay.example.com"],
    });
    const d1 = decodeNip19(npub);
    const d2 = decodeNip19(nprof);
    if (d1.data !== alice.publicKey || d2.data.pubkey !== alice.publicKey) {
      cryptoErrors++;
    }
  });

  // ------------------------------------------------------------------
  // 2. Burst publish (50 events) to strfry + 3-relay fan-in dedupe (20 events)
  // ------------------------------------------------------------------
  const burstKeys = await generateKeypair();
  const burstEvents = [];
  for (let i = 0; i < 50; i++) {
    burstEvents.push(
      await createSignedEvent(
        createTextNote(`strfry-burst-${i}`, burstKeys.privateKey),
        burstKeys.privateKey,
      ),
    );
  }

  const fanInKeys = await generateKeypair();
  const fanInEvents = [];
  for (let i = 0; i < 20; i++) {
    fanInEvents.push(
      await createSignedEvent(
        createTextNote(`fanin-dedupe-${i}`, fanInKeys.privateKey),
        fanInKeys.privateKey,
      ),
    );
  }

  const relayEntries = [
    ["strfry", strfry.url],
    ["nostrRs", nostrRs.url],
    ["chaos", chaos.url],
  ];
  const allUrls = relayEntries.map(([, u]) => u);
  const normUrl = (u) => {
    try {
      return new URL(u).href;
    } catch {
      return u;
    }
  };
  const pool = new RelayPool(allUrls, {
    relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
  });

  let burstAccepted = 0;
  let burstMs = 0;
  let fanInPublishOkCount = 0;
  const fanInPublishAcceptedByRelay = {
    strfry: 0,
    nostrRs: 0,
    chaos: 0,
  };
  const fanInPerRelayFetched = {
    strfry: 0,
    nostrRs: 0,
    chaos: 0,
  };
  let fanInReceived = 0;
  let fanInDuplicates = 0;
  let fanInMs = 0;

  try {
    await pool.connect(allUrls);

    const burstStart = performance.now();
    const burstReports = await Promise.all(
      burstEvents.map((ev) => pool.publish([strfry.url], ev, { timeout: 5000 })),
    );
    burstMs = performance.now() - burstStart;
    burstAccepted = burstReports.filter((r) => r.ok).length;

    // Publish 20 shared events to ALL 3 relays and inspect every PublishReport
    const fanInReports = await Promise.all(
      fanInEvents.map((ev) =>
        pool.publish(allUrls, ev, { timeout: 5000, minSuccess: 3 }),
      ),
    );
    fanInPublishOkCount = fanInReports.filter((r) => r.ok).length;
    const normTargets = new Map(
      relayEntries.map(([name, url]) => [normUrl(url), name]),
    );
    for (const report of fanInReports) {
      const acceptedSet = new Set((report.accepted ?? []).map(normUrl));
      for (const [normTarget, name] of normTargets.entries()) {
        if (acceptedSet.has(normTarget)) {
          fanInPublishAcceptedByRelay[name] += 1;
        }
      }
    }

    // Verify each of the 3 relays individually stored all 20 expected events
    const expectedIds = new Set(fanInEvents.map((e) => e.id));
    for (const [name, url] of relayEntries) {
      const singleRelayEvents = await pool.fetchMany(
        [url],
        [{ kinds: [1], authors: [fanInKeys.publicKey], limit: 50 }],
        { timeout: 5000 },
      );
      const uniqueStored = new Set(
        singleRelayEvents
          .map((e) => e.id)
          .filter((id) => expectedIds.has(id)),
      );
      fanInPerRelayFetched[name] = uniqueStored.size;
    }

    const seenIds = new Set();
    const fanInStart = performance.now();
    const fetched = await pool.fetchMany(
      allUrls,
      [{ kinds: [1], authors: [fanInKeys.publicKey], limit: 50 }],
      { timeout: 5000 },
    );
    fanInMs = performance.now() - fanInStart;
    for (const ev of fetched) {
      if (!expectedIds.has(ev.id)) continue;
      if (seenIds.has(ev.id)) {
        fanInDuplicates += 1;
      } else {
        seenIds.add(ev.id);
      }
    }
    fanInReceived = seenIds.size;
  } finally {
    await pool.close();
  }

  // ------------------------------------------------------------------
  // 3. 500-cycle subscription heap leak check (isolated subprocess w/ --expose-gc)
  // ------------------------------------------------------------------
  const memory = await runHeapCheckSubprocess(strfry.url, 500);

  return {
    crypto: {
      errors: cryptoErrors,
      sign_event_ops_sec: signOps,
      verify_sig_ops_sec: verifyOps,
      nip44_100b_ops_sec: nip44_100b,
      nip44_4kb_ops_sec: nip44_4kb,
      nip44_64kb_ops_sec: nip44_64kb,
      nip19_roundtrip_ops_sec: nip19Ops,
    },
    pool: {
      burstAttempted: 50,
      burstAccepted,
      strfry_burst_50_ms: burstMs,
      fanInExpected: 20,
      fanInPublishOkCount,
      fanInPublishAcceptedByRelay,
      fanInPerRelayFetched,
      fanInReceived,
      fanInDuplicates,
      fanin_3relay_dedupe_ms: fanInMs,
    },
    memory,
  };
}
