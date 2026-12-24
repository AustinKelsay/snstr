import { execFileSync } from "node:child_process";
import { createClient } from "../../dist/nip01/client.js";
import {
  createAddressableEvent,
  createEvent,
  createSignedEvent,
  createTextNote,
} from "../../dist/nip01/event.js";
import { Relay } from "../../dist/nip01/relay.js";
import { RelayPool } from "../../dist/nip01/relayPool.js";
import {
  decrypt as decrypt04,
  encrypt as encrypt04,
} from "../../dist/nip04/index.js";
import { createDeletionRequest } from "../../dist/nip09/index.js";
import { fetchRelayInformation } from "../../dist/nip11/index.js";
import {
  createDirectMessage,
  decryptDirectMessage,
} from "../../dist/nip17/index.js";
import {
  decode as decodeNip19,
  encodeAddress,
  encodeEvent,
  encodePrivateKey,
  encodeProfile,
  encodePublicKey,
} from "../../dist/nip19/index.js";
import { decodeNostrURI, encodeNostrURI } from "../../dist/nip21/index.js";
import { createSignedAuthEvent } from "../../dist/nip42/index.js";
import {
  decrypt as decrypt44,
  encrypt as encrypt44,
} from "../../dist/nip44/index.js";
import {
  NostrRemoteSignerBunker,
  NostrRemoteSignerClient,
} from "../../dist/nip46/index.js";
import {
  generateNWCURL,
  NIP47EncryptionScheme,
  NIP47Method,
  NIP47NotificationType,
  NostrWalletConnectClient,
  NostrWalletService,
  parseNWCURL,
  TransactionType,
} from "../../dist/nip47/index.js";
import { hasProtectedTag, withProtectedTag } from "../../dist/nip70/index.js";
import {
  RelayManagementClient,
  RelayManagementError,
} from "../../dist/nip86/index.js";
import { LocalKeySigner, Nip46Signer } from "../../dist/signer/index.js";
import { NostrRelay } from "../../dist/testing/index.js";
import { NostrKind, RelayEvent } from "../../dist/types/nostr.js";
import { generateKeypair } from "../../dist/utils/crypto.js";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runNak(nakPath, args, input) {
  return execFileSync(nakPath, args, {
    encoding: "utf8",
    input,
    stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  }).trim();
}

function nakVerifyEvent(nakPath, event) {
  try {
    runNak(nakPath, ["verify"], JSON.stringify(event));
    return true;
  } catch {
    return false;
  }
}

async function createOrderedPair(kind, privateKey, pubkey, extraTags = []) {
  const ts = Math.floor(Date.now() / 1000);
  const c1 =
    kind === NostrKind.Metadata
      ? JSON.stringify({ name: "eval-tie-alpha" })
      : "eval-tie-alpha";
  const c2 =
    kind === NostrKind.Metadata
      ? JSON.stringify({ name: "eval-tie-beta" })
      : "eval-tie-beta";
  const ev1 = await createSignedEvent(
    createEvent({ kind, tags: extraTags, content: c1, created_at: ts }, pubkey),
    privateKey,
  );
  const ev2 = await createSignedEvent(
    createEvent({ kind, tags: extraTags, content: c2, created_at: ts }, pubkey),
    privateKey,
  );
  return ev1.id < ev2.id
    ? { smaller: ev1, larger: ev2 }
    : { smaller: ev2, larger: ev1 };
}

export async function connectForChallenge(relay, timeoutMs = 3000) {
  let timer;
  const { promise, resolve, reject } = Promise.withResolvers();
  relay.on(RelayEvent.Auth, resolve);
  try {
    timer = setTimeout(() => reject(new Error("no AUTH challenge")), timeoutMs);
    const [challenge] = await Promise.all([
      promise,
      relay.connect().then((connected) => {
        if (!connected) throw new Error("Failed to connect to chaos-relay for NIP-42");
      }),
    ]);
    return challenge;
  } finally {
    clearTimeout(timer);
    relay.off(RelayEvent.Auth, resolve);
  }
}

