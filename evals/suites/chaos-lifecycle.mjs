import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSignedEvent, createTextNote } from "../../dist/nip01/event.js";
import { Relay } from "../../dist/nip01/relay.js";
import { RelayPool } from "../../dist/nip01/relayPool.js";
import { NostrRelay } from "../../dist/testing/index.js";
import { RelayEvent } from "../../dist/types/nostr.js";
import { generateKeypair } from "../../dist/utils/crypto.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const ARDIA_BIN =
  process.env.CHROME_BIN ||
  path.join(os.homedir(), ".local", "bin", "ardia-automation");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function startTcpBlackhole() {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    // Intentionally accept TCP and never respond
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `ws://127.0.0.1:${port}`,
    async close() {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export function runLifecycleSubprocess(runtimeBin, relayUrls, timeoutMs = 15000) {
  const script = `
import { RelayPool } from ${JSON.stringify(path.join(REPO_ROOT, "dist/nip01/relayPool.js"))};
import { createSignedEvent, createTextNote } from ${JSON.stringify(path.join(REPO_ROOT, "dist/nip01/event.js"))};
import { generateKeypair } from ${JSON.stringify(path.join(REPO_ROOT, "dist/utils/crypto.js"))};

const urls = JSON.parse(process.env.EVAL_RELAY_URLS);
const keys = await generateKeypair();
const note = await createSignedEvent(
  createTextNote("clean-exit-probe-" + Date.now(), keys.privateKey),
  keys.privateKey,
);
const pool = new RelayPool(urls, {
  relayOptions: { autoReconnect: false, connectionTimeout: 350 },
});
const report = await pool.publish(urls, note, { timeout: 500, minSuccess: 1 });
const fetched = await pool.fetchMany(
  urls,
  [{ ids: [note.id] }],
  { timeout: 1500, eoseTimeoutMs: 500 },
);
await pool.close();
console.log(JSON.stringify({
  publishedOk: report.ok,
  accepted: report.accepted.length,
  fetchedCount: fetched.length,
}));
// Intentionally do NOT call process.exit() — natural event-loop drain proves zero leaked handles!
`;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const args =
      path.basename(runtimeBin) === "bun"
        ? ["-e", script]
        : ["--input-type=module", "-e", script];
    const child = spawn(runtimeBin, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, EVAL_RELAY_URLS: JSON.stringify(relayUrls) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, timeoutMs);

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      let parsed = {};
      try {
        const lastLine = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "{}";
        parsed = JSON.parse(lastLine);
      } catch {
        parsed = {};
      }
      resolve({
        exitCode: code,
        timedOut,
        naturalExit: !timedOut && code === 0,
        publishedOk: Boolean(parsed.publishedOk),
        fetchedCount: Number(parsed.fetchedCount ?? 0),
        durationMs: Date.now() - started,
        stderr: stderr.slice(0, 500),
      });
    });
  });
}

export async function runArdiaBrowserCheck(strfryUrl, executable = ARDIA_BIN) {
  const started = Date.now();
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "snstr-ardia-eval-"));
  let resolveResult;
  const resultPromise = new Promise((r) => (resolveResult = r));

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <script type="importmap">
  {
    "imports": {
      "@noble/ciphers/": "/node_modules/@noble/ciphers/",
      "@noble/curves/": "/node_modules/@noble/curves/",
      "@noble/hashes/": "/node_modules/@noble/hashes/",
      "@scure/base": "/node_modules/@scure/base/index.js",
      "light-bolt11-decoder": "/node_modules/light-bolt11-decoder/index.js"
    }
  }
  </script>
