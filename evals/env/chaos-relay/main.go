package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/gorilla/websocket"
)

// NostrEvent represents a NIP-01 Nostr event.
type NostrEvent struct {
	ID        string     `json:"id"`
	PubKey    string     `json:"pubkey"`
	CreatedAt int64      `json:"created_at"`
	Kind      int        `json:"kind"`
	Tags      [][]string `json:"tags"`
	Content   string     `json:"content"`
	Sig       string     `json:"sig"`
}

// NostrFilter represents a NIP-01 subscription filter.
type NostrFilter struct {
	IDs     []string            `json:"ids,omitempty"`
	Authors []string            `json:"authors,omitempty"`
	Kinds   []int               `json:"kinds,omitempty"`
	Since   *int64              `json:"since,omitempty"`
	Until   *int64              `json:"until,omitempty"`
	Limit   *int                `json:"limit,omitempty"`
	Search  string              `json:"search,omitempty"`
	Tags    map[string][]string `json:"-"`
}

func (f *NostrFilter) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	f.Tags = make(map[string][]string)
	for k, v := range raw {
		switch k {
		case "ids":
			if err := json.Unmarshal(v, &f.IDs); err != nil {
				return err
			}
		case "authors":
			if err := json.Unmarshal(v, &f.Authors); err != nil {
				return err
			}
		case "kinds":
			if err := json.Unmarshal(v, &f.Kinds); err != nil {
				return err
			}
		case "since":
			var s int64
			if err := json.Unmarshal(v, &s); err != nil {
				return err
			}
			f.Since = &s
		case "until":
			var u int64
			if err := json.Unmarshal(v, &u); err != nil {
				return err
			}
			f.Until = &u
		case "limit":
			var l int
			if err := json.Unmarshal(v, &l); err != nil {
				return err
			}
			f.Limit = &l
		case "search":
			if err := json.Unmarshal(v, &f.Search); err != nil {
				return err
			}
		default:
			if strings.HasPrefix(k, "#") && len(k) > 1 {
				var vals []string
				if err := json.Unmarshal(v, &vals); err != nil {
					return err
				}
				f.Tags[k[1:]] = vals
			}
		}
	}
	return nil
}

// RelayConfig controls protocol and fault-injection behavior.
type RelayConfig struct {
	RequireAuth       bool     `json:"requireAuth"`
	EoseDelayMs       int      `json:"eoseDelayMs"`
	RejectEventPrefix string   `json:"rejectEventPrefix"`
	CloseSubPrefix    string   `json:"closeSubPrefix"`
	DropAfterEvents   int      `json:"dropAfterEvents"`
	MalformedFrame    string   `json:"malformedFrame"`
	Blackhole         bool     `json:"blackhole"`
	AdminPubkeys      []string `json:"adminPubkeys"`
}

// PubkeyEntry is used by NIP-86 management methods.
type PubkeyEntry struct {
	Pubkey string `json:"pubkey"`
	Reason string `json:"reason,omitempty"`
}

// EventEntry is used by NIP-86 management methods.
type EventEntry struct {
	ID     string `json:"id"`
	Reason string `json:"reason,omitempty"`
}

// BlockedIPEntry is used by NIP-86 management methods.
type BlockedIPEntry struct {
	IP     string `json:"ip"`
	Reason string `json:"reason,omitempty"`
}

type subState struct {
	filters   []NostrFilter
	gen       uint64
	eoseTimer *time.Timer
}

type clientSession struct {
	id            string
	conn          *websocket.Conn
	writeMu       sync.Mutex
	mu            sync.Mutex
	challenge     string
	challengeSent bool
	authedPubkeys map[string]bool
	subs          map[string]*subState
	subSeq        uint64
	eventsSeen    int
	closed        bool
}

func (c *clientSession) retireSubLocked(subID string) {
	if existing, ok := c.subs[subID]; ok {
		if existing.eoseTimer != nil {
			existing.eoseTimer.Stop()
			existing.eoseTimer = nil
		}
		delete(c.subs, subID)
	}
}

func (c *clientSession) cleanupSubs() {
	c.mu.Lock()
	for id, st := range c.subs {
		if st.eoseTimer != nil {
			st.eoseTimer.Stop()
			st.eoseTimer = nil
		}
		delete(c.subs, id)
	}
	c.mu.Unlock()
}

func (c *clientSession) sendJSON(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.sendRaw(b)
}

func (c *clientSession) sendRawLocked(data []byte) error {
	if c.closed {
		return errors.New("session closed")
	}
	_ = c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return c.conn.WriteMessage(websocket.TextMessage, data)
}

func (c *clientSession) sendRaw(data []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return c.sendRawLocked(data)
}

