/**
 * Pure, deterministic graders for all 5 snstr evaluation suites.
 *
 * Shared by:
 *  - `evals/run.mjs` (live runs against the Hermetic Local Relay Lab)
 *  - `evals/validate.mjs` (offline adversarial grader calibration in CI)
 *
 * Every grader separates binary deterministic hard gates from soft metrics.
 * Any failed hard gate forces `ok: false`.
 */

const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX128_RE = /^[0-9a-f]{128}$/;

function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isNonEmptyStr(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isHex64(v) {
  return typeof v === "string" && HEX64_RE.test(v);
}

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function gate(id, passed, reason) {
  return { id, passed: Boolean(passed), reason };
}

function finalize(gates, metrics = []) {
  const passedCount = gates.filter((g) => g.passed).length;
  const failedCount = gates.length - passedCount;
  return {
    ok: gates.length > 0 && failedCount === 0,
    passedCount,
    failedCount,
    gates,
    metrics,
  };
}

/**
 * Suite 1: Real-Relay NIP Compliance & nak Oracle Interop
 */
export function gradeNipCompliance(obs) {
  const o = isObj(obs) ? obs : {};
  const gates = [];

  // 1. nip01_mixed_relays_tiebreak
  {
    const t = isObj(o.nip01) ? o.nip01 : {};
    const rep = isObj(t.replaceable) ? t.replaceable : {};
    const addr = isObj(t.addressable) ? t.addressable : {};
    const validIds =
      isHex64(rep.smallerId) &&
      isHex64(rep.largerId) &&
      rep.smallerId < rep.largerId &&
      isHex64(addr.smallerId) &&
      isHex64(addr.largerId) &&
      addr.smallerId < addr.largerId;
    const perRelay = isObj(t.perRelayWinners) ? t.perRelayWinners : {};
    // Strict NIP-01 tie-breaker relays (strfry, Go chaos-relay, and snstr/testing NostrRelay)
    const strictRelaysOk = ["strfry", "chaos", "testingRelay"].every((name) => {
      const r = isObj(perRelay[name]) ? perRelay[name] : {};
      return (
        r.replaceableWinnerId === rep.smallerId &&
        r.replaceableCount === 1 &&
        r.addressableWinnerId === addr.smallerId &&
        r.addressableCount === 1
      );
    });
    // Strictly newer timestamp replacement across all 3 real relays including nostr-rs-relay
    const newer = isObj(t.newerReplacement) ? t.newerReplacement : {};
    const newerPerRelay = isObj(newer.perRelay) ? newer.perRelay : {};
    const newerOk =
      isHex64(newer.newerId) &&
      isHex64(newer.olderId) &&
      newer.newerId !== newer.olderId &&
      ["strfry", "nostrRs", "chaos"].every((name) => {
        const r = isObj(newerPerRelay[name]) ? newerPerRelay[name] : {};
        return r.winnerId === newer.newerId && r.count === 1;
      });
    const ok =
      validIds &&
      strictRelaysOk &&
      newerOk &&
      t.poolReplaceableWinnerId === rep.smallerId &&
      t.poolReplaceableCount === 1 &&
      t.poolAddressableWinnerId === addr.smallerId &&
      t.poolAddressableCount === 1 &&
      t.reverseOrderExact === true &&
      t.nakVerified === true;
    gates.push(
      gate(
        "nip01_mixed_relays_tiebreak",
        ok,
        ok
          ? "strfry, chaos-relay, snstr/testing, and mixed-relay RelayPool (reconciling nostr-rs-relay) all resolved canonical NIP-01 smaller-ID winner (both orders, nak-verified)"
          : "NIP-01 tie-breaker or mixed-relay replaceable/addressable reconciliation failed",
      ),
    );
  }

  // 2. nip09_deletion
  {
    const d = isObj(o.nip09) ? o.nip09 : {};
    const ok =
      isHex64(d.targetEventId) &&
      isHex64(d.deletionEventId) &&
      d.preDeleteFound === true &&
      d.deleteAccepted === true &&
      d.postDeleteCountStrfry === 0 &&
      d.postDeleteCountChaos === 0 &&
      d.unauthorizedDeleteBlocked === true;
    gates.push(
      gate(
        "nip09_deletion",
        ok,
        ok
          ? "NIP-09 kind 5 deletion removed author's event on strfry and chaos-relay while blocking unauthorized cross-author deletion"
          : "NIP-09 deletion failed verification or unauthorized deletion was not blocked",
      ),
    );
  }

  // 3. nip11_relay_info
  {
    const n11 = isObj(o.nip11) ? o.nip11 : {};
    const relays = isObj(n11.relays) ? n11.relays : {};
    const all3 = ["strfry", "nostrRs", "chaos"].every((k) => {
      const info = isObj(relays[k]) ? relays[k] : {};
      return (
        isNonEmptyStr(info.name) &&
        Array.isArray(info.supported_nips) &&
        info.supported_nips.includes(1)
      );
    });
    const ok = all3 && n11.nakRelayMatched === true;
    gates.push(
      gate(
        "nip11_relay_info",
        ok,
        ok
          ? "NIP-11 JSON documents fetched for strfry, nostr-rs-relay, and chaos-relay and cross-checked with nak relay"
          : "NIP-11 relay info missing or mismatched with nak oracle",
      ),
    );
  }

  // 4. nip17_44_04_nak_interop
  {
    const enc = isObj(o.nip17_44_04) ? o.nip17_44_04 : {};
    const expected = enc.expectedPlaintext;
    const gift = isObj(enc.nip17) ? enc.nip17 : {};
    const ok =
      isNonEmptyStr(expected) &&
      enc.nip44SnstrToNak === expected &&
      enc.nip44NakToSnstr === expected &&
      enc.nip04SnstrToNak === expected &&
      enc.nip04NakToSnstr === expected &&
      gift.wrapKind === 1059 &&
      gift.rumorKind === 14 &&
      gift.nakVerified === true &&
      isHex64(gift.senderPubkey) &&
      gift.decryptedSenderPubkey === gift.senderPubkey &&
      gift.decryptedContent === expected;
    gates.push(
      gate(
        "nip17_44_04_nak_interop",
        ok,
        ok
          ? "NIP-44 & NIP-04 bidirectional interop with nak CLI and NIP-17 gift wrap round-trip over strfry passed"
          : "NIP-17/44/04 encryption interop or gift-wrap decryption mismatch",
      ),
    );
  }

  // 5. nip19_21_nak_crosscheck
  {
    const n19 = isObj(o.nip19_21) ? o.nip19_21 : {};
    const ok =
      n19.npubExactMatch === true &&
      n19.nsecExactMatch === true &&
      n19.nprofileExactMatch === true &&
      n19.neventExactMatch === true &&
      n19.naddrExactMatch === true &&
      n19.nip21UriExactMatch === true &&
      n19.nakToSnstrMatch === true;
    gates.push(
      gate(
        "nip19_21_nak_crosscheck",
        ok,
        ok
          ? "NIP-19 (npub/nsec/nprofile/nevent/naddr) and NIP-21 nostr: URIs cross-verified bidirectionally with nak"
          : "NIP-19/21 entity encoding or decoding diverged from nak oracle",
      ),
    );
  }

  // 6. nip42_auth_challenge_retry
  {
    const n42 = isObj(o.nip42) ? o.nip42 : {};
    const ok =
      isNonEmptyStr(n42.challenge) &&
      n42.unauthEventRejectedWithAuthRequired === true &&
      n42.unauthReqClosedWithAuthRequired === true &&
      n42.authOk === true &&
      n42.postAuthEventAccepted === true &&
      n42.postAuthReadbackMatched === true;
    gates.push(
      gate(
        "nip42_auth_challenge_retry",
        ok,
        ok
          ? "NIP-42 AUTH challenge enforced before auth, validated signed kind 22242 proof, and unlocked publish/subscribe retry"
          : "NIP-42 AUTH flow did not enforce pre-auth rejection or post-auth retry",
      ),
    );
  }

  // 7. nip46_remote_signer_real_relay
  {
    const n46 = isObj(o.nip46) ? o.nip46 : {};
    const ok =
      n46.pingResult === "pong" &&
      n46.remotePubkeyMatchesUser === true &&
      n46.publishedAuthorMatchesUser === true &&
      n46.readbackFromRealRelay === true &&
      n46.nakVerified === true &&
      n46.remoteNip44RoundTripMatched === true;
    gates.push(
      gate(
        "nip46_remote_signer_real_relay",
        ok,
        ok
          ? "NIP-46 Bunker + RemoteSignerClient + Nip46Signer completed ping, remote sign/publish, nak verify, and remote NIP-44 over real strfry"
          : "NIP-46 remote signing session failed one or more end-to-end checks",
      ),
    );
  }

  // 8. nip47_nwc_real_relay
  {
    const n47 = isObj(o.nip47) ? o.nip47 : {};
    const ok =
      isNonEmptyStr(n47.infoAlias) &&
      isFiniteNum(n47.initialBalance) &&
      n47.initialBalance > 0 &&
      isFiniteNum(n47.paidAmount) &&
      n47.paidAmount > 0 &&
      n47.invoiceCreated === true &&
      typeof n47.paymentPreimage === "string" &&
      HEX64_RE.test(n47.paymentPreimage) &&
      n47.updatedBalance === n47.initialBalance - n47.paidAmount &&
      n47.notificationReceived === true;
    gates.push(
      gate(
        "nip47_nwc_real_relay",
        ok,
        ok
          ? "NIP-47 NWC service + client completed getInfo, balance, makeInvoice, payInvoice, balance update, and NIP-44 notification over real strfry"
          : "NIP-47 NWC real-relay session failed verification",
      ),
    );
  }

  // 9. nip70_protected_rejection
  {
    const n70 = isObj(o.nip70) ? o.nip70 : {};
    const ok =
      n70.hasProtectedTag === true &&
      n70.unauthRejectedWithAuthRequired === true &&
      n70.wrongPubkeyRejectedWithAuthRequired === true &&
      n70.authorAuthedAccepted === true &&
      n70.readbackMatched === true;
    gates.push(
      gate(
        "nip70_protected_rejection",
        ok,
        ok
          ? "NIP-70 protected event rejected unauthenticated and wrong-pubkey senders, accepted authenticated author"
          : "NIP-70 protected event authorization check failed",
      ),
    );
  }

  // 10. nip86_rpc_nip98_auth
  {
    const n86 = isObj(o.nip86) ? o.nip86 : {};
    const ok =
      n86.unauthStatus === 401 &&
      n86.supportedMethodsIncludesBan === true &&
      n86.banOk === true &&
      n86.bannedListContainsTarget === true &&
      n86.bannedEventRejected === true &&
      n86.unbanOk === true &&
      n86.unbannedEventAccepted === true &&
      n86.nip11NameUpdated === true;
    gates.push(
      gate(
        "nip86_rpc_nip98_auth",
        ok,
        ok
          ? "NIP-86 JSON-RPC + NIP-98 HTTP auth enforced 401 when unsigned, executed ban/unban with live relay enforcement, and updated NIP-11 metadata"
          : "NIP-86 RPC or NIP-98 HTTP auth verification failed",
      ),
    );
  }

  return finalize(gates);
}

/**
 * Suite 2: Chaos Lifecycle, Handle-Leak Clean Exit (Node + Bun) & Ardia Browser ESM
 */
export function gradeChaosLifecycle(obs) {
  const o = isObj(obs) ? obs : {};
  const gates = [];

  // 1. mixed_5_relay_publish_partition
  {
    const m = isObj(o.mixed5Relay) ? o.mixed5Relay : {};
    const exp = isObj(m.expectedUrls) ? m.expectedUrls : {};
    const accepted = Array.isArray(m.accepted) ? m.accepted : [];
    const rejected = isObj(m.rejected) ? m.rejected : {};
    const failed = isObj(m.failed) ? m.failed : {};
    const rejectedKeys = Object.keys(rejected);
    const failedKeys = Object.keys(failed);
    const allUrls = [...accepted, ...rejectedKeys, ...failedKeys];
    const uniqueCount = new Set(allUrls).size;

    const acceptedSetOk =
      isNonEmptyStr(exp.strfry) &&
      isNonEmptyStr(exp.chaosSlow) &&
      accepted.length === 2 &&
      accepted.includes(exp.strfry) &&
      accepted.includes(exp.chaosSlow);

    const rejectedOk =
      isNonEmptyStr(exp.authRequired) &&
      isNonEmptyStr(exp.rateLimited) &&
      rejectedKeys.length === 2 &&
      String(rejected[exp.authRequired] ?? "").startsWith("auth-required") &&
      String(rejected[exp.rateLimited] ?? "").startsWith("rate-limited");

    const failedOk =
      isNonEmptyStr(exp.blackhole) &&
      failedKeys.length === 1 &&
      failedKeys.includes(exp.blackhole);

    const disjointOk = allUrls.length === 5 && uniqueCount === 5;

    const sub = isObj(m.subscribeResilience) ? m.subscribeResilience : {};
    const subOk =
      sub.receivedHealthyEvent === true &&
      sub.onEoseCount === 1 &&
      Array.isArray(sub.closedRelays) &&
      sub.closedRelays.includes(exp.authRequired) &&
      Array.isArray(sub.errorRelays) &&
      sub.errorRelays.includes(exp.blackhole);

    const ok =
      m.reportOk === true &&
      acceptedSetOk &&
      rejectedOk &&
      failedOk &&
      disjointOk &&
      subOk;
    gates.push(
      gate(
        "mixed_5_relay_publish_partition",
        ok,
        ok
          ? "5-relay PublishReport partitioned cleanly (2 accepted, 2 rejected [auth-required + rate-limited], 1 failed [blackhole]) and subscribe tolerated partial failure"
          : "5-relay PublishReport partition or subscribe partial-failure behavior did not match exact expectations",
      ),
    );
  }

  // 2. midstream_disconnect_reconnect_and_malformed
  {
    const r = isObj(o.reconnectAndMalformed) ? o.reconnectAndMalformed : {};
    const ok =
      r.noteBeforeDropReceived === true &&
      isFiniteNum(r.malformedErrorCount) &&
      r.malformedErrorCount >= 1 &&
      r.noteAfterMalformedReceived === true &&
      isFiniteNum(r.disconnectCount) &&
      r.disconnectCount >= 1 &&
      isFiniteNum(r.reconnectCount) &&
      r.reconnectCount >= 1 &&
      r.noteAfterReconnectReceived === true;
    gates.push(
      gate(
        "midstream_disconnect_reconnect_and_malformed",
        ok,
        ok
          ? "Relay survived malformed ingress, reconnected after abrupt mid-stream disconnect, and restored live subscription"
          : "Relay failed malformed-frame resilience or mid-stream reconnect subscription recovery",
      ),
    );
  }

  // 3. clean_exit_node_subprocess
  {
    const n = isObj(o.nodeExit) ? o.nodeExit : {};
    const ok =
      n.exitCode === 0 &&
      n.timedOut === false &&
      n.naturalExit === true &&
      n.publishedOk === true &&
      isFiniteNum(n.fetchedCount) &&
      n.fetchedCount >= 1;
    gates.push(
      gate(
        "clean_exit_node_subprocess",
        ok,
        ok
          ? `Node subprocess exited naturally with code 0 (${n.durationMs ?? "?"}ms, zero leaked handles)`
          : "Node subprocess failed, timed out, or leaked active handles after pool.close()",
      ),
    );
  }

  // 4. clean_exit_bun_subprocess
  {
    const b = isObj(o.bunExit) ? o.bunExit : {};
    const ok =
      b.exitCode === 0 &&
      b.timedOut === false &&
      b.naturalExit === true &&
      b.publishedOk === true &&
      isFiniteNum(b.fetchedCount) &&
      b.fetchedCount >= 1;
    gates.push(
      gate(
        "clean_exit_bun_subprocess",
        ok,
        ok
          ? `Bun subprocess exited naturally with code 0 (${b.durationMs ?? "?"}ms, zero leaked handles)`
          : "Bun subprocess failed, timed out, or leaked active handles after pool.close()",
      ),
    );
  }

  // 5. browser_ardia_esm_webcrypto_ws
  {
    const br = isObj(o.ardiaBrowser) ? o.ardiaBrowser : {};
    const ok =
      br.browserOk === true &&
      br.webCryptoOk === true &&
      br.nip44Ok === true &&
      br.wsRoundTripOk === true &&
      br.pageErrorsCount === 0 &&
      isHex64(br.publishedEventId) &&
      br.nodeVerifiedBrowserEventOnStrfry === true &&
      isNonEmptyStr(br.userAgent);
    gates.push(
      gate(
        "browser_ardia_esm_webcrypto_ws",
        ok,
        ok
          ? "Headless Ardia loaded built snstr ESM, signed via WebCrypto, ran NIP-44, and round-tripped WebSocket event through real strfry"
          : "Headless Ardia browser ESM/WebCrypto/WebSocket verification failed",
      ),
    );
  }

  const metrics = [];
  if (isFiniteNum(o.nodeExit?.durationMs)) {
    metrics.push(["node_clean_exit_ms", Math.round(o.nodeExit.durationMs)]);
  }
  if (isFiniteNum(o.bunExit?.durationMs)) {
    metrics.push(["bun_clean_exit_ms", Math.round(o.bunExit.durationMs)]);
  }
  if (isFiniteNum(o.ardiaBrowser?.durationMs)) {
    metrics.push([
      "ardia_esm_roundtrip_ms",
      Math.round(o.ardiaBrowser.durationMs),
    ]);
  }

  return finalize(gates, metrics);
}

/**
 * Suite 3: Deterministic Crypto, Pool & Memory Benchmarks
 */
export function gradeBenchmarks(obs) {
  const o = isObj(obs) ? obs : {};
  const gates = [];

  const cryptoM = isObj(o.crypto) ? o.crypto : {};
  const cryptoFields = [
    "sign_event_ops_sec",
    "verify_sig_ops_sec",
    "nip44_100b_ops_sec",
    "nip44_4kb_ops_sec",
    "nip44_64kb_ops_sec",
    "nip19_roundtrip_ops_sec",
  ];
  const cryptoOk =
    cryptoM.errors === 0 &&
    cryptoFields.every((k) => isFiniteNum(cryptoM[k]) && cryptoM[k] > 0);
  gates.push(
    gate(
      "crypto_throughput_sanity",
      cryptoOk,
      cryptoOk
        ? "All 6 crypto/NIP-44/NIP-19 benchmarks completed with zero errors and positive ops/sec"
        : "One or more crypto benchmarks errored or reported non-positive throughput",
    ),
  );

  const poolM = isObj(o.pool) ? o.pool : {};
  const acceptedByRelay = isObj(poolM.fanInPublishAcceptedByRelay)
    ? poolM.fanInPublishAcceptedByRelay
    : {};
  const fetchedByRelay = isObj(poolM.fanInPerRelayFetched)
    ? poolM.fanInPerRelayFetched
    : {};
  const all3Published = ["strfry", "nostrRs", "chaos"].every(
    (name) => acceptedByRelay[name] === 20,
  );
  const all3Stored = ["strfry", "nostrRs", "chaos"].every(
    (name) => fetchedByRelay[name] === 20,
  );
  const poolOk =
    poolM.burstAttempted === 50 &&
    poolM.burstAccepted === 50 &&
    isFiniteNum(poolM.strfry_burst_50_ms) &&
    poolM.strfry_burst_50_ms > 0 &&
    poolM.fanInExpected === 20 &&
    poolM.fanInPublishOkCount === 20 &&
    all3Published &&
    all3Stored &&
    poolM.fanInReceived === 20 &&
    poolM.fanInDuplicates === 0 &&
    isFiniteNum(poolM.fanin_3relay_dedupe_ms) &&
    poolM.fanin_3relay_dedupe_ms > 0;
  gates.push(
    gate(
      "strfry_burst_and_fanin_dedupe",
      poolOk,
      poolOk
        ? `strfry burst 50/50 (${Math.round(poolM.strfry_burst_50_ms)}ms) and 3-relay fan-in 20/20 across all 3 relays with 0 duplicates (${Math.round(poolM.fanin_3relay_dedupe_ms)}ms)`
        : `strfry burst publish or 3-relay fan-in deduplication failed exact invariants (burst=${poolM.burstAccepted}/${poolM.burstAttempted}, publishOk=${poolM.fanInPublishOkCount}/20, acceptedByRelay=${JSON.stringify(acceptedByRelay)}, perRelayFetched=${JSON.stringify(fetchedByRelay)}, merged=${poolM.fanInReceived}/20, dupes=${poolM.fanInDuplicates})`,
    ),
  );

  const memM = isObj(o.memory) ? o.memory : {};
  const memOk =
    memM.cycles === 500 &&
    memM.exitCode === 0 &&
    isFiniteNum(memM.sub_500_cycles_heap_delta_mb) &&
    memM.sub_500_cycles_heap_delta_mb < 25;
  gates.push(
    gate(
      "subscription_heap_leak_check",
      memOk,
      memOk
        ? `500-cycle subscription heap delta stayed bounded (${memM.sub_500_cycles_heap_delta_mb} MB < 25 MB) with clean exit 0`
        : `Subscription heap leak check failed (cycles=${memM.cycles}, exitCode=${memM.exitCode}, deltaMB=${memM.sub_500_cycles_heap_delta_mb})`,
    ),
  );

  const metrics = [];
  for (const k of cryptoFields) {
    if (isFiniteNum(cryptoM[k])) metrics.push([k, Math.round(cryptoM[k])]);
  }
  if (isFiniteNum(poolM.strfry_burst_50_ms)) {
    metrics.push(["strfry_burst_50_ms", Math.round(poolM.strfry_burst_50_ms)]);
  }
  if (isFiniteNum(poolM.fanin_3relay_dedupe_ms)) {
    metrics.push([
      "fanin_3relay_dedupe_ms",
      Math.round(poolM.fanin_3relay_dedupe_ms),
    ]);
  }
  if (isFiniteNum(memM.sub_500_cycles_heap_delta_mb)) {
    metrics.push([
      "sub_500_cycles_heap_delta_mb",
      Number(memM.sub_500_cycles_heap_delta_mb.toFixed(2)),
    ]);
  }

  return finalize(gates, metrics);
}

/**
 * Suite 4: Downstream Consumer Contract (nostr-agent-interface)
 */
export function gradeConsumerContracts(obs) {
  const o = isObj(obs) ? obs : {};
  const gates = [];

  const setup = isObj(o.setup) ? o.setup : {};
  const setupOk =
    setup.tarballCreated === true &&
    isNonEmptyStr(setup.tempDir) &&
    isNonEmptyStr(setup.sourceDir) &&
    setup.tempDir !== setup.sourceDir &&
    setup.installedFromTarball === true;
  gates.push(
    gate(
      "pack_and_isolated_copy",
      setupOk,
      setupOk
        ? "Packed local snstr tarball and installed into disposable temp copy of nostr-agent-interface"
        : "Failed to pack snstr or isolate nostr-agent-interface in a temp directory",
    ),
  );

  const tests = isObj(o.testRun) ? o.testRun : {};
  const testsOk =
    tests.exitCode === 0 &&
    isFiniteNum(tests.passedTests) &&
    tests.passedTests >= 100 &&
    tests.failedTests === 0;
  gates.push(
    gate(
      "nai_test_suite_passes",
      testsOk,
      testsOk
        ? `nostr-agent-interface test suite passed (${tests.passedTests} passed, 0 failed)`
        : `nostr-agent-interface test suite failed (exitCode=${tests.exitCode}, passed=${tests.passedTests}, failed=${tests.failedTests})`,
    ),
  );

  const live = isObj(o.liveRelayCheck) ? o.liveRelayCheck : {};
  const liveOk =
    live.publishedOk === true &&
    isHex64(live.publishedEventId) &&
    live.fetchedEventId === live.publishedEventId &&
    typeof live.relayUrl === "string" &&
    live.relayUrl.startsWith("ws://127.0.0.1:");
  gates.push(
    gate(
      "nai_live_local_relay_roundtrip",
      liveOk,
      liveOk
        ? "nostr-agent-interface CompatibleRelayPool published and read back signed note on local strfry"
        : "nostr-agent-interface live local-relay publish/readback check failed",
    ),
  );

  const guard = isObj(o.nonMutation) ? o.nonMutation : {};
  const guardOk =
    typeof guard.gitStatusBefore === "string" &&
    typeof guard.gitStatusAfter === "string" &&
    guard.gitStatusBefore === guard.gitStatusAfter;
  gates.push(
    gate(
      "original_nai_untouched",
      guardOk,
      guardOk
        ? "Original nostr-agent-interface working tree remained byte-for-byte untouched"
        : "Original nostr-agent-interface git status changed or was not checked",
    ),
  );

  const metrics = [];
  if (isFiniteNum(tests.passedTests)) {
    metrics.push(["nai_tests_passed", Math.round(tests.passedTests)]);
  }

  return finalize(gates, metrics);
}

/**
 * Suite 5: Runnable Examples Typecheck & Live Lab Execution
 */
export function gradeDocsExamples(obs) {
  const o = isObj(obs) ? obs : {};
  const gates = [];

  const typecheckOk = o.typecheckExitCode === 0;
  gates.push(
    gate(
      "examples_typecheck",
      typecheckOk,
      typecheckOk
        ? "npm run build:examples typechecked all examples with 0 errors"
        : `examples typecheck failed (exitCode=${o.typecheckExitCode})`,
    ),
  );

  const runs = Array.isArray(o.examples) ? o.examples : [];
  const allExamplesOk =
    runs.length >= 20 &&
    runs.every(
      (r) =>
        isObj(r) &&
        isNonEmptyStr(r.file) &&
        r.exitCode === 0 &&
        r.timedOut === false &&
        isNonEmptyStr(r.stdoutSample),
    );
  const liveOk =
    isObj(o.liveLabSnippet) &&
    o.liveLabSnippet.publishedOk === true &&
    isHex64(o.liveLabSnippet.eventId) &&
    o.liveLabSnippet.fetchedEventId === o.liveLabSnippet.eventId &&
    o.liveLabSnippet.nip11Ok === true;
  const execOk = allExamplesOk && liveOk;
  gates.push(
    gate(
      "examples_execute_clean",
      execOk,
      execOk
        ? `Executed ${runs.length}/${runs.length} examples cleanly plus live strfry snippet verification`
        : `Example execution failed (${runs.filter((r) => r?.exitCode === 0).length}/${runs.length} passed, liveLabSnippet=${liveOk})`,
    ),
  );

  const passedExamples = runs.filter((r) => r?.exitCode === 0).length;
  const metrics = [
    ["examples_executed", runs.length],
    ["examples_passed", passedExamples],
  ];
  return finalize(gates, metrics);
}

export const GRADERS = {
  gradeNipCompliance,
  gradeChaosLifecycle,
  gradeBenchmarks,
  gradeConsumerContracts,
  gradeDocsExamples,
};

// Exported for sanity checks in tests/validation
export { HEX64_RE, HEX128_RE };