</head>
<body>
<script type="module">
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e.error)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push(String(e.reason)));

  try {
    const [{ generateKeypair, verifySignature }, { createSignedEvent, createTextNote }, { encrypt, decrypt }, { RelayPool }] = await Promise.all([
      import("/dist/utils/crypto.js"),
      import("/dist/nip01/event.js"),
      import("/dist/nip44/index.js"),
      import("/dist/nip01/relayPool.js"),
    ]);

    const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("snstr-ardia"));
    const webCryptoOk = digestBuf.byteLength === 32;

    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const secret = "ardia-browser-nip44-roundtrip";
    const cipher = encrypt(secret, alice.privateKey, bob.publicKey);
    const plain = decrypt(cipher, bob.privateKey, alice.publicKey);
    const nip44Ok = plain === secret;

    const note = await createSignedEvent(
      createTextNote("published-from-headless-ardia", alice.privateKey),
      alice.privateKey,
    );
    const sigOk = await verifySignature(note.id, note.sig, note.pubkey);

    const relayUrl = ${JSON.stringify(strfryUrl)};
    const pool = new RelayPool([relayUrl], {
      relayOptions: { autoReconnect: false, connectionTimeout: 4000 },
    });
    const report = await pool.publish([relayUrl], note, { timeout: 4000 });
    const fetched = await pool.fetchMany([relayUrl], [{ ids: [note.id] }], { timeout: 4000 });
    await pool.close();

    await fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        browserOk: Boolean(report.ok && sigOk && fetched.some((e) => e.id === note.id) && pageErrors.length === 0),
        webCryptoOk,
        nip44Ok,
        wsRoundTripOk: Boolean(report.ok && fetched.some((e) => e.id === note.id)),
        pageErrorsCount: pageErrors.length,
        pageErrors,
        publishedEventId: note.id,
        userAgent: navigator.userAgent,
      }),
    });
  } catch (err) {
    await fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        browserOk: false,
        webCryptoOk: false,
        nip44Ok: false,
        wsRoundTripOk: false,
        pageErrorsCount: pageErrors.length + 1,
        pageErrors: [...pageErrors, String(err && err.stack ? err.stack : err)],
        publishedEventId: "",
        userAgent: navigator.userAgent,
      }),
    });
  }
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && reqUrl.pathname === "/result") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
        try {
          resolveResult(JSON.parse(body));
        } catch (err) {
          resolveResult({
            browserOk: false,
            pageErrorsCount: 1,
            pageErrors: [String(err)],
          });
        }
      });
      return;
    }

    if (reqUrl.pathname === "/" || reqUrl.pathname === "/test.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (
      reqUrl.pathname.startsWith("/dist/") ||
      reqUrl.pathname.startsWith("/node_modules/")
    ) {
      const target = path.resolve(REPO_ROOT, "." + reqUrl.pathname);
      if (
        (target.startsWith(path.join(REPO_ROOT, "dist") + path.sep) ||
          target.startsWith(path.join(REPO_ROOT, "node_modules") + path.sep)) &&
        fs.existsSync(target) &&
        fs.statSync(target).isFile()
      ) {
        const ext = path.extname(target);
        const contentType =
          ext === ".js" || ext === ".mjs"
            ? "application/javascript; charset=utf-8"
            : ext === ".json"
              ? "application/json; charset=utf-8"
              : "application/octet-stream";
        res.writeHead(200, { "Content-Type": contentType });
        fs.createReadStream(target).pipe(res);
        return;
      }
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const httpPort = server.address().port;

  const child = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${path.join(tmpProfile, "profile")}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const exited = new Promise((resolve) => child.once("close", resolve));
  let cdp = null;
  let resultTimer;
  try {
    const devtoolsWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(
        () => reject(new Error(`Ardia DevTools WS timeout: ${stderrBuf.slice(0, 400)}`)),
        12000,
      );
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString();
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Ardia exited before DevTools ready (code=${code})`));
      });
    });

    cdp = new WebSocket(devtoolsWsUrl);
    await new Promise((resolve, reject) => {
      cdp.addEventListener("open", resolve, { once: true });
      cdp.addEventListener("error", reject, { once: true });
    });
    cdp.send(
      JSON.stringify({
        id: 1,
        method: "Target.createTarget",
        params: { url: `http://127.0.0.1:${httpPort}/test.html` },
      }),
    );

    const browserResult = await Promise.race([
      resultPromise,
      new Promise((resolve) => {
        resultTimer = setTimeout(
          () =>
            resolve({
              browserOk: false,
              webCryptoOk: false,
              nip44Ok: false,
              wsRoundTripOk: false,
              pageErrorsCount: 1,
              pageErrors: ["Ardia browser test timed out after 15s"],
              publishedEventId: "",
              userAgent: "",
            }),
          15000,
        );
      }),
    ]);

    clearTimeout(resultTimer);

    // Independent side-effect verification from Node against strfry
    let nodeVerifiedBrowserEventOnStrfry = false;
    if (browserResult.publishedEventId) {
      const verifier = new RelayPool([strfryUrl], {
        relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
      });
      try {
        const rows = await verifier.fetchMany(
          [strfryUrl],
          [{ ids: [browserResult.publishedEventId] }],
          { timeout: 3000 },
        );
        nodeVerifiedBrowserEventOnStrfry = rows.some(
          (e) => e.id === browserResult.publishedEventId,
        );
      } finally {
        await verifier.close();
      }
    }

    return {
      ...browserResult,
      nodeVerifiedBrowserEventOnStrfry,
      durationMs: Date.now() - started,
    };
  } finally {
    try {
      cdp?.close();
    } catch {
      // ignore
    }
    clearTimeout(resultTimer);
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      let forceStop;
      let deadline;
      try {
        await Promise.race([
          exited,
          new Promise((resolve) => {
            forceStop = setTimeout(() => child.kill("SIGKILL"), 3000);
            deadline = setTimeout(resolve, 4000);
          }),
        ]);
      } finally {
        clearTimeout(forceStop);
        clearTimeout(deadline);
      }
    }
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpProfile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