// sendSubJSON atomically verifies that subID is still active at generation gen
// and writes the frame while holding writeMu (strict lock order: writeMu -> mu).
// This prevents a retiring replacement REQ's CLOSED from overtaking a validated
// delayed EOSE or allowing a stale EOSE to be written after CLOSED.
func (c *clientSession) sendSubJSON(subID string, gen uint64, v any, clearTimer bool) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	c.mu.Lock()
	cur, ok := c.subs[subID]
	stillCurrent := ok && cur.gen == gen
	if stillCurrent && clearTimer {
		cur.eoseTimer = nil
	}
	c.mu.Unlock()

	if !stillCurrent {
		return nil
	}
	return c.sendRawLocked(b)
}

func (c *clientSession) closeNow() {
	c.writeMu.Lock()
	if !c.closed {
		c.closed = true
		_ = c.conn.Close()
	}
	c.writeMu.Unlock()
}

type ChaosRelay struct {
	mu               sync.RWMutex
	port             int
	events           []NostrEvent
	config           RelayConfig
	perSessionConfig map[string]*RelayConfig
	sessions         map[string]*clientSession

	// NIP-11 / NIP-86 mutable metadata & moderation state
	relayName        string
	relayDescription string
	relayIcon        string
	bannedPubkeys    map[string]string
	allowedPubkeys   map[string]string
	bannedEvents     map[string]string
	allowedEvents    map[string]string
	allowedKinds     map[int]bool
	blockedIPs       map[string]string
}

func newChaosRelay() *ChaosRelay {
	r := &ChaosRelay{
		perSessionConfig: make(map[string]*RelayConfig),
		sessions:         make(map[string]*clientSession),
	}
	r.resetLocked()
	return r
}

func (r *ChaosRelay) resetLocked() {
	r.events = nil
	r.config = RelayConfig{}
	r.perSessionConfig = make(map[string]*RelayConfig)
	r.relayName = "SNSTR Chaos Relay (Go)"
	r.relayDescription = "Hermetic Go Nostr relay with NIP-01/09/11/20/42/70/86 and deterministic fault injection"
	r.relayIcon = ""
	r.bannedPubkeys = make(map[string]string)
	r.allowedPubkeys = make(map[string]string)
	r.bannedEvents = make(map[string]string)
	r.allowedEvents = make(map[string]string)
	r.allowedKinds = make(map[int]bool)
	r.blockedIPs = make(map[string]string)
}