export async function runNipCompliance(lab) {
  const nakPath = lab.nak.path;
  const { strfry, nostrRs, chaos } = lab.relays;
  const observation = {};

  await lab.chaosControl.reset();

  // ------------------------------------------------------------------
  // 1. NIP-01 tie-break + replaceable/addressable across mixed real relays
  // ------------------------------------------------------------------
  {
    const keys = await generateKeypair();
    const keysRev = await generateKeypair();
    const keysNewer = await generateKeypair();
    const rep = await createOrderedPair(
      NostrKind.Metadata,
      keys.privateKey,
      keys.publicKey,
    );
    const addr = await createOrderedPair(
      30023,
      keys.privateKey,
      keys.publicKey,
      [["d", "eval-tie-slug"]],
    );
    const repRev = await createOrderedPair(
      NostrKind.Metadata,
      keysRev.privateKey,
      keysRev.publicKey,
    );

    const nowTs = Math.floor(Date.now() / 1000);
    const olderProfile = await createSignedEvent(
      createEvent(
        {
          kind: NostrKind.Metadata,
          tags: [],
          content: JSON.stringify({ name: "older-profile" }),
          created_at: nowTs - 10,
        },
        keysNewer.publicKey,
      ),
      keysNewer.privateKey,
    );
    const newerProfile = await createSignedEvent(
      createEvent(
        {
          kind: NostrKind.Metadata,
          tags: [],
          content: JSON.stringify({ name: "newer-profile" }),
          created_at: nowTs,
        },
        keysNewer.publicKey,
      ),
      keysNewer.privateKey,
    );

    // Also include snstr/testing NostrRelay to verify our tie-breaker fix matches strfry + chaos-relay
    const localTestingRelay = new NostrRelay(0);
    await localTestingRelay.start();

    const allRealUrls = [nostrRs.url, strfry.url, chaos.url];
    const strictTieUrls = [strfry.url, chaos.url, localTestingRelay.url];
    const pool = new RelayPool([...allRealUrls, localTestingRelay.url], {
      relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
    });
    try {
      // Publish larger first, then smaller -> strict NIP-01 relays must retain smaller
      await pool.publish(
        [...allRealUrls, localTestingRelay.url],
        rep.larger,
        { timeout: 3000, minSuccess: 4 },
      );
      await pool.publish(
        [...allRealUrls, localTestingRelay.url],
        rep.smaller,
        { timeout: 3000, minSuccess: 4 },
      );
      await pool.publish(
        [...allRealUrls, localTestingRelay.url],
        addr.larger,
        { timeout: 3000, minSuccess: 4 },
      );
      await pool.publish(
        [...allRealUrls, localTestingRelay.url],
        addr.smaller,
        { timeout: 3000, minSuccess: 4 },
      );

      // Reverse order: publish smaller first, then larger -> smaller must remain retained
      await pool.publish(strictTieUrls, repRev.smaller, {
        timeout: 3000,
        minSuccess: 3,
      });
      await pool.publish(strictTieUrls, repRev.larger, {
        timeout: 3000,
        minSuccess: 3,
      });

      // Strictly newer timestamp replacement across all 3 real relays (including nostr-rs-relay)
      await pool.publish(allRealUrls, olderProfile, {
        timeout: 3000,
        minSuccess: 3,
      });
      await pool.publish(allRealUrls, newerProfile, {
        timeout: 3000,
        minSuccess: 3,
      });

      await sleep(150);

      const perRelayWinners = {};
      for (const [name, url] of [
        ["strfry", strfry.url],
        ["chaos", chaos.url],
        ["testingRelay", localTestingRelay.url],
        ["nostrRs", nostrRs.url],
      ]) {
        const repRows = await pool.fetchMany(
          [url],
          [{ kinds: [0], authors: [keys.publicKey] }],
          { resolveReplaceable: false, timeout: 3000 },
        );
        const addrRows = await pool.fetchMany(
          [url],
          [{ kinds: [30023], authors: [keys.publicKey], "#d": ["eval-tie-slug"] }],
          { resolveReplaceable: false, timeout: 3000 },
        );
        perRelayWinners[name] = {
          replaceableWinnerId: repRows[0]?.id ?? null,
          replaceableCount: repRows.length,
          addressableWinnerId: addrRows[0]?.id ?? null,
          addressableCount: addrRows.length,
        };
      }

      const newerPerRelay = {};
      for (const [name, url] of [
        ["strfry", strfry.url],
        ["nostrRs", nostrRs.url],
        ["chaos", chaos.url],
      ]) {
        const rows = await pool.fetchMany(
          [url],
          [{ kinds: [0], authors: [keysNewer.publicKey] }],
          { resolveReplaceable: false, timeout: 3000 },
        );
        newerPerRelay[name] = {
          winnerId: rows[0]?.id ?? null,
          count: rows.length,
        };
      }

      // Mixed-relay pool query reconciling real relay split-brain (nostr-rs-relay vs strfry/chaos)
      const poolRep = await pool.fetchMany(
        allRealUrls,
        [{ kinds: [0], authors: [keys.publicKey] }],
        { timeout: 3000 },
      );
      const poolAddr = await pool.fetchMany(
        allRealUrls,
        [{ kinds: [30023], authors: [keys.publicKey], "#d": ["eval-tie-slug"] }],
        { timeout: 3000 },
      );
      const revRows = await pool.fetchMany(
        strictTieUrls,
        [{ kinds: [0], authors: [keysRev.publicKey] }],
        { timeout: 3000 },
      );

      observation.nip01 = {
        replaceable: { smallerId: rep.smaller.id, largerId: rep.larger.id },
        addressable: { smallerId: addr.smaller.id, largerId: addr.larger.id },
        perRelayWinners,
        newerReplacement: {
          olderId: olderProfile.id,
          newerId: newerProfile.id,
          perRelay: newerPerRelay,
        },
        poolReplaceableWinnerId: poolRep[0]?.id ?? null,
        poolReplaceableCount: poolRep.length,
        poolAddressableWinnerId: poolAddr[0]?.id ?? null,
        poolAddressableCount: poolAddr.length,
        reverseOrderExact: revRows.length === 1 && revRows[0]?.id === repRev.smaller.id,
        nakVerified:
          nakVerifyEvent(nakPath, rep.smaller) &&
          nakVerifyEvent(nakPath, addr.smaller),
      };
    } finally {
      await pool.close();
      await localTestingRelay.close();
    }
  }

  // ------------------------------------------------------------------
  // 2. NIP-09 deletion (kind 5) + unauthorized deletion protection
  // ------------------------------------------------------------------
  {
    const author = await generateKeypair();
    const attacker = await generateKeypair();
    const note = await createSignedEvent(
      createTextNote("nip09-delete-target", author.privateKey),
      author.privateKey,
    );

    const pool = new RelayPool([strfry.url, chaos.url], {
      relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
    });
    try {
      await pool.publish([strfry.url, chaos.url], note, {
        timeout: 3000,
        minSuccess: 2,
      });
      await sleep(100);

      const preStrfry = await pool.fetchMany([strfry.url], [{ ids: [note.id] }]);
      const preChaos = await pool.fetchMany([chaos.url], [{ ids: [note.id] }]);
      const preDeleteFound = preStrfry.length === 1 && preChaos.length === 1;

      // Attacker attempts deletion of author's event -> must NOT delete
      const badDel = await createSignedEvent(
        createDeletionRequest(
          { ids: [note.id], kinds: [1], content: "unauthorized" },
          attacker.publicKey,
        ),
        attacker.privateKey,
      );
      await pool.publish([strfry.url, chaos.url], badDel, { timeout: 3000 });
      await sleep(120);
      const afterBadStrfry = await pool.fetchMany(
        [strfry.url],
        [{ ids: [note.id] }],
      );
      const afterBadChaos = await pool.fetchMany(
        [chaos.url],
        [{ ids: [note.id] }],
      );
      const unauthorizedDeleteBlocked =
        afterBadStrfry.length === 1 && afterBadChaos.length === 1;

      // Legitimate author deletion
      const goodDel = await createSignedEvent(
        createDeletionRequest(
          { ids: [note.id], kinds: [1], content: "author delete" },
          author.publicKey,
        ),
        author.privateKey,
      );
      const delReport = await pool.publish([strfry.url, chaos.url], goodDel, {
        timeout: 3000,
        minSuccess: 2,
      });
      await sleep(150);

      const postStrfry = await pool.fetchMany(
        [strfry.url],
        [{ ids: [note.id] }],
      );
      const postChaos = await pool.fetchMany([chaos.url], [{ ids: [note.id] }]);

      observation.nip09 = {
        targetEventId: note.id,
        deletionEventId: goodDel.id,
        preDeleteFound,
        deleteAccepted: delReport.ok,
        postDeleteCountStrfry: postStrfry.length,
        postDeleteCountChaos: postChaos.length,
        unauthorizedDeleteBlocked,
      };
    } finally {
      await pool.close();
    }
  }

  // ------------------------------------------------------------------
  // 3. NIP-11 HTTP JSON info across all 3 real relays + nak relay cross-check
  // ------------------------------------------------------------------
  {
    const [strfryInfo, nostrRsInfo, chaosInfo] = await Promise.all([
      fetchRelayInformation(strfry.url, { useCache: false }),
      fetchRelayInformation(nostrRs.url, { useCache: false }),
      fetchRelayInformation(chaos.url, { useCache: false }),
    ]);

    const nakStrfryDoc = JSON.parse(runNak(nakPath, ["relay", strfry.url]));
    const nakChaosDoc = JSON.parse(runNak(nakPath, ["relay", chaos.url]));
    const nakRelayMatched =
      nakStrfryDoc.name === strfryInfo?.name &&
      nakChaosDoc.name === chaosInfo?.name;

    observation.nip11 = {
      relays: {
        strfry: {
          name: strfryInfo?.name ?? "",
          supported_nips: strfryInfo?.supported_nips ?? [],
        },
        nostrRs: {
          name: nostrRsInfo?.name ?? "",
          supported_nips: nostrRsInfo?.supported_nips ?? [],
        },
        chaos: {
          name: chaosInfo?.name ?? "",
          supported_nips: chaosInfo?.supported_nips ?? [],
        },
      },
      nakRelayMatched,
    };
  }

  // ------------------------------------------------------------------
  // 4. NIP-17 / NIP-44 / NIP-04 encrypt/decrypt round-trip + nak oracle
  // ------------------------------------------------------------------
  {
    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const plaintext = "snstr-oracle-interop-payload-2026-⚡";

    // NIP-44 bidirectional with nak
    const ct44Snstr = encrypt44(plaintext, alice.privateKey, bob.publicKey);
    const nip44SnstrToNak = runNak(
      nakPath,
      ["decrypt", "--sec", bob.privateKey, "-p", alice.publicKey],
      ct44Snstr,
    );
    const ct44Nak = runNak(
      nakPath,
      ["encrypt", "--sec", alice.privateKey, "-p", bob.publicKey],
      plaintext,
    );
    const nip44NakToSnstr = decrypt44(
      ct44Nak,
      bob.privateKey,
      alice.publicKey,
    );

    // NIP-04 bidirectional with nak
    const ct04Snstr = encrypt04(alice.privateKey, bob.publicKey, plaintext);
    const nip04SnstrToNak = runNak(
      nakPath,
      ["decrypt", "--nip04", "--sec", bob.privateKey, "-p", alice.publicKey],
      ct04Snstr,
    );
    const ct04Nak = runNak(
      nakPath,
      ["encrypt", "--nip04", "--sec", alice.privateKey, "-p", bob.publicKey],
      plaintext,
    );
    const nip04NakToSnstr = decrypt04(
      bob.privateKey,
      alice.publicKey,
      ct04Nak,
    );

    // NIP-17 gift wrap over real strfry
    const wrap = await createDirectMessage(
      plaintext,
      alice.privateKey,
      bob.publicKey,
    );
    const pool = new RelayPool([strfry.url], {
      relayOptions: {
        autoReconnect: false,
        connectionTimeout: 3000,
        inboundValidation: {
          maxFutureTimestampDrift: 3600,
          maxPastTimestampDrift: 3 * 24 * 60 * 60,
        },
      },
    });
    let fetchedWrap = null;
    try {
      const pub = await pool.publish([strfry.url], wrap, { timeout: 3000 });
      if (!pub.ok) {
        throw new Error(`strfry rejected NIP-17 wrap: ${JSON.stringify(pub)}`);
      }
      await sleep(100);
      const found = await pool.fetchMany(
        [strfry.url],
        [{ kinds: [1059], "#p": [bob.publicKey] }],
        { timeout: 3000 },
      );
      fetchedWrap = found.find((e) => e.id === wrap.id) ?? null;
    } finally {
      await pool.close();
    }

    const rumor = fetchedWrap
      ? decryptDirectMessage(fetchedWrap, bob.privateKey)
      : null;

    observation.nip17_44_04 = {
      expectedPlaintext: plaintext,
      nip44SnstrToNak,
      nip44NakToSnstr,
      nip04SnstrToNak,
      nip04NakToSnstr,
      nip17: {
        wrapKind: fetchedWrap?.kind ?? null,
        rumorKind: rumor?.kind ?? null,
        nakVerified: fetchedWrap ? nakVerifyEvent(nakPath, fetchedWrap) : false,
        senderPubkey: alice.publicKey,
        decryptedSenderPubkey: rumor?.pubkey ?? null,
        decryptedContent: rumor?.content ?? null,
      },
    };
  }

  // ------------------------------------------------------------------
  // 5. NIP-19 & NIP-21 bidirectional cross-check with nak
  // ------------------------------------------------------------------
  {
    const keys = await generateKeypair();
    const note = await createSignedEvent(
      createTextNote("nip19-crosscheck", keys.privateKey),
      keys.privateKey,
    );
    const hintRelay = "wss://relay.example.com";

    const npub = encodePublicKey(keys.publicKey);
    const nsec = encodePrivateKey(keys.privateKey);
    const nprofile = encodeProfile({
      pubkey: keys.publicKey,
      relays: [hintRelay],
    });
    const nevent = encodeEvent({
      id: note.id,
      author: keys.publicKey,
      kind: 1,
      relays: [hintRelay],
    });
    const naddr = encodeAddress({
      identifier: "eval-article-1",
      pubkey: keys.publicKey,
      kind: 30023,
      relays: [hintRelay],
    });
    const nostrUri = encodeNostrURI(nprofile);

    // snstr -> nak decode
    const nakNpub = runNak(nakPath, ["decode", "-p", npub]);
    const nakNsec = runNak(nakPath, ["decode", "-p", nsec]);
    const nakNprofile = JSON.parse(runNak(nakPath, ["decode", nprofile]));
    const nakNevent = JSON.parse(runNak(nakPath, ["decode", nevent]));
    const nakNaddr = JSON.parse(runNak(nakPath, ["decode", naddr]));
    const nakUri = JSON.parse(runNak(nakPath, ["decode", nostrUri]));
    const snstrUri = decodeNostrURI(nostrUri);

    // nak encode -> snstr decode
    const nakEncNpub = runNak(nakPath, ["encode", "npub", keys.publicKey]);
    const nakEncNprofile = runNak(nakPath, [
      "encode",
      "nprofile",
      "--relay",
      hintRelay,
      keys.publicKey,
    ]);
    const nakEncNevent = runNak(nakPath, [
      "encode",
      "nevent",
      "--author",
      keys.publicKey,
      "--relay",
      hintRelay,
      note.id,
    ]);
    const decFromNakNpub = decodeNip19(nakEncNpub);
    const decFromNakNprofile = decodeNip19(nakEncNprofile);
    const decFromNakNevent = decodeNip19(nakEncNevent);

    observation.nip19_21 = {
      npubExactMatch: nakNpub === keys.publicKey,
      nsecExactMatch: nakNsec === keys.privateKey,
      nprofileExactMatch:
        nakNprofile.pubkey === keys.publicKey &&
        Array.isArray(nakNprofile.relays) &&
        nakNprofile.relays.includes(hintRelay),
      neventExactMatch:
        nakNevent.id === note.id &&
        nakNevent.author === keys.publicKey &&
        Array.isArray(nakNevent.relays) &&
        nakNevent.relays.includes(hintRelay),
      naddrExactMatch:
        nakNaddr.identifier === "eval-article-1" &&
        nakNaddr.pubkey === keys.publicKey &&
        nakNaddr.kind === 30023,
      nip21UriExactMatch:
        nakUri.pubkey === keys.publicKey &&
        snstrUri.type === "nprofile" &&
        snstrUri.data.pubkey === keys.publicKey,
      nakToSnstrMatch:
        decFromNakNpub.type === "npub" &&
        decFromNakNpub.data === keys.publicKey &&
        decFromNakNprofile.type === "nprofile" &&
        decFromNakNprofile.data.pubkey === keys.publicKey &&
        decFromNakNevent.type === "nevent" &&
        decFromNakNevent.data.id === note.id,
    };
  }

  // ------------------------------------------------------------------
  // 6. NIP-42 AUTH challenge / sign / retry on chaos-relay
  // ------------------------------------------------------------------
  {
    await lab.chaosControl.reset();
    await lab.chaosControl.setConfig({ requireAuth: true });

    const keys = await generateKeypair();
    const relay = new Relay(chaos.url, {
      autoReconnect: false,
      connectionTimeout: 3000,
    });
    try {
      const challenge = await connectForChallenge(relay);

      const note = await createSignedEvent(
        createTextNote("nip42-authenticated-note", keys.privateKey),
        keys.privateKey,
      );

      // Unauthenticated publish must fail with auth-required:
      const prePub = await relay.publish(note, { timeout: 2000 });
      const unauthEventRejectedWithAuthRequired =
        prePub.success === false &&
        String(prePub.reason ?? "").includes("auth-required:");

      // Unauthenticated subscribe must receive CLOSED auth-required:
      const closedP = new Promise((resolve) => {
        const t = setTimeout(() => resolve(""), 2000);
        relay.on(RelayEvent.Closed, (_subId, msg) => {
          clearTimeout(t);
          resolve(msg);
        });
      });
      relay.subscribe([{ kinds: [1], authors: [keys.publicKey] }], () => {});
      const closedReason = await closedP;
      const unauthReqClosedWithAuthRequired =
        String(closedReason).includes("auth-required:");

      // Sign and send NIP-42 AUTH event
      const authEvent = await createSignedAuthEvent(
        challenge,
        chaos.url,
        keys.privateKey,
      );
      const authRes = await relay.authenticate(authEvent, { timeout: 2000 });

      // Retry publish + subscribe after auth
      const postPub = await relay.publish(note, { timeout: 2000 });
      const fetched = [];
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        const subId = relay.subscribe(
          [{ ids: [note.id] }],
          (ev) => fetched.push(ev),
          () => {
            clearTimeout(t);
            relay.unsubscribe(subId);
            resolve();
          },
        );
      });

      observation.nip42 = {
        challenge,
        unauthEventRejectedWithAuthRequired,
        unauthReqClosedWithAuthRequired,
        authOk: authRes.success === true,
        postAuthEventAccepted: postPub.success === true,
        postAuthReadbackMatched: fetched.some((e) => e.id === note.id),
      };
    } finally {
      relay.disconnect();
      await lab.chaosControl.reset();
    }
  }

  // ------------------------------------------------------------------
  // 7. NIP-46 remote signer full session over real TCP strfry
  // ------------------------------------------------------------------
  {
    const userKeys = await generateKeypair();
    const signerKeys = await generateKeypair();
    const peerKeys = await generateKeypair();

    const bunker = new NostrRemoteSignerBunker({
      userPubkey: userKeys.publicKey,
      signerPubkey: signerKeys.publicKey,
      relays: [strfry.url],
      defaultPermissions: [
        "get_public_key",
        "sign_event:1",
        "nip44_encrypt",
        "nip44_decrypt",
        "ping",
      ],
    });
    bunker.setPrivateKeys(userKeys.privateKey, signerKeys.privateKey);

    const remoteClient = new NostrRemoteSignerClient({
      relays: [strfry.url],
      timeout: 5000,
    });
    let nostr = null;
    try {
      await bunker.start();
      const bunkerUri = bunker.getConnectionString();
      await remoteClient.connect(bunkerUri);
      const pingResult = await remoteClient.ping();

      const signer = new Nip46Signer(remoteClient);
      nostr = createClient({
        relays: [strfry.url],
        signer,
        relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
      });
      await nostr.connect();

      const remotePubkey = await nostr.getPublicKey();
      const report = await nostr.publishTextNote(
        "Signed remotely via NIP-46 over real strfry",
      );
      await sleep(100);
      const fetched = await nostr.fetchMany([{ ids: [report.event.id] }]);

      const secretMsg = "remote-nip44-over-strfry";
      const enc = await signer.nip44.encrypt(peerKeys.publicKey, secretMsg);
      const dec = await signer.nip44.decrypt(peerKeys.publicKey, enc);

      observation.nip46 = {
        pingResult,
        remotePubkeyMatchesUser: remotePubkey === userKeys.publicKey,
        publishedAuthorMatchesUser:
          report.ok === true && report.event.pubkey === userKeys.publicKey,
        readbackFromRealRelay: fetched.some((e) => e.id === report.event.id),
        nakVerified: nakVerifyEvent(nakPath, report.event),
        remoteNip44RoundTripMatched: dec === secretMsg,
      };
    } finally {
      if (nostr) await nostr.close();
      await remoteClient.disconnect();
      await bunker.stop();
    }
  }

  // ------------------------------------------------------------------
  // 8. NIP-47 NWC full session over real TCP strfry
  // ------------------------------------------------------------------
  {
    const serviceKeys = await generateKeypair();
    const clientKeys = await generateKeypair();
    const initialBalance = 500_000;
    const paidAmount = 21_000;
    let balanceMsats = initialBalance;
    const txs = [];

    const walletImpl = {
      async getInfo() {
        return {
          alias: "SNSTR Eval NWC Wallet",
          network: "regtest",
          pubkey: serviceKeys.publicKey,
          methods: [
            NIP47Method.GET_INFO,
            NIP47Method.GET_BALANCE,
            NIP47Method.MAKE_INVOICE,
            NIP47Method.PAY_INVOICE,
            NIP47Method.LOOKUP_INVOICE,
          ],
          notifications: [NIP47NotificationType.PAYMENT_RECEIVED],
          encryption: [NIP47EncryptionScheme.NIP44_V2],
        };
      },
      async getBalance() {
        return balanceMsats;
      },
      async makeInvoice(amount, description) {
        const now = Math.floor(Date.now() / 1000);
        const payment_hash = "a".repeat(64);
        const invoice = `lnbc${Math.floor(amount / 1000)}n1snstreval`;
        txs.push({
          type: TransactionType.INCOMING,
          invoice,
          description,
          payment_hash,
          amount,
          fees_paid: 0,
          created_at: now,
        });
        return {
          invoice,
          payment_hash,
          amount,
          created_at: now,
          expires_at: now + 3600,
        };
      },
      async payInvoice(_invoice, amount = paidAmount) {
        balanceMsats -= amount;
        return {
          preimage: "b".repeat(64),
          payment_hash: "c".repeat(64),
          amount,
          fees_paid: 0,
        };
      },
      async lookupInvoice(params) {
        const found = txs.find(
          (tx) =>
            (params.payment_hash && tx.payment_hash === params.payment_hash) ||
            (params.invoice && tx.invoice === params.invoice),
        );
        if (!found) throw new Error("Invoice not found");
        return found;
      },
    };

    const service = new NostrWalletService(
      {
        relays: [strfry.url],
        pubkey: serviceKeys.publicKey,
        privkey: serviceKeys.privateKey,
        name: "SNSTR Eval NWC Wallet",
        methods: [
          NIP47Method.GET_INFO,
          NIP47Method.GET_BALANCE,
          NIP47Method.MAKE_INVOICE,
          NIP47Method.PAY_INVOICE,
          NIP47Method.LOOKUP_INVOICE,
        ],
        notificationTypes: [NIP47NotificationType.PAYMENT_RECEIVED],
        authorizedClients: [clientKeys.publicKey],
        encryptionSchemes: [NIP47EncryptionScheme.NIP44_V2],
      },
      walletImpl,
    );

    const nwcUrl = generateNWCURL({
      pubkey: serviceKeys.publicKey,
      secret: clientKeys.privateKey,
      relays: [strfry.url],
    });
    const client = new NostrWalletConnectClient({
      ...parseNWCURL(nwcUrl),
      preferredEncryption: NIP47EncryptionScheme.NIP44_V2,
    });

    try {
      await service.init();
      await client.init();

      const info = await client.getInfo();
      const balBefore = await client.getBalance();
      const inv = await client.makeInvoice(paidAmount, "eval-coffee");
      const payment = await client.payInvoice(inv.invoice, paidAmount);
      const balAfter = await client.getBalance();

      const notifP = new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 4000);
        client.onNotification(NIP47NotificationType.PAYMENT_RECEIVED, (n) => {
          clearTimeout(t);
          resolve(n?.notification?.payment_hash === inv.payment_hash);
        });
      });

      await service.sendNotification(
        clientKeys.publicKey,
        NIP47NotificationType.PAYMENT_RECEIVED,
        { amount: paidAmount, payment_hash: inv.payment_hash },
      );
      const notificationReceived = await notifP;

      observation.nip47 = {
        infoAlias: info?.alias ?? "",
        initialBalance: balBefore,
        paidAmount,
        invoiceCreated: Boolean(inv?.invoice),
        paymentPreimage: payment?.preimage ?? "",
        updatedBalance: balAfter,
        notificationReceived,
      };
    } finally {
      await client.disconnect();
      await service.disconnect();
    }
  }

  // ------------------------------------------------------------------
  // 9. NIP-70 protected event rejection + author-only AUTH acceptance
  // ------------------------------------------------------------------
  {
    await lab.chaosControl.reset();
    const author = await generateKeypair();
    const wrongUser = await generateKeypair();

    const protectedEvent = await createSignedEvent(
      createEvent(
        {
          kind: 1,
          tags: withProtectedTag([["t", "nip70-eval"]]),
          content: "protected-author-only",
          created_at: Math.floor(Date.now() / 1000),
        },
        author.publicKey,
      ),
      author.privateKey,
    );

    const relayWrong = new Relay(chaos.url, {
      autoReconnect: false,
      connectionTimeout: 3000,
    });
    const relayAuthor = new Relay(chaos.url, {
      autoReconnect: false,
      connectionTimeout: 3000,
    });

    try {
      let wrongChallenge = "";
      relayWrong.on(RelayEvent.Auth, (ch) => {
        wrongChallenge = ch;
      });
      await relayWrong.connect();

      // 1) Unauthenticated attempt -> rejected with auth-required: + challenge sent
      const unauthRes = await relayWrong.publish(protectedEvent, {
        timeout: 2000,
      });
      await sleep(50);

      // 2) Authenticate as wrong user -> STILL rejected with auth-required:
      const wrongAuth = await createSignedAuthEvent(
        wrongChallenge,
        chaos.url,
        wrongUser.privateKey,
      );
      await relayWrong.authenticate(wrongAuth, { timeout: 2000 });
      const wrongRes = await relayWrong.publish(protectedEvent, {
        timeout: 2000,
      });

      // 3) Author authenticates -> accepted and readable
      let authorChallenge = "";
      relayAuthor.on(RelayEvent.Auth, (ch) => {
        authorChallenge = ch;
      });
      await relayAuthor.connect();
      await relayAuthor.publish(protectedEvent, { timeout: 2000 }); // triggers challenge
      await sleep(50);

      const authorAuth = await createSignedAuthEvent(
        authorChallenge,
        chaos.url,
        author.privateKey,
      );
      await relayAuthor.authenticate(authorAuth, { timeout: 2000 });
      const authorRes = await relayAuthor.publish(protectedEvent, {
        timeout: 2000,
      });

      const fetched = [];
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        const subId = relayAuthor.subscribe(
          [{ ids: [protectedEvent.id] }],
          (ev) => fetched.push(ev),
          () => {
            clearTimeout(t);
            relayAuthor.unsubscribe(subId);
            resolve();
          },
        );
      });

      observation.nip70 = {
        hasProtectedTag: hasProtectedTag(protectedEvent),
        unauthRejectedWithAuthRequired:
          unauthRes.success === false &&
          String(unauthRes.reason ?? "").includes("auth-required:"),
        wrongPubkeyRejectedWithAuthRequired:
          wrongRes.success === false &&
          String(wrongRes.reason ?? "").includes("auth-required:"),
        authorAuthedAccepted: authorRes.success === true,
        readbackMatched: fetched.some((e) => e.id === protectedEvent.id),
      };
    } finally {
      relayWrong.disconnect();
      relayAuthor.disconnect();
    }
  }

  // ------------------------------------------------------------------
  // 10. NIP-86 JSON-RPC + NIP-98 HTTP Auth against Go chaos-relay
  // ------------------------------------------------------------------
  {
    await lab.chaosControl.reset();
    const adminKeys = await generateKeypair();
    const targetKeys = await generateKeypair();
    await lab.chaosControl.setConfig({
      adminPubkeys: [adminKeys.publicKey],
    });

    const unauthClient = new RelayManagementClient(chaos.url);
    let unauthStatus = 0;
    try {
      await unauthClient.supportedMethods();
    } catch (err) {
      if (err instanceof RelayManagementError) {
        unauthStatus = err.status ?? 0;
      }
    }

    const adminClient = new RelayManagementClient(chaos.url, {
      signer: new LocalKeySigner(adminKeys.privateKey),
    });

    const methods = await adminClient.supportedMethods();
    const banOk = await adminClient.banPubkey(
      targetKeys.publicKey,
      "eval-banned",
    );
    const bannedList = await adminClient.listBannedPubkeys();
    const bannedListContainsTarget = bannedList.some(
      (entry) => entry.pubkey === targetKeys.publicKey,
    );

    const relay = new Relay(chaos.url, {
      autoReconnect: false,
      connectionTimeout: 3000,
    });
    let bannedEventRejected = false;
    let unbannedEventAccepted = false;
    let unbanOk = false;
    try {
      await relay.connect();
      const evWhileBanned = await createSignedEvent(
        createTextNote("from-banned-user", targetKeys.privateKey),
        targetKeys.privateKey,
      );
      const bannedPub = await relay.publish(evWhileBanned, { timeout: 2000 });
      bannedEventRejected =
        bannedPub.success === false &&
        String(bannedPub.reason ?? "").includes("blocked:");

      unbanOk = await adminClient.unbanPubkey(targetKeys.publicKey);
      const evAfterUnban = await createSignedEvent(
        createTextNote("from-unbanned-user", targetKeys.privateKey),
        targetKeys.privateKey,
      );
      const unbannedPub = await relay.publish(evAfterUnban, { timeout: 2000 });
      unbannedEventAccepted = unbannedPub.success === true;
    } finally {
      relay.disconnect();
    }

    const renamed = "SNSTR NIP-86 Renamed Chaos Relay";
    await adminClient.changeRelayName(renamed);
    const updatedInfo = await fetchRelayInformation(chaos.url, {
      useCache: false,
    });

    await lab.chaosControl.reset();

    observation.nip86 = {
      unauthStatus,
      supportedMethodsIncludesBan:
        Array.isArray(methods) && methods.includes("banpubkey"),
      banOk,
      bannedListContainsTarget,
      bannedEventRejected,
      unbanOk,
      unbannedEventAccepted,
      nip11NameUpdated: updatedInfo?.name === renamed,
    };
  }

  return observation;
}