export async function subscribeUntilEose(relay, filters, onEvent, timeoutMs = 4000) {
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Initial subscription EOSE timed out")), timeoutMs);
      relay.subscribe(filters, onEvent, resolve);
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function runChaosLifecycle(lab) {
  const { strfry, chaos } = lab.relays;
  const observation = {};

  const blackhole = await startTcpBlackhole();
  const authRequiredRelay = new NostrRelay(0, { requireAuth: true });
  const rateLimitedRelay = new NostrRelay(0, {
    rejectEventsWith: "rate-limited: slow down",
  });
  await authRequiredRelay.start();
  await rateLimitedRelay.start();

  try {
    // ------------------------------------------------------------------
    // 1. Mixed 5-relay PublishReport partition + subscribe resilience
    // ------------------------------------------------------------------
    await lab.chaosControl.reset();
    await lab.chaosControl.setConfig({ eoseDelayMs: 350 });

    const keys = await generateKeypair();
    const note = await createSignedEvent(
      createTextNote("mixed-5-relay-partition", keys.privateKey),
      keys.privateKey,
    );
    const fiveUrls = [
      strfry.url,
      chaos.url,
      authRequiredRelay.url,
      rateLimitedRelay.url,
      blackhole.url,
    ];

    const pool = new RelayPool(fiveUrls, {
      relayOptions: { autoReconnect: false, connectionTimeout: 400 },
    });
    try {
      const report = await pool.publish(fiveUrls, note, {
        timeout: 600,
        minSuccess: 2,
      });

      const rejectedObj = {};
      for (const [u, reason] of report.rejected.entries()) {
        rejectedObj[u] =
          typeof reason === "string"
            ? reason
            : (reason?.rawMessage ?? String(reason));
      }
      const failedObj = {};
      for (const [u, err] of report.failed.entries()) {
        failedObj[u] = err?.message ?? String(err);
      }

      // Subscribe resilience across mixed healthy + slow + CLOSED auth-required + blackhole
      const receivedEvents = [];
      let onEoseCount = 0;
      const closedRelays = [];
      const errorRelays = [];

      const subDone = new Promise((resolve) => {
        const t = setTimeout(resolve, 2500);
        void pool
          .subscribe(
            [strfry.url, chaos.url, authRequiredRelay.url, blackhole.url],
            [{ ids: [note.id] }],
            {
              onEvent: (ev) => receivedEvents.push(ev),
              onEose: () => {
                onEoseCount += 1;
                clearTimeout(t);
                resolve();
              },
              onRelayClosed: (url) => closedRelays.push(url),
              onError: (url) => errorRelays.push(url),
              eoseTimeoutMs: 700,
            },
          )
          .then((handle) => {
            void subDone.then(() => handle.close());
          });
      });
      await subDone;
      await sleep(100);

      observation.mixed5Relay = {
        reportOk: report.ok,
        expectedUrls: {
          strfry: strfry.url,
          chaosSlow: chaos.url,
          authRequired: authRequiredRelay.url,
          rateLimited: rateLimitedRelay.url,
          blackhole: blackhole.url,
        },
        accepted: [...report.accepted],
        rejected: rejectedObj,
        failed: failedObj,
        subscribeResilience: {
          receivedHealthyEvent: receivedEvents.some((e) => e.id === note.id),
          onEoseCount,
          closedRelays,
          errorRelays,
        },
      };
    } finally {
      await pool.close();
    }

    // ------------------------------------------------------------------
    // 2. Mid-stream disconnect/reconnect + malformed ingress
    // ------------------------------------------------------------------
    await lab.chaosControl.reset();
    {
      const keys = await generateKeypair();
      const subscriber = new Relay(chaos.url, {
        autoReconnect: true,
        maxReconnectAttempts: 5,
        maxReconnectDelay: 1000,
        connectionTimeout: 3000,
      });
      const publisher = new Relay(chaos.url, {
        autoReconnect: false,
        connectionTimeout: 3000,
      });

      const receivedIds = new Set();
      let malformedErrorCount = 0;
      let disconnectCount = 0;
      let reconnectCount = 0;
      let initialConnected = false;

      subscriber.on(RelayEvent.Error, () => {
        malformedErrorCount += 1;
      });
      subscriber.on(RelayEvent.Disconnect, () => {
        disconnectCount += 1;
      });
      subscriber.on(RelayEvent.Connect, () => {
        if (initialConnected) reconnectCount += 1;
      });

      const waitForId = (id, timeoutMs = 4000) =>
        new Promise((resolve) => {
          const deadline = Date.now() + timeoutMs;
          const poll = () => {
            if (receivedIds.has(id)) return resolve(true);
            if (Date.now() >= deadline) return resolve(false);
            setTimeout(poll, 25);
          };
          poll();
        });

      try {
        if (!(await subscriber.connect())) throw new Error("Subscriber failed to connect");
        initialConnected = true;
        if (!(await publisher.connect())) throw new Error("Publisher failed to connect");

        await subscribeUntilEose(
          subscriber,
          [{ kinds: [1], authors: [keys.publicKey] }],
          (ev) => receivedIds.add(ev.id),
        );

        // Note 1 before fault
        const note1 = await createSignedEvent(
          createTextNote("before-fault", keys.privateKey),
          keys.privateKey,
        );
        await publisher.publish(note1, { timeout: 2000 });
        const noteBeforeDropReceived = await waitForId(note1.id, 2000);

        // Inject malformed non-JSON frame while live
        await lab.chaosControl.sendMalformed("{not-valid-nostr-json");
        await sleep(100);

        // Note 2 after malformed frame -> connection must remain healthy
        const note2 = await createSignedEvent(
          createTextNote("after-malformed", keys.privateKey),
          keys.privateKey,
        );
        await publisher.publish(note2, { timeout: 2000 });
        const noteAfterMalformedReceived = await waitForId(note2.id, 2000);

        // Abrupt mid-stream disconnect -> autoReconnect restores subscription
        const reconnectedP = new Promise((resolve) => {
          const t = setTimeout(() => resolve(false), 5000);
          subscriber.on(RelayEvent.Connect, () => {
            clearTimeout(t);
            resolve(true);
          });
        });
        await lab.chaosControl.dropAll();
        await reconnectedP;
        await sleep(150);

        // Publish note 3 via fresh publisher -> subscriber must receive via restored sub
        const publisher2 = new Relay(chaos.url, {
          autoReconnect: false,
          connectionTimeout: 3000,
        });
        try {
          await publisher2.connect();
          const note3 = await createSignedEvent(
            createTextNote("after-reconnect", keys.privateKey),
            keys.privateKey,
          );
          await publisher2.publish(note3, { timeout: 2000 });
          const noteAfterReconnectReceived = await waitForId(note3.id, 2500);

          observation.reconnectAndMalformed = {
            noteBeforeDropReceived,
            malformedErrorCount,
            noteAfterMalformedReceived,
            disconnectCount,
            reconnectCount,
            noteAfterReconnectReceived,
          };
        } finally {
          publisher2.disconnect();
        }
      } finally {
        subscriber.disconnect();
        publisher.disconnect();
      }
    }

    // ------------------------------------------------------------------
    // 3 & 4. Zero leaked handles / natural exit code 0 in Node AND Bun
    // ------------------------------------------------------------------
    await lab.chaosControl.reset();
    await lab.chaosControl.setConfig({ eoseDelayMs: 120 });
    const exitUrls = [strfry.url, chaos.url, blackhole.url];
    observation.nodeExit = await runLifecycleSubprocess(
      process.execPath,
      exitUrls,
    );
    observation.bunExit = await runLifecycleSubprocess("bun", exitUrls);

    // ------------------------------------------------------------------
    // 5. Real headless Ardia browser ESM + WebCrypto + WebSocket check
    // ------------------------------------------------------------------
    observation.ardiaBrowser = await runArdiaBrowserCheck(strfry.url);
  } finally {
    await lab.chaosControl.reset();
    await authRequiredRelay.close();
    await rateLimitedRelay.close();
    await blackhole.close();
  }

  return observation;
}