func (r *ChaosRelay) effectiveConfig(sessionID string) RelayConfig {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if sc, ok := r.perSessionConfig[sessionID]; ok && sc != nil {
		return *sc
	}
	return r.config
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func serializeEventForHash(ev *NostrEvent) ([]byte, error) {
	tags := ev.Tags
	if tags == nil {
		tags = [][]string{}
	}
	arr := []any{0, ev.PubKey, ev.CreatedAt, ev.Kind, tags, ev.Content}
	var buf strings.Builder
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(arr); err != nil {
		return nil, err
	}
	return []byte(strings.TrimSuffix(buf.String(), "\n")), nil
}

func verifyEvent(ev *NostrEvent) error {
	if len(ev.ID) != 64 || len(ev.PubKey) != 64 || len(ev.Sig) != 128 {
		return errors.New("invalid hex field length")
	}
	if ev.ID != strings.ToLower(ev.ID) || ev.PubKey != strings.ToLower(ev.PubKey) || ev.Sig != strings.ToLower(ev.Sig) {
		return errors.New("hex fields must be lowercase")
	}
	serialized, err := serializeEventForHash(ev)
	if err != nil {
		return fmt.Errorf("serialize failed: %w", err)
	}
	hash := sha256.Sum256(serialized)
	expectedID := hex.EncodeToString(hash[:])
	if ev.ID != expectedID {
		return errors.New("event id does not match sha256 hash")
	}
	pubBytes, err := hex.DecodeString(ev.PubKey)
	if err != nil {
		return errors.New("invalid pubkey hex")
	}
	pubKey, err := schnorr.ParsePubKey(pubBytes)
	if err != nil {
		return errors.New("invalid schnorr pubkey")
	}
	sigBytes, err := hex.DecodeString(ev.Sig)
	if err != nil {
		return errors.New("invalid sig hex")
	}
	sig, err := schnorr.ParseSignature(sigBytes)
	if err != nil {
		return errors.New("invalid schnorr signature")
	}
	if !sig.Verify(hash[:], pubKey) {
		return errors.New("schnorr signature verification failed")
	}
	return nil
}

func getTagValue(tags [][]string, key string) (string, bool) {
	for _, t := range tags {
		if len(t) >= 2 && t[0] == key {
			return t[1], true
		}
	}
	return "", false
}

func hasProtectedTag(ev *NostrEvent) bool {
	for _, t := range ev.Tags {
		if len(t) == 1 && t[0] == "-" {
			return true
		}
	}
	return false
}

func isReplaceableKind(kind int) bool {
	return kind == 0 || kind == 3 || (kind >= 10000 && kind < 20000)
}

func isEphemeralKind(kind int) bool {
	return kind >= 20000 && kind < 30000
}

func isAddressableKind(kind int) bool {
	return kind >= 30000 && kind < 40000
}

func getDTag(ev *NostrEvent) string {
	v, _ := getTagValue(ev.Tags, "d")
	return v
}

func matchesFilter(ev *NostrEvent, f *NostrFilter) bool {
	if len(f.IDs) > 0 {
		matched := false
		for _, id := range f.IDs {
			if ev.ID == id {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if len(f.Authors) > 0 {
		matched := false
		for _, a := range f.Authors {
			if ev.PubKey == a {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if len(f.Kinds) > 0 {
		matched := false
		for _, k := range f.Kinds {
			if ev.Kind == k {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if f.Since != nil && ev.CreatedAt < *f.Since {
		return false
	}
	if f.Until != nil && ev.CreatedAt > *f.Until {
		return false
	}
	if f.Search != "" {
		q := strings.ToLower(f.Search)
		found := strings.Contains(strings.ToLower(ev.Content), q)
		if !found {
			for _, t := range ev.Tags {
				for _, elem := range t {
					if strings.Contains(strings.ToLower(elem), q) {
						found = true
						break
					}
				}
				if found {
					break
				}
			}
		}
		if !found {
			return false
		}
	}
	for tagKey, wantVals := range f.Tags {
		if len(wantVals) == 0 {
			continue
		}
		matched := false
		for _, t := range ev.Tags {
			if len(t) >= 2 && t[0] == tagKey {
				for _, w := range wantVals {
					if t[1] == w {
						matched = true
						break
					}
				}
			}
			if matched {
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func (r *ChaosRelay) sortEventsLocked() {
	sort.Slice(r.events, func(i, j int) bool {
		if r.events[i].CreatedAt != r.events[j].CreatedAt {
			return r.events[i].CreatedAt > r.events[j].CreatedAt
		}
		// Exact NIP-01 tie-breaker: lexicographically smaller ID first
		return r.events[i].ID < r.events[j].ID
	})
}

func (r *ChaosRelay) storeEvent(ev NostrEvent) (stored bool, rejectReason string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if reason, banned := r.bannedPubkeys[ev.PubKey]; banned {
		if reason == "" {
			reason = "pubkey is banned"
		}
		return false, "blocked: " + reason
	}
	if reason, banned := r.bannedEvents[ev.ID]; banned {
		if reason == "" {
			reason = "event is banned"
		}
		return false, "blocked: " + reason
	}
	if len(r.allowedKinds) > 0 && !r.allowedKinds[ev.Kind] {
		return false, fmt.Sprintf("blocked: kind %d not allowed", ev.Kind)
	}

	if isEphemeralKind(ev.Kind) {
		return true, ""
	}

	// NIP-09 deletion handling (kind 5)
	if ev.Kind == 5 {
		targetIDs := make(map[string]bool)
		targetAddrs := make(map[string]bool)
		for _, t := range ev.Tags {
			if len(t) >= 2 {
				if t[0] == "e" {
					targetIDs[t[1]] = true
				} else if t[0] == "a" {
					targetAddrs[t[1]] = true
				}
			}
		}
		kept := r.events[:0]
		for _, existing := range r.events {
			if existing.PubKey == ev.PubKey && existing.Kind != 5 {
				if targetIDs[existing.ID] {
					continue
				}
				if isAddressableKind(existing.Kind) {
					addr := fmt.Sprintf("%d:%s:%s", existing.Kind, existing.PubKey, getDTag(&existing))
					if targetAddrs[addr] && existing.CreatedAt <= ev.CreatedAt {
						continue
					}
				}
			}
			kept = append(kept, existing)
		}
		r.events = kept
	}

	// Deduplicate by ID
	for _, existing := range r.events {
		if existing.ID == ev.ID {
			return false, ""
		}
	}

	if isReplaceableKind(ev.Kind) {
		kept := make([]NostrEvent, 0, len(r.events)+1)
		for _, existing := range r.events {
			if existing.PubKey == ev.PubKey && existing.Kind == ev.Kind {
				if existing.CreatedAt > ev.CreatedAt {
					return false, ""
				}
				if existing.CreatedAt == ev.CreatedAt && existing.ID <= ev.ID {
					// NIP-01: keep lexicographically smaller ID
					return false, ""
				}
				continue
			}
			kept = append(kept, existing)
		}
		r.events = append(kept, ev)
		r.sortEventsLocked()
		return true, ""
	}

	if isAddressableKind(ev.Kind) {
		dTag := getDTag(&ev)
		kept := make([]NostrEvent, 0, len(r.events)+1)
		for _, existing := range r.events {
			if existing.PubKey == ev.PubKey && existing.Kind == ev.Kind && getDTag(&existing) == dTag {
				if existing.CreatedAt > ev.CreatedAt {
					return false, ""
				}
				if existing.CreatedAt == ev.CreatedAt && existing.ID <= ev.ID {
					// NIP-01: keep lexicographically smaller ID
					return false, ""
				}
				continue
			}
			kept = append(kept, existing)
		}
		r.events = append(kept, ev)
		r.sortEventsLocked()
		return true, ""
	}

	r.events = append(r.events, ev)
	r.sortEventsLocked()
	return true, ""
}

func (r *ChaosRelay) queryEvents(filters []NostrFilter) []NostrEvent {
	r.mu.RLock()
	defer r.mu.RUnlock()

	seen := make(map[string]bool)
	var out []NostrEvent
	for i := range filters {
		f := &filters[i]
		count := 0
		for _, ev := range r.events {
			if f.Limit != nil && count >= *f.Limit {
				break
			}
			if matchesFilter(&ev, f) {
				if !seen[ev.ID] {
					seen[ev.ID] = true
					out = append(out, ev)
				}
				count++
			}
		}
	}
	return out
}

func (r *ChaosRelay) broadcastEvent(ev NostrEvent) {
	r.mu.RLock()
	sessions := make([]*clientSession, 0, len(r.sessions))
	for _, s := range r.sessions {
		sessions = append(sessions, s)
	}
	r.mu.RUnlock()

	for _, s := range sessions {
		s.mu.Lock()
		var matchedSubs []string
		for subID, st := range s.subs {
			for i := range st.filters {
				if matchesFilter(&ev, &st.filters[i]) {
					matchedSubs = append(matchedSubs, subID)
					break
				}
			}
		}
		s.mu.Unlock()
		for _, subID := range matchedSubs {
			_ = s.sendJSON([]any{"EVENT", subID, ev})
		}
	}
}

func (r *ChaosRelay) matchesRelayURL(rawURL string) bool {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return false
	}
	if parsed.Scheme != "ws" && parsed.Scheme != "wss" {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return false
	}
	portStr := parsed.Port()
	return portStr == strconv.Itoa(r.port)
}

func (r *ChaosRelay) validateNip42Auth(session *clientSession, ev *NostrEvent) error {
	if ev.Kind != 22242 {
		return errors.New("auth event kind must be 22242")
	}
	if err := verifyEvent(ev); err != nil {
		return err
	}
	now := time.Now().Unix()
	if ev.CreatedAt < now-600 || ev.CreatedAt > now+600 {
		return errors.New("auth event timestamp drift too large")
	}
	challenge, ok := getTagValue(ev.Tags, "challenge")
	if !ok || challenge != session.challenge {
		return errors.New("auth challenge mismatch")
	}
	relayTag, ok := getTagValue(ev.Tags, "relay")
	if !ok || !r.matchesRelayURL(relayTag) {
		return fmt.Errorf("auth relay tag mismatch: %q", relayTag)
	}
	return nil
}

func (r *ChaosRelay) validateNip98Auth(req *http.Request, body []byte) (string, error) {
	authHeader := strings.TrimSpace(req.Header.Get("Authorization"))
	if !strings.HasPrefix(authHeader, "Nostr ") {
		return "", errors.New("missing Nostr Authorization header")
	}
	encoded := strings.TrimSpace(strings.TrimPrefix(authHeader, "Nostr "))
	decoded, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(encoded)
		if err != nil {
			return "", errors.New("invalid base64 in Authorization header")
		}
	}
	var ev NostrEvent
	if err := json.Unmarshal(decoded, &ev); err != nil {
		return "", errors.New("invalid JSON in NIP-98 event")
	}
	if ev.Kind != 27235 {
		return "", errors.New("NIP-98 event kind must be 27235")
	}
	if err := verifyEvent(&ev); err != nil {
		return "", err
	}
	now := time.Now().Unix()
	if ev.CreatedAt < now-60 || ev.CreatedAt > now+60 {
		return "", errors.New("NIP-98 event timestamp outside 60s window")
	}
	methodTag, ok := getTagValue(ev.Tags, "method")
	if !ok || !strings.EqualFold(methodTag, req.Method) {
		return "", errors.New("NIP-98 method tag mismatch")
	}
	uTag, ok := getTagValue(ev.Tags, "u")
	if !ok {
		return "", errors.New("NIP-98 missing u tag")
	}
	parsedU, err := url.Parse(uTag)
	if err != nil || parsedU.Port() != strconv.Itoa(r.port) {
		return "", fmt.Errorf("NIP-98 u tag mismatch: %q", uTag)
	}
	if len(body) > 0 {
		payloadTag, ok := getTagValue(ev.Tags, "payload")
		if !ok {
			return "", errors.New("NIP-98 missing payload hash tag")
		}
		sum := sha256.Sum256(body)
		if !strings.EqualFold(payloadTag, hex.EncodeToString(sum[:])) {
			return "", errors.New("NIP-98 payload hash mismatch")
		}
	}

	r.mu.RLock()
	admins := r.config.AdminPubkeys
	r.mu.RUnlock()
	if len(admins) > 0 {
		allowed := false
		for _, a := range admins {
			if a == ev.PubKey {
				allowed = true
				break
			}
		}
		if !allowed {
			return "", errors.New("pubkey not authorized as relay admin")
		}
	}
	return ev.PubKey, nil
}

func (r *ChaosRelay) handleNIP11(w http.ResponseWriter, req *http.Request) {
	r.mu.RLock()
	doc := map[string]any{
		"name":           r.relayName,
		"description":    r.relayDescription,
		"software":       "https://github.com/AustinKelsay/snstr/tree/main/evals/env/chaos-relay",
		"version":        "1.0.0",
		"supported_nips": []int{1, 9, 11, 20, 42, 70, 86},
		"limitation": map[string]any{
			"auth_required":      r.config.RequireAuth,
			"max_message_length": 1048576,
			"max_subscriptions":  100,
			"max_event_tags":     2000,
		},
	}
	if r.relayIcon != "" {
		doc["icon"] = r.relayIcon
	}
	r.mu.RUnlock()

	w.Header().Set("Content-Type", "application/nostr+json")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.WriteHeader(http.StatusOK)
	if req.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(doc)
	}
}

func (r *ChaosRelay) handleNIP86(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "application/nostr+json+rpc")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

	body, err := io.ReadAll(io.LimitReader(req.Body, 1<<20))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "failed to read body"})
		return
	}

	if _, err := r.validateNip98Auth(req, body); err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "unauthorized: " + err.Error()})
		return
	}

	var rpc struct {
		Method string            `json:"method"`
		Params []json.RawMessage `json:"params"`
	}
	if err := json.Unmarshal(body, &rpc); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "invalid JSON-RPC body"})
		return
	}

	paramStr := func(idx int) string {
		if idx >= len(rpc.Params) {
			return ""
		}
		var s string
		_ = json.Unmarshal(rpc.Params[idx], &s)
		return s
	}
	paramInt := func(idx int) (int, bool) {
		if idx >= len(rpc.Params) {
			return 0, false
		}
		var n int
		if err := json.Unmarshal(rpc.Params[idx], &n); err != nil {
			return 0, false
		}
		return n, true
	}

	r.mu.Lock()
	var result any
	var rpcErr string

	switch rpc.Method {
	case "supportedmethods":
		result = []string{
			"supportedmethods",
			"banpubkey",
			"unbanpubkey",
			"listbannedpubkeys",
			"allowpubkey",
			"unallowpubkey",
			"listallowedpubkeys",
			"listeventsneedingmoderation",
			"allowevent",
			"banevent",
			"listbannedevents",
			"changerelayname",
			"changerelaydescription",
			"changerelayicon",
			"allowkind",
			"disallowkind",
			"listallowedkinds",
			"blockip",
			"unblockip",
			"listblockedips",
		}
	case "banpubkey":
		pk := paramStr(0)
		if pk == "" {
			rpcErr = "pubkey required"
		} else {
			r.bannedPubkeys[pk] = paramStr(1)
			result = true
		}
	case "unbanpubkey":
		delete(r.bannedPubkeys, paramStr(0))
		result = true
	case "listbannedpubkeys":
		list := make([]PubkeyEntry, 0, len(r.bannedPubkeys))
		for pk, reason := range r.bannedPubkeys {
			list = append(list, PubkeyEntry{Pubkey: pk, Reason: reason})
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Pubkey < list[j].Pubkey })
		result = list
	case "allowpubkey":
		pk := paramStr(0)
		if pk == "" {
			rpcErr = "pubkey required"
		} else {
			r.allowedPubkeys[pk] = paramStr(1)
			result = true
		}
	case "unallowpubkey":
		delete(r.allowedPubkeys, paramStr(0))
		result = true
	case "listallowedpubkeys":
		list := make([]PubkeyEntry, 0, len(r.allowedPubkeys))
		for pk, reason := range r.allowedPubkeys {
			list = append(list, PubkeyEntry{Pubkey: pk, Reason: reason})
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Pubkey < list[j].Pubkey })
		result = list
	case "listeventsneedingmoderation":
		result = []EventEntry{}
	case "allowevent":
		id := paramStr(0)
		delete(r.bannedEvents, id)
		r.allowedEvents[id] = paramStr(1)
		result = true
	case "banevent":
		id := paramStr(0)
		r.bannedEvents[id] = paramStr(1)
		result = true
	case "listbannedevents":
		list := make([]EventEntry, 0, len(r.bannedEvents))
		for id, reason := range r.bannedEvents {
			list = append(list, EventEntry{ID: id, Reason: reason})
		}
		sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
		result = list
	case "changerelayname":
		r.relayName = paramStr(0)
		result = true
	case "changerelaydescription":
		r.relayDescription = paramStr(0)
		result = true
	case "changerelayicon":
		r.relayIcon = paramStr(0)
		result = true
	case "allowkind":
		if k, ok := paramInt(0); ok {
			r.allowedKinds[k] = true
			result = true
		} else {
			rpcErr = "invalid kind"
		}
	case "disallowkind":
		if k, ok := paramInt(0); ok {
			delete(r.allowedKinds, k)
			result = true
		} else {
			rpcErr = "invalid kind"
		}
	case "listallowedkinds":
		kinds := make([]int, 0, len(r.allowedKinds))
		for k := range r.allowedKinds {
			kinds = append(kinds, k)
		}
		sort.Ints(kinds)
		result = kinds
	case "blockip":
		ip := paramStr(0)
		r.blockedIPs[ip] = paramStr(1)
		result = true
	case "unblockip":
		delete(r.blockedIPs, paramStr(0))
		result = true
	case "listblockedips":
		list := make([]BlockedIPEntry, 0, len(r.blockedIPs))
		for ip, reason := range r.blockedIPs {
			list = append(list, BlockedIPEntry{IP: ip, Reason: reason})
		}
		sort.Slice(list, func(i, j int) bool { return list[i].IP < list[j].IP })
		result = list
	default:
		rpcErr = fmt.Sprintf("unsupported method: %s", rpc.Method)
	}
	r.mu.Unlock()

	if rpcErr != "" {
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": rpcErr})
		return
	}
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{"result": result})
}

