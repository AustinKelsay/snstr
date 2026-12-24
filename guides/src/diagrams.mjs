/**
 * Crisp, theme-aware inline SVG architecture & protocol diagrams.
 * Zero external CDN dependencies: renders 100% offline in dark and light modes.
 */

export const DIAGRAMS = [
  {
    id: "diagram-stack",
    badge: "Architecture Diagram",
    title: "SNSTR 1.0 Stack Mental Model & PublishReport Partition",
    caption:
      "Every write flows through a composable Signer into NostrClient and RelayPool. Partial relay failures never lose visibility: PublishReport partitions each relay into accepted, rejected (OK=false), or failed (transport/timeout).",
    svg: `<svg viewBox="0 0 920 360" width="920" height="360" role="img" aria-labelledby="stack-title stack-desc" class="guide-svg">
  <title id="stack-title">SNSTR 1.0 Stack Mental Model and PublishReport State Machine</title>
  <desc id="stack-desc">Diagram showing Signer feeding NostrClient, RelayPool, individual Relays, and the PublishReport outcome buckets: accepted, rejected, and failed.</desc>
  <defs>
    <marker id="arrow-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-accent)"/>
    </marker>
    <marker id="arrow-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-line)"/>
    </marker>
    <marker id="arrow-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-ok)"/>
    </marker>
    <marker id="arrow-warn" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-warn)"/>
    </marker>
    <marker id="arrow-err" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-err)"/>
    </marker>
  </defs>

  <!-- Layer 1: Signer -->
  <rect x="14" y="34" width="182" height="122" rx="12" fill="var(--svg-card)" stroke="var(--svg-accent)" stroke-width="1.5"/>
  <text x="28" y="60" fill="var(--svg-accent)" font-size="10.5" font-weight="700" letter-spacing="0.08em">SIGNER INTERFACE</text>
  <text x="28" y="84" fill="var(--svg-text)" font-size="13.5" font-weight="700">Composable Signer</text>
  <text x="28" y="106" fill="var(--svg-muted)" font-size="11" font-family="var(--font-mono)">LocalKeySigner</text>
  <text x="28" y="124" fill="var(--svg-muted)" font-size="11" font-family="var(--font-mono)">Nip07Signer</text>
  <text x="28" y="142" fill="var(--svg-muted)" font-size="11" font-family="var(--font-mono)">Nip46Signer</text>

  <!-- Layer 2: NostrClient -->
  <rect x="234" y="34" width="232" height="122" rx="12" fill="var(--svg-card)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="250" y="60" fill="var(--svg-muted)" font-size="10.5" font-weight="700" letter-spacing="0.08em">SNSTR/CLIENT</text>
  <text x="250" y="84" fill="var(--svg-text)" font-size="13.5" font-weight="700">NostrClient</text>
  <text x="250" y="106" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">publishTextNote() / publish()</text>
  <text x="250" y="124" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">fetchMany() / stream()</text>
  <text x="250" y="142" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">authenticate() / await using</text>

  <!-- Layer 3: RelayPool -->
  <rect x="504" y="34" width="222" height="122" rx="12" fill="var(--svg-card)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="520" y="60" fill="var(--svg-muted)" font-size="10.5" font-weight="700" letter-spacing="0.08em">SNSTR/POOL</text>
  <text x="520" y="84" fill="var(--svg-text)" font-size="13.5" font-weight="700">RelayPool</text>
  <text x="520" y="106" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">dedupe + NIP-01 sort</text>
  <text x="520" y="124" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">eoseTimeoutMs + AbortSignal</text>
  <text x="520" y="142" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">SubscriptionHandle</text>

  <!-- Layer 4: Relays -->
  <rect x="762" y="24" width="144" height="40" rx="8" fill="var(--svg-card-alt)" stroke="var(--svg-ok)" stroke-width="1.25"/>
  <text x="776" y="49" fill="var(--svg-text)" font-size="11.5" font-family="var(--font-mono)">Relay A (strfry)</text>

  <rect x="762" y="76" width="144" height="40" rx="8" fill="var(--svg-card-alt)" stroke="var(--svg-warn)" stroke-width="1.25"/>
  <text x="776" y="101" fill="var(--svg-text)" font-size="11.5" font-family="var(--font-mono)">Relay B (auth)</text>

  <rect x="762" y="128" width="144" height="40" rx="8" fill="var(--svg-card-alt)" stroke="var(--svg-err)" stroke-width="1.25"/>
  <text x="776" y="153" fill="var(--svg-text)" font-size="11.5" font-family="var(--font-mono)">Relay C (down)</text>

  <!-- Arrows top flow -->
  <line x1="196" y1="95" x2="232" y2="95" stroke="var(--svg-accent)" stroke-width="1.75" marker-end="url(#arrow-accent)"/>
  <line x1="466" y1="95" x2="502" y2="95" stroke="var(--svg-line)" stroke-width="1.75" marker-end="url(#arrow-muted)"/>
  <line x1="726" y1="70" x2="760" y2="46" stroke="var(--svg-ok)" stroke-width="1.5" marker-end="url(#arrow-ok)"/>
  <line x1="726" y1="95" x2="760" y2="96" stroke="var(--svg-warn)" stroke-width="1.5" marker-end="url(#arrow-warn)"/>
  <line x1="726" y1="120" x2="760" y2="146" stroke="var(--svg-err)" stroke-width="1.5" marker-end="url(#arrow-err)"/>

  <!-- PublishReport Box -->
  <rect x="20" y="206" width="880" height="134" rx="14" fill="var(--svg-card-alt)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="40" y="233" fill="var(--svg-accent)" font-size="11.5" font-weight="700" letter-spacing="0.08em">PUBLISHREPORT STATE PARTITION (NON-THROWING PARTIAL FAILURE MODEL)</text>
  <text x="640" y="233" fill="var(--svg-text)" font-size="12" font-family="var(--font-mono)">ok = accepted.length &gt;= minSuccess</text>

  <!-- Bucket 1: accepted -->
  <rect x="40" y="250" width="260" height="72" rx="10" fill="var(--svg-card)" stroke="var(--svg-ok)" stroke-width="1.4"/>
  <text x="56" y="274" fill="var(--svg-ok)" font-size="12.5" font-weight="700" font-family="var(--font-mono)">accepted: string[]</text>
  <text x="56" y="294" fill="var(--svg-muted)" font-size="11.5">Relay replied ["OK", id, true, ""]</text>
  <text x="56" y="311" fill="var(--svg-muted)" font-size="11">Counts toward minSuccess (default 1)</text>

  <!-- Bucket 2: rejected -->
  <rect x="330" y="250" width="260" height="72" rx="10" fill="var(--svg-card)" stroke="var(--svg-warn)" stroke-width="1.4"/>
  <text x="346" y="274" fill="var(--svg-warn)" font-size="12.5" font-weight="700" font-family="var(--font-mono)">rejected: Map&lt;url, reason&gt;</text>
  <text x="346" y="294" fill="var(--svg-muted)" font-size="11.5">Relay replied ["OK", id, false, msg]</text>
  <text x="346" y="311" fill="var(--svg-muted)" font-size="11">auth-required:, rate-limited:, blocked:</text>

  <!-- Bucket 3: failed -->
  <rect x="620" y="250" width="260" height="72" rx="10" fill="var(--svg-card)" stroke="var(--svg-err)" stroke-width="1.4"/>
  <text x="636" y="274" fill="var(--svg-err)" font-size="12.5" font-weight="700" font-family="var(--font-mono)">failed: Map&lt;url, Error&gt;</text>
  <text x="636" y="294" fill="var(--svg-muted)" font-size="11.5">Timeout, DNS/TCP failure, or AbortSignal</text>
  <text x="636" y="311" fill="var(--svg-muted)" font-size="11">Isolated cleanly from healthy relays</text>

  <!-- Downward connector from pool to PublishReport -->
  <line x1="615" y1="156" x2="615" y2="204" stroke="var(--svg-accent)" stroke-width="1.6" stroke-dasharray="5 4" marker-end="url(#arrow-accent)"/>
</svg>`,
  },
  {
    id: "diagram-nip17",
    badge: "Protocol Diagram",
    title: "NIP-17 + NIP-44 Gift Wrap Onion (Rumor -> Seal -> Gift Wrap)",
    caption:
      "Three nested layers hide message content, true sender identity, and real send time from relays. Only the outer kind 1059 event hits the wire, signed by a single-use ephemeral key.",
    svg: `<svg viewBox="0 0 920 350" width="920" height="350" role="img" aria-labelledby="nip17-title nip17-desc" class="guide-svg">
  <title id="nip17-title">NIP-17 and NIP-44 Gift Wrap Onion Diagram</title>
  <desc id="nip17-desc">Nested diagram showing Kind 1059 Gift Wrap containing NIP-44 encrypted Kind 13 Seal containing NIP-44 encrypted unsigned Kind 14 Rumor.</desc>
  <defs>
    <marker id="arrow-nip17" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-accent)"/>
    </marker>
  </defs>

  <!-- Outer Layer: Gift Wrap -->
  <rect x="18" y="20" width="576" height="310" rx="18" fill="var(--svg-card-alt)" stroke="var(--svg-accent)" stroke-width="1.75"/>
  <text x="38" y="48" fill="var(--svg-accent)" font-size="11.5" font-weight="700" letter-spacing="0.06em">OUTER LAYER: KIND 1059 GIFT WRAP (PUBLISHED TO RELAYS)</text>
  <text x="38" y="69" fill="var(--svg-muted)" font-size="10.2" font-family="var(--font-mono)">pubkey: ephemeral_key | tags: [["p", bob]] | created_at: jittered (-48h..now)</text>

  <!-- Middle Layer: Seal -->
  <rect x="44" y="90" width="524" height="218" rx="14" fill="var(--svg-card)" stroke="var(--svg-ok)" stroke-width="1.6"/>
  <text x="64" y="118" fill="var(--svg-ok)" font-size="11.5" font-weight="700" letter-spacing="0.06em">MIDDLE LAYER: KIND 13 SEAL (NIP-44 v2: ephemeral -&gt; bob)</text>
  <text x="64" y="139" fill="var(--svg-muted)" font-size="10.2" font-family="var(--font-mono)">pubkey: alice | sig: signed by Alice | tags: [] | created_at: jittered</text>

  <!-- Inner Layer: Rumor -->
  <rect x="70" y="162" width="472" height="122" rx="12" fill="var(--svg-card-alt)" stroke="var(--svg-warn)" stroke-width="1.6"/>
  <text x="90" y="190" fill="var(--svg-warn)" font-size="11.5" font-weight="700" letter-spacing="0.06em">INNER LAYER: KIND 14 RUMOR (NIP-44 v2: alice -&gt; bob)</text>
  <text x="90" y="214" fill="var(--svg-text)" font-size="10.8" font-family="var(--font-mono)">pubkey: alice_pubkey | sig: OMITTED (deniable rumor)</text>
  <text x="90" y="236" fill="var(--svg-text)" font-size="10.8" font-family="var(--font-mono)">tags: [["p", bob_pubkey]] | created_at: real_unix_ts</text>
  <text x="90" y="258" fill="var(--svg-text)" font-size="10.8" font-family="var(--font-mono)">content: "Meet at 19:00 UTC"</text>

  <!-- Right side: Unwrap Verification Column -->
  <rect x="614" y="20" width="290" height="310" rx="14" fill="var(--svg-card)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="630" y="48" fill="var(--svg-text)" font-size="12" font-weight="700">decryptDirectMessage(wrap, bobPriv)</text>

  <rect x="630" y="68" width="258" height="62" rx="8" fill="var(--svg-card-alt)" stroke="var(--svg-accent)" stroke-width="1.2"/>
  <text x="642" y="89" fill="var(--svg-accent)" font-size="10.5" font-weight="700">1. UNWRAP KIND 1059</text>
  <text x="642" y="107" fill="var(--svg-muted)" font-size="10.2">NIP-44 decrypt (bobPriv + wrap.pubkey)</text>
  <text x="642" y="121" fill="var(--svg-muted)" font-size="10">Verifies HMAC-SHA256 before parse</text>

  <rect x="630" y="148" width="258" height="62" rx="8" fill="var(--svg-card-alt)" stroke="var(--svg-ok)" stroke-width="1.2"/>
  <text x="642" y="169" fill="var(--svg-ok)" font-size="10.5" font-weight="700">2. VERIFY KIND 13 SEAL</text>
  <text x="642" y="187" fill="var(--svg-muted)" font-size="10.2">Verifies BIP-340 signature on seal</text>
  <text x="642" y="201" fill="var(--svg-muted)" font-size="10">NIP-44 decrypt (bobPriv + seal.pubkey)</text>

  <rect x="630" y="228" width="258" height="78" rx="8" fill="var(--svg-card-alt)" stroke="var(--svg-warn)" stroke-width="1.2"/>
  <text x="642" y="249" fill="var(--svg-warn)" font-size="10.5" font-weight="700">3. ANTI-SPOOFING CHECK</text>
  <text x="642" y="267" fill="var(--svg-muted)" font-size="10.2">Asserts rumor.pubkey === seal.pubkey</text>
  <text x="642" y="282" fill="var(--svg-muted)" font-size="10">Prevents forged sender attribution</text>
  <text x="642" y="297" fill="var(--svg-text)" font-size="10.2" font-family="var(--font-mono)">returns DirectMessageRumor</text>

  <!-- Connector arrow -->
  <line x1="594" y1="175" x2="612" y2="175" stroke="var(--svg-accent)" stroke-width="1.75" marker-end="url(#arrow-nip17)"/>
</svg>`,
  },
  {
    id: "diagram-nip42",
    badge: "Sequence Diagram",
    title: "NIP-42 Relay AUTH Challenge, Kind 22242 Proof & Retry Flow",
    caption:
      "When a relay gates reads or writes with auth-required:, SNSTR surfaces the challenge via RelayEvent.Auth, signs a scoped kind 22242 proof via client.authenticate(), and unlocks retries.",
    svg: `<svg viewBox="0 0 920 340" width="920" height="340" role="img" aria-labelledby="nip42-title nip42-desc" class="guide-svg">
  <title id="nip42-title">NIP-42 Relay Authentication Sequence Diagram</title>
  <desc id="nip42-desc">Sequence between NostrClient, Signer, and Relay showing AUTH challenge, kind 22242 signing, OK acceptance, and post-auth EVENT retry.</desc>
  <defs>
    <marker id="seq-right" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-accent)"/>
    </marker>
    <marker id="seq-warn" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-warn)"/>
    </marker>
    <marker id="seq-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-ok)"/>
    </marker>
  </defs>

  <!-- Lifelines -->
  <rect x="44" y="18" width="180" height="40" rx="10" fill="var(--svg-card)" stroke="var(--svg-accent)" stroke-width="1.5"/>
  <text x="134" y="43" text-anchor="middle" fill="var(--svg-text)" font-size="13" font-weight="700">NostrClient</text>
  <line x1="134" y1="58" x2="134" y2="322" stroke="var(--svg-border)" stroke-width="1.5" stroke-dasharray="5 5"/>

  <rect x="370" y="18" width="180" height="40" rx="10" fill="var(--svg-card)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="460" y="43" text-anchor="middle" fill="var(--svg-text)" font-size="13" font-weight="700">Signer (Local / NIP-07 / 46)</text>
  <line x1="460" y1="58" x2="460" y2="322" stroke="var(--svg-border)" stroke-width="1.5" stroke-dasharray="5 5"/>

  <rect x="696" y="18" width="180" height="40" rx="10" fill="var(--svg-card)" stroke="var(--svg-warn)" stroke-width="1.5"/>
  <text x="786" y="43" text-anchor="middle" fill="var(--svg-text)" font-size="13" font-weight="700">NIP-42 Relay</text>
  <line x1="786" y1="58" x2="786" y2="322" stroke="var(--svg-border)" stroke-width="1.5" stroke-dasharray="5 5"/>

  <!-- Step 1: Challenge -->
  <line x1="786" y1="88" x2="138" y2="88" stroke="var(--svg-warn)" stroke-width="1.75" marker-end="url(#seq-warn)"/>
  <text x="460" y="80" text-anchor="middle" fill="var(--svg-warn)" font-size="11.5" font-family="var(--font-mono)">1. ["AUTH", "challenge-string"]  (+ OK false "auth-required:" on unauth write)</text>

  <!-- Step 2: Emit & Build kind 22242 -->
  <line x1="134" y1="132" x2="456" y2="132" stroke="var(--svg-accent)" stroke-width="1.75" marker-end="url(#seq-right)"/>
  <text x="295" y="123" text-anchor="middle" fill="var(--svg-text)" font-size="11.5" font-family="var(--font-mono)">2. client.authenticate(url, challenge)</text>

  <line x1="460" y1="172" x2="138" y2="172" stroke="var(--svg-accent)" stroke-width="1.75" marker-end="url(#seq-right)"/>
  <text x="297" y="163" text-anchor="middle" fill="var(--svg-muted)" font-size="10" font-family="var(--font-mono)">3. kind 22242 [["relay", url], ["challenge", ch]]</text>

  <!-- Step 4: Send AUTH -->
  <line x1="134" y1="214" x2="782" y2="214" stroke="var(--svg-accent)" stroke-width="1.75" marker-end="url(#seq-right)"/>
  <text x="460" y="205" text-anchor="middle" fill="var(--svg-text)" font-size="11.5" font-family="var(--font-mono)">4. ["AUTH", signedKind22242Event]</text>

  <!-- Step 5: Relay validates -->
  <line x1="786" y1="254" x2="138" y2="254" stroke="var(--svg-ok)" stroke-width="1.75" marker-end="url(#seq-ok)"/>
  <text x="460" y="245" text-anchor="middle" fill="var(--svg-ok)" font-size="11.5" font-family="var(--font-mono)">5. ["OK", authEventId, true, ""]  (relay binds session to pubkey)</text>

  <!-- Step 6: Retry EVENT/REQ -->
  <line x1="134" y1="296" x2="782" y2="296" stroke="var(--svg-ok)" stroke-width="1.75" marker-end="url(#seq-ok)"/>
  <text x="460" y="287" text-anchor="middle" fill="var(--svg-text)" font-size="11.5" font-family="var(--font-mono)">6. Retry ["EVENT", note] / ["REQ", ...] -&gt; accepted (including NIP-70 ["-"] events)</text>
</svg>`,
  },
  {
    id: "diagram-nip46-47",
    badge: "Sequence Diagram",
    title: "NIP-46 Remote Signer (Bunker) & NIP-47 Wallet Connect (NWC) Sessions",
    caption:
      "Both protocols tunnel encrypted JSON-RPC over standard Nostr relays using NIP-44 v2, keeping signing keys and wallet custody isolated from the client app. Both run universally in browsers, Node 22+, and Bun.",
    svg: `<svg viewBox="0 0 920 390" width="920" height="390" role="img" aria-labelledby="nip4647-title nip4647-desc" class="guide-svg">
  <title id="nip4647-title">NIP-46 Bunker and NIP-47 Wallet Connect Session Flows</title>
  <desc id="nip4647-desc">Two side-by-side panels comparing NIP-46 remote signing over kind 24133 with NIP-47 wallet connect over kinds 13194, 23194, 23195, and 23196/23197.</desc>
  <defs>
    <marker id="p-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-accent)"/>
    </marker>
    <marker id="p-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-ok)"/>
    </marker>
  </defs>

  <!-- Left Panel: NIP-46 -->
  <rect x="16" y="16" width="436" height="358" rx="14" fill="var(--svg-card-alt)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="34" y="42" fill="var(--svg-accent)" font-size="11.5" font-weight="700" letter-spacing="0.06em">NIP-46 REMOTE SIGNING (SNSTR/NIP46 + NIP46SIGNER)</text>

  <rect x="34" y="58" width="116" height="34" rx="8" fill="var(--svg-card)" stroke="var(--svg-accent)" stroke-width="1.2"/>
  <text x="92" y="79" text-anchor="middle" fill="var(--svg-text)" font-size="11" font-weight="700">RemoteClient</text>
  <line x1="92" y1="92" x2="92" y2="354" stroke="var(--svg-border)" stroke-dasharray="4 4"/>

  <rect x="176" y="58" width="116" height="34" rx="8" fill="var(--svg-card)" stroke="var(--svg-border)" stroke-width="1.2"/>
  <text x="234" y="79" text-anchor="middle" fill="var(--svg-text)" font-size="11" font-weight="700">Nostr Relay</text>
  <line x1="234" y1="92" x2="234" y2="354" stroke="var(--svg-border)" stroke-dasharray="4 4"/>

  <rect x="318" y="58" width="116" height="34" rx="8" fill="var(--svg-card)" stroke="var(--svg-ok)" stroke-width="1.2"/>
  <text x="376" y="79" text-anchor="middle" fill="var(--svg-text)" font-size="11" font-weight="700">Bunker (Keys)</text>
  <line x1="376" y1="92" x2="376" y2="354" stroke="var(--svg-border)" stroke-dasharray="4 4"/>

  <line x1="92" y1="128" x2="372" y2="128" stroke="var(--svg-accent)" stroke-width="1.5" marker-end="url(#p-accent)"/>
  <text x="234" y="120" text-anchor="middle" fill="var(--svg-text)" font-size="10.5" font-family="var(--font-mono)">1. kind 24133: connect(bunker:// URI)</text>

  <line x1="376" y1="168" x2="96" y2="168" stroke="var(--svg-ok)" stroke-width="1.5" marker-end="url(#p-ok)"/>
  <text x="234" y="160" text-anchor="middle" fill="var(--svg-ok)" font-size="10.5" font-family="var(--font-mono)">2. result: "ack" (or secret)</text>

  <line x1="92" y1="212" x2="372" y2="212" stroke="var(--svg-accent)" stroke-width="1.5" marker-end="url(#p-accent)"/>
  <text x="234" y="204" text-anchor="middle" fill="var(--svg-text)" font-size="10.5" font-family="var(--font-mono)">3. get_public_key() -&gt; userPubkey</text>

  <line x1="92" y1="258" x2="372" y2="258" stroke="var(--svg-accent)" stroke-width="1.5" marker-end="url(#p-accent)"/>
  <text x="234" y="250" text-anchor="middle" fill="var(--svg-text)" font-size="10.5" font-family="var(--font-mono)">4. sign_event(unsigned) / nip44_encrypt</text>

  <line x1="376" y1="298" x2="96" y2="298" stroke="var(--svg-ok)" stroke-width="1.5" marker-end="url(#p-ok)"/>
  <text x="234" y="290" text-anchor="middle" fill="var(--svg-ok)" font-size="10.5" font-family="var(--font-mono)">5. signed NostrEvent (user key stays in Bunker)</text>

  <rect x="34" y="318" width="400" height="38" rx="8" fill="var(--svg-card)" stroke="var(--svg-border)"/>
  <text x="234" y="341" text-anchor="middle" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">Wrap with new Nip46Signer(client) -&gt; createClient({ signer })</text>

  <!-- Right Panel: NIP-47 -->
  <rect x="468" y="16" width="436" height="358" rx="14" fill="var(--svg-card-alt)" stroke="var(--svg-border)" stroke-width="1.5"/>
  <text x="486" y="42" fill="var(--svg-warn)" font-size="11.5" font-weight="700" letter-spacing="0.06em">NIP-47 WALLET CONNECT (SNSTR/NIP47)</text>

  <rect x="486" y="58" width="116" height="34" rx="8" fill="var(--svg-card)" stroke="var(--svg-accent)" stroke-width="1.2"/>
  <text x="544" y="79" text-anchor="middle" fill="var(--svg-text)" font-size="11" font-weight="700">NWCClient</text>
  <line x1="544" y1="92" x2="544" y2="354" stroke="var(--svg-border)" stroke-dasharray="4 4"/>

  <rect x="628" y="58" width="116" height="34" rx="8" fill="var(--svg-card)" stroke="var(--svg-border)" stroke-width="1.2"/>
  <text x="686" y="79" text-anchor="middle" fill="var(--svg-text)" font-size="11" font-weight="700">Nostr Relay</text>
  <line x1="686" y1="92" x2="686" y2="354" stroke="var(--svg-border)" stroke-dasharray="4 4"/>

  <rect x="770" y="58" width="116" height="34" rx="8" fill="var(--svg-card)" stroke="var(--svg-warn)" stroke-width="1.2"/>
  <text x="828" y="79" text-anchor="middle" fill="var(--svg-text)" font-size="11" font-weight="700">WalletService</text>
  <line x1="828" y1="92" x2="828" y2="354" stroke="var(--svg-border)" stroke-dasharray="4 4"/>

  <line x1="828" y1="128" x2="548" y2="128" stroke="var(--svg-ok)" stroke-width="1.5" marker-end="url(#p-ok)"/>
  <text x="686" y="120" text-anchor="middle" fill="var(--svg-ok)" font-size="10.5" font-family="var(--font-mono)">1. kind 13194 info (methods + nip44_v2)</text>

  <line x1="544" y1="170" x2="824" y2="170" stroke="var(--svg-accent)" stroke-width="1.5" marker-end="url(#p-accent)"/>
  <text x="686" y="162" text-anchor="middle" fill="var(--svg-text)" font-size="10.5" font-family="var(--font-mono)">2. kind 23194: get_balance / make_invoice</text>

  <line x1="828" y1="212" x2="548" y2="212" stroke="var(--svg-ok)" stroke-width="1.5" marker-end="url(#p-ok)"/>
  <text x="686" y="204" text-anchor="middle" fill="var(--svg-ok)" font-size="10.5" font-family="var(--font-mono)">3. kind 23195: encrypted response</text>

  <line x1="544" y1="256" x2="824" y2="256" stroke="var(--svg-accent)" stroke-width="1.5" marker-end="url(#p-accent)"/>
  <text x="686" y="248" text-anchor="middle" fill="var(--svg-text)" font-size="10.5" font-family="var(--font-mono)">4. kind 23194: pay_invoice(bolt11)</text>

  <line x1="828" y1="298" x2="548" y2="298" stroke="var(--svg-ok)" stroke-width="1.5" marker-end="url(#p-ok)"/>
  <text x="686" y="290" text-anchor="middle" fill="var(--svg-ok)" font-size="10.5" font-family="var(--font-mono)">5. kind 23197/23196: payment_received</text>

  <rect x="486" y="318" width="400" height="38" rx="8" fill="var(--svg-card)" stroke="var(--svg-border)"/>
  <text x="686" y="341" text-anchor="middle" fill="var(--svg-muted)" font-size="10.5" font-family="var(--font-mono)">nostr+walletconnect:// URI + preferredEncryption: NIP44_V2</text>
</svg>`,
  },
];