func (r *ChaosRelay) handleControl(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if req.Method == http.MethodGet {
		r.mu.RLock()
		sessionIDs := make([]string, 0, len(r.sessions))
		for id := range r.sessions {
			sessionIDs = append(sessionIDs, id)
		}
		sort.Strings(sessionIDs)
		resp := map[string]any{
			"ok":       true,
			"port":     r.port,
			"events":   len(r.events),
			"sessions": sessionIDs,
			"config":   r.config,
		}
		r.mu.RUnlock()
		_ = json.NewEncoder(w).Encode(resp)
		return
	}

	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "POST or GET required"})
		return
	}

	body, err := io.ReadAll(io.LimitReader(req.Body, 1<<20))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "failed to read body"})
		return
	}

	var payload struct {
		Action    string       `json:"action"`
		SessionID string       `json:"sessionId"`
		Config    *RelayConfig `json:"config"`
		Frame     string       `json:"frame"`
	}
	if len(body) > 0 {
		if err := json.Unmarshal(body, &payload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "invalid JSON"})
			return
		}
	}

	path := req.URL.Path
	action := payload.Action
	if action == "" {
		switch path {
		case "/control/reset":
			action = "reset"
		case "/control/config":
			action = "setConfig"
		case "/control/malformed":
			action = "sendMalformed"
		case "/control/drop":
			action = "dropAll"
		default:
			action = "setConfig"
		}
	}

	switch action {
	case "reset":
		r.mu.Lock()
		r.resetLocked()
		r.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "action": "reset"})
		return

	case "setConfig":
		var cfg RelayConfig
		if payload.Config != nil {
			cfg = *payload.Config
		} else if len(body) > 0 {
			_ = json.Unmarshal(body, &cfg)
		}
		r.mu.Lock()
		if payload.SessionID != "" {
			copyCfg := cfg
			r.perSessionConfig[payload.SessionID] = &copyCfg
		} else {
			r.config = cfg
		}
		r.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "action": "setConfig", "config": cfg})
		return

	case "sendMalformed":
		frame := payload.Frame
		if frame == "" {
			frame = "{malformed-chaos-frame"
		}
		r.mu.RLock()
		targets := make([]*clientSession, 0, len(r.sessions))
		for id, s := range r.sessions {
			if payload.SessionID == "" || payload.SessionID == id {
				targets = append(targets, s)
			}
		}
		r.mu.RUnlock()
		for _, s := range targets {
			_ = s.sendRaw([]byte(frame))
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "sentTo": len(targets)})
		return

	case "dropAll":
		r.mu.RLock()
		targets := make([]*clientSession, 0, len(r.sessions))
		for id, s := range r.sessions {
			if payload.SessionID == "" || payload.SessionID == id {
				targets = append(targets, s)
			}
		}
		r.mu.RUnlock()
		for _, s := range targets {
			s.closeNow()
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "dropped": len(targets)})
		return

	default:
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "unknown control action: " + action})
	}
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

func (r *ChaosRelay) handleWebSocket(w http.ResponseWriter, req *http.Request) {
	r.mu.RLock()
	blackhole := r.config.Blackhole
	r.mu.RUnlock()
	if blackhole {
		// Hold the connection silently until the client times out or disconnects.
		<-req.Context().Done()
		return
	}

	conn, err := upgrader.Upgrade(w, req, nil)
	if err != nil {
		return
	}

	session := &clientSession{
		id:            randomHex(6),
		conn:          conn,
		challenge:     randomHex(16),
		authedPubkeys: make(map[string]bool),
		subs:          make(map[string]*subState),
	}

	r.mu.Lock()
	r.sessions[session.id] = session
	requireAuth := r.config.RequireAuth
	r.mu.Unlock()

	defer func() {
		session.cleanupSubs()
		session.closeNow()
		r.mu.Lock()
		delete(r.sessions, session.id)
		delete(r.perSessionConfig, session.id)
		r.mu.Unlock()
	}()

	if requireAuth {
		session.mu.Lock()
		session.challengeSent = true
		session.mu.Unlock()
		_ = session.sendJSON([]any{"AUTH", session.challenge})
	}

	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}

		cfg := r.effectiveConfig(session.id)
		if cfg.Blackhole {
			continue
		}

		if cfg.MalformedFrame != "" {
			_ = session.sendRaw([]byte(cfg.MalformedFrame))
		}

		var raw []json.RawMessage
		if err := json.Unmarshal(data, &raw); err != nil || len(raw) == 0 {
			_ = session.sendJSON([]any{"NOTICE", "invalid: unable to parse JSON message"})
			continue
		}

		var verb string
		if err := json.Unmarshal(raw[0], &verb); err != nil {
			_ = session.sendJSON([]any{"NOTICE", "invalid: message verb must be a string"})
			continue
		}

		switch verb {
		case "AUTH":
			if len(raw) != 2 {
				_ = session.sendJSON([]any{"NOTICE", "invalid: AUTH requires an event"})
				continue
			}
			var authEv NostrEvent
			if err := json.Unmarshal(raw[1], &authEv); err != nil {
				_ = session.sendJSON([]any{"OK", "", false, "invalid: malformed AUTH event"})
				continue
			}
			if err := r.validateNip42Auth(session, &authEv); err != nil {
				_ = session.sendJSON([]any{"OK", authEv.ID, false, "invalid: " + err.Error()})
				continue
			}
			session.mu.Lock()
			session.authedPubkeys[authEv.PubKey] = true
			session.mu.Unlock()
			_ = session.sendJSON([]any{"OK", authEv.ID, true, ""})

		case "EVENT":
			if len(raw) != 2 {
				_ = session.sendJSON([]any{"NOTICE", "invalid: EVENT requires an event"})
				continue
			}
			var ev NostrEvent
			if err := json.Unmarshal(raw[1], &ev); err != nil {
				_ = session.sendJSON([]any{"OK", "", false, "invalid: malformed event JSON"})
				continue
			}

			session.mu.Lock()
			session.eventsSeen++
			eventsSeen := session.eventsSeen
			isAuthedAny := len(session.authedPubkeys) > 0
			isAuthedAuthor := session.authedPubkeys[ev.PubKey]
			challengeSent := session.challengeSent
			session.mu.Unlock()

			if cfg.DropAfterEvents > 0 && eventsSeen >= cfg.DropAfterEvents {
				session.closeNow()
				return
			}

			if cfg.RequireAuth && !isAuthedAny {
				if !challengeSent {
					session.mu.Lock()
					session.challengeSent = true
					session.mu.Unlock()
					_ = session.sendJSON([]any{"AUTH", session.challenge})
				}
				_ = session.sendJSON([]any{"OK", ev.ID, false, "auth-required: authentication required"})
				continue
			}

			if cfg.RejectEventPrefix != "" {
				_ = session.sendJSON([]any{"OK", ev.ID, false, cfg.RejectEventPrefix})
				continue
			}

			if err := verifyEvent(&ev); err != nil {
				_ = session.sendJSON([]any{"OK", ev.ID, false, "invalid: " + err.Error()})
				continue
			}

			// NIP-70 protected events: require authenticated author matching ev.PubKey
			if hasProtectedTag(&ev) && !isAuthedAuthor {
				if !challengeSent {
					session.mu.Lock()
					session.challengeSent = true
					session.mu.Unlock()
					_ = session.sendJSON([]any{"AUTH", session.challenge})
				}
				_ = session.sendJSON([]any{"OK", ev.ID, false, "auth-required: protected event requires NIP-42 authentication as author"})
				continue
			}

			stored, rejectReason := r.storeEvent(ev)
			if rejectReason != "" {
				_ = session.sendJSON([]any{"OK", ev.ID, false, rejectReason})
				continue
			}

			_ = session.sendJSON([]any{"OK", ev.ID, true, ""})
			if stored {
				r.broadcastEvent(ev)
			}

		case "REQ":
			if len(raw) < 3 {
				_ = session.sendJSON([]any{"NOTICE", "invalid: REQ requires subId and at least one filter"})
				continue
			}
			var subID string
			if err := json.Unmarshal(raw[1], &subID); err != nil || subID == "" {
				_ = session.sendJSON([]any{"NOTICE", "invalid: REQ subscription id must be non-empty string"})
				continue
			}

			// Immediately retire any prior subscription with the same subID and stop its
			// pending delayed-EOSE timer before evaluating auth/refusal rules.
			session.mu.Lock()
			session.retireSubLocked(subID)
			isAuthedAny := len(session.authedPubkeys) > 0
			challengeSent := session.challengeSent
			session.mu.Unlock()

			if cfg.RequireAuth && !isAuthedAny {
				if !challengeSent {
					session.mu.Lock()
					session.challengeSent = true
					session.mu.Unlock()
					_ = session.sendJSON([]any{"AUTH", session.challenge})
				}
				_ = session.sendJSON([]any{"CLOSED", subID, "auth-required: authentication required"})
				continue
			}

			if cfg.CloseSubPrefix != "" {
				_ = session.sendJSON([]any{"CLOSED", subID, cfg.CloseSubPrefix})
				continue
			}

			filters := make([]NostrFilter, 0, len(raw)-2)
			parseErr := false
			for _, fRaw := range raw[2:] {
				var f NostrFilter
				if err := json.Unmarshal(fRaw, &f); err != nil {
					parseErr = true
					break
				}
				filters = append(filters, f)
			}
			if parseErr {
				_ = session.sendJSON([]any{"CLOSED", subID, "invalid: malformed REQ filter"})
				continue
			}

			session.mu.Lock()
			session.subSeq++
			gen := session.subSeq
			session.subs[subID] = &subState{
				filters: filters,
				gen:     gen,
			}
			session.mu.Unlock()

			matches := r.queryEvents(filters)
			for _, ev := range matches {
				_ = session.sendJSON([]any{"EVENT", subID, ev})
			}

			if cfg.EoseDelayMs > 0 {
				delay := time.Duration(cfg.EoseDelayMs) * time.Millisecond
				session.mu.Lock()
				if cur, ok := session.subs[subID]; ok && cur.gen == gen {
					cur.eoseTimer = time.AfterFunc(delay, func() {
						_ = session.sendSubJSON(subID, gen, []any{"EOSE", subID}, true)
					})
				}
				session.mu.Unlock()
			} else {
				_ = session.sendSubJSON(subID, gen, []any{"EOSE", subID}, false)
			}

		case "CLOSE":
			if len(raw) != 2 {
				_ = session.sendJSON([]any{"NOTICE", "invalid: CLOSE requires subId"})
				continue
			}
			var subID string
			if err := json.Unmarshal(raw[1], &subID); err != nil {
				continue
			}
			session.mu.Lock()
			session.retireSubLocked(subID)
			session.mu.Unlock()

		default:
			_ = session.sendJSON([]any{"NOTICE", "invalid: unsupported message type"})
		}
	}
}

func (r *ChaosRelay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.URL.Path == "/health" {
		r.handleControl(w, req)
		return
	}
	if strings.HasPrefix(req.URL.Path, "/control") {
		r.handleControl(w, req)
		return
	}
	if req.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if websocket.IsWebSocketUpgrade(req) {
		r.handleWebSocket(w, req)
		return
	}

	accept := strings.ToLower(req.Header.Get("Accept"))
	contentType := strings.ToLower(req.Header.Get("Content-Type"))

	if req.Method == http.MethodPost &&
		(strings.Contains(contentType, "application/nostr+json+rpc") ||
			strings.Contains(accept, "application/nostr+json+rpc")) {
		r.handleNIP86(w, req)
		return
	}

	if (req.Method == http.MethodGet || req.Method == http.MethodHead) &&
		strings.Contains(accept, "application/nostr+json") {
		r.handleNIP11(w, req)
		return
	}

	w.WriteHeader(http.StatusUpgradeRequired)
	_, _ = w.Write([]byte("SNSTR Chaos Relay: connect via WebSocket, NIP-11, or NIP-86"))
}

func main() {
	portFlag := flag.Int("port", 0, "TCP port to listen on (0 for ephemeral)")
	hostFlag := flag.String("host", "127.0.0.1", "Host address to bind")
	flag.Parse()

	relay := newChaosRelay()
	ln, err := net.Listen("tcp", fmt.Sprintf("%s:%d", *hostFlag, *portFlag))
	if err != nil {
		log.Fatalf("listen failed: %v", err)
	}
	addr := ln.Addr().(*net.TCPAddr)
	relay.port = addr.Port

	srv := &http.Server{
		Handler:           relay,
		ReadHeaderTimeout: 10 * time.Second,
	}

	// Emit machine-readable startup banner on stdout for lab.mjs
	banner, _ := json.Marshal(map[string]any{
		"ready":   true,
		"port":    relay.port,
		"url":     fmt.Sprintf("ws://%s:%d", *hostFlag, relay.port),
		"httpUrl": fmt.Sprintf("http://%s:%d", *hostFlag, relay.port),
	})
	fmt.Println(string(banner))

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()

	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("serve failed: %v", err)
	}
}
