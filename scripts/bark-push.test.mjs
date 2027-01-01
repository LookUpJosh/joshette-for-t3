import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import express from "express";
import {
  ApnsJwtSigner,
  BARK_APNS_KEY_ID,
  BARK_APNS_PRIVATE_KEY,
  BARK_APNS_TEAM_ID,
  BARK_APNS_TOPIC,
  BARK_APNS_WATCH_TOPIC,
  buildBarkAddServerUrl,
  buildBarkApnsEnvelope,
  buildBarkPayload,
  createBarkApnsSender,
  decryptBarkPayload,
  encryptBarkPayload,
  generateBarkAesKey,
  generateBarkIv,
  generateBarkPairToken,
  isValidBarkDeviceToken,
  resolveBarkAlertKind,
} from "../server/src/duet/bark.ts";
import { BARK_ENDPOINT, SessionPush } from "../server/src/duet/push.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { AuthManager } from "../server/src/security.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { createGlobalJsonMiddleware } from "../server/src/index.ts";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SAMPLE_TOKEN = "a".repeat(64);
const SAMPLE_TOKEN_2 = "0123456789abcdef".repeat(4);

function makeTempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-bark-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  const store = new DuetStore(dir);
  return { dir, store };
}

function makeWebPushSub(suffix = "1") {
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/fake-endpoint-${suffix}`,
    keys: {
      p256dh: Buffer.alloc(65, 7).toString("base64url"),
      auth: Buffer.alloc(16, 9).toString("base64url"),
    },
  };
}

// ============================================================
// 1. AES-256-CBC Encryption & APNs Envelope Tests
// ============================================================

test("Bark AES-256-CBC key/IV generation, round-trip decryption, fresh IV per push, and outer envelope privacy", () => {
  const key = generateBarkAesKey();
  const iv1 = generateBarkIv();
  const iv2 = generateBarkIv();

  assert.equal(key.length, 32);
  assert.equal(Buffer.byteLength(key, "utf8"), 32);
  assert.match(key, /^[A-Za-z0-9]{32}$/);
  assert.equal(iv1.length, 16);
  assert.equal(Buffer.byteLength(iv1, "utf8"), 16);
  assert.match(iv1, /^[A-Za-z0-9]{16}$/);
  assert.notEqual(iv1, iv2);

  const payload = {
    title: "Zeus — Build finished",
    body: "Ready for review 🚀",
    level: "active",
    group: "zeus-session",
    url: "zeus://open?session=thr_123",
  };

  const enc1 = encryptBarkPayload(payload, key);
  const enc2 = encryptBarkPayload(payload, key);
  assert.notEqual(enc1.iv, enc2.iv, "each push must use a fresh random IV");
  assert.notEqual(enc1.ciphertext, enc2.ciphertext, "fresh IV must produce distinct ciphertext");

  assert.deepEqual(decryptBarkPayload(enc1.ciphertext, key, enc1.iv), payload);
  assert.deepEqual(decryptBarkPayload(enc2.ciphertext, key, enc2.iv), payload);

  // Invalid key / IV lengths must be rejected
  assert.throws(() => encryptBarkPayload(payload, "too-short"), /32 ASCII characters/);
  assert.throws(() => encryptBarkPayload(payload, key, "short-iv"), /16 ASCII characters/);
  assert.throws(() => decryptBarkPayload(enc1.ciphertext, "too-short", enc1.iv), /32 ASCII characters/);

  // Outer APNs envelope must not leak plaintext or set badge
  const envelope = buildBarkApnsEnvelope(payload, key);
  const wire = JSON.stringify(envelope);
  assert.ok(Buffer.byteLength(wire, "utf8") <= 4096);
  assert.equal(envelope.aps["mutable-content"], 1);
  assert.equal(envelope.aps.alert.title, "Zeus");
  assert.equal(envelope.aps.alert.body, "New alert");
  assert.equal("badge" in envelope.aps, false, "Bark APNs envelope must not set badge");
  assert.equal(wire.includes("Build finished"), false, "outer envelope must not leak title");
  assert.equal(wire.includes("Ready for review"), false, "outer envelope must not leak body");
  assert.equal(wire.includes("thr_123"), false, "outer envelope must not leak deep-link id");

  const recovered = decryptBarkPayload(envelope.ciphertext, key, envelope.iv);
  assert.deepEqual(recovered, payload);
  assert.equal("badge" in recovered, false, "inner payload must not set badge");

  // Oversized payload is truncated safely to stay within APNs 4096-byte limit
  const hugePayload = {
    title: "Zeus — Very Long Title",
    body: "x".repeat(6000),
    level: "active",
    group: "zeus-session",
    url: "zeus://open?session=thr_big",
  };
  const bounded = buildBarkApnsEnvelope(hugePayload, key);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded), "utf8") <= 4096);
  const recoveredHuge = decryptBarkPayload(bounded.ciphertext, key, bounded.iv);
  assert.equal(recoveredHuge.url, "zeus://open?session=thr_big");
  assert.ok(recoveredHuge.body.length < 6000);

  // Oversized icon with a 25-char body must terminate (no fixed-point loop) and stay <= 4096 bytes
  const hugeIconEnv = buildBarkApnsEnvelope(
    {
      title: "Zeus",
      body: "a".repeat(25),
      level: "active",
      group: "zeus-session",
      url: "zeus://open?session=thr_icon",
      icon: `https://zeus.example.test/${"i".repeat(4200)}.png`,
    },
    key,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(hugeIconEnv), "utf8") <= 4096);
  const recoveredIcon = decryptBarkPayload(hugeIconEnv.ciphertext, key, hugeIconEnv.iv);
  assert.equal(recoveredIcon.icon, undefined);
  assert.equal(recoveredIcon.url, "zeus://open?session=thr_icon");

  // Oversized url with a 25-char body must terminate and fall back url to zeus://open to fit <= 4096 bytes
  const hugeUrlEnv = buildBarkApnsEnvelope(
    {
      title: "Zeus",
      body: "b".repeat(25),
      level: "active",
      group: "zeus-session",
      url: `zeus://open?session=${"u".repeat(4200)}`,
    },
    key,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(hugeUrlEnv), "utf8") <= 4096);
  const recoveredUrl = decryptBarkPayload(hugeUrlEnv.ciphertext, key, hugeUrlEnv.iv);
  assert.equal(recoveredUrl.url, "zeus://open");

  // Oversized title with a 25-char body must terminate and stay <= 4096 bytes
  const hugeTitleEnv = buildBarkApnsEnvelope(
    {
      title: "T".repeat(4200),
      body: "c".repeat(25),
      level: "active",
      group: "zeus-session",
      url: "zeus://open?session=thr_title",
    },
    key,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(hugeTitleEnv), "utf8") <= 4096);
  const recoveredTitle = decryptBarkPayload(hugeTitleEnv.ciphertext, key, hugeTitleEnv.iv);
  assert.ok(recoveredTitle.title.length <= 60);
  assert.equal(recoveredTitle.url, "zeus://open?session=thr_title");

  // Add server URL builder
  const serverUrl = "https://zeus.example.test/api/bark/tok_abc123";
  assert.equal(
    buildBarkAddServerUrl(serverUrl),
    `bark://addServer?address=${encodeURIComponent(serverUrl)}`,
  );
  assert.equal(isValidBarkDeviceToken(SAMPLE_TOKEN), true);
  assert.equal(isValidBarkDeviceToken("not-hex"), false);
  assert.equal(isValidBarkDeviceToken("a".repeat(20)), false);
});

// ============================================================
// 2. ES256 JWT Signing & 50-Minute Caching
// ============================================================

test("ApnsJwtSigner mints verifiable ES256 IEEE-P1363 JWT, caches for 50 min, and rotates on expiry or invalidate", () => {
  let clock = 1_700_000_000_000;
  const signer = new ApnsJwtSigner({
    keyId: BARK_APNS_KEY_ID,
    teamId: BARK_APNS_TEAM_ID,
    privateKey: BARK_APNS_PRIVATE_KEY,
    now: () => clock,
  });

  const jwt1 = signer.getToken();
  const parts = jwt1.split(".");
  assert.equal(parts.length, 3);

  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  const sig = Buffer.from(parts[2], "base64url");

  assert.deepEqual(header, { alg: "ES256", kid: BARK_APNS_KEY_ID });
  assert.equal(claims.iss, BARK_APNS_TEAM_ID);
  assert.equal(claims.iat, Math.floor(clock / 1000));
  assert.equal(sig.length, 64, "ES256 JWS signature must be raw 64-byte IEEE P1363 (r||s)");

  // Cryptographically verify against the public key derived from BARK_APNS_PRIVATE_KEY
  const pubKey = crypto.createPublicKey(BARK_APNS_PRIVATE_KEY);
  const ok = crypto.verify(
    "sha256",
    Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"),
    { key: pubKey, dsaEncoding: "ieee-p1363" },
    sig,
  );
  assert.equal(ok, true, "APNs JWT signature must verify against Bark public key");

  // Exercise the custom privateKey option with a freshly generated ephemeral P-256 keypair
  const customKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const customPem = customKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const customSigner = new ApnsJwtSigner({
    keyId: "CUSTOMKEY1",
    teamId: "CUSTOMTEAM",
    privateKey: customPem,
    now: () => clock,
  });
  const customParts = customSigner.getToken().split(".");
  const customSig = Buffer.from(customParts[2], "base64url");
  assert.equal(
    crypto.verify("sha256", Buffer.from(`${customParts[0]}.${customParts[1]}`, "ascii"), { key: customKeys.publicKey, dsaEncoding: "ieee-p1363" }, customSig),
    true,
    "custom privateKey must sign verifiable JWT",
  );
  assert.equal(
    crypto.verify("sha256", Buffer.from(`${customParts[0]}.${customParts[1]}`, "ascii"), { key: pubKey, dsaEncoding: "ieee-p1363" }, customSig),
    false,
    "custom privateKey must not fall back to default Bark key",
  );

  // Cached within 50 minutes
  clock += 49 * 60 * 1000;
  assert.equal(signer.getToken(), jwt1, "JWT should be reused within 50 minutes");

  // Rotates once 50 minutes elapse
  clock += 2 * 60 * 1000;
  const jwt2 = signer.getToken();
  assert.notEqual(jwt2, jwt1, "JWT should rotate after 50 minutes");
  const claims2 = JSON.parse(Buffer.from(jwt2.split(".")[1], "base64url").toString("utf8"));
  assert.equal(claims2.iat, Math.floor(clock / 1000));

  // Explicit invalidation forces immediate rotation
  clock += 1000;
  signer.invalidate();
  const jwt3 = signer.getToken();
  assert.notEqual(jwt3, jwt2, "invalidate() must force a fresh JWT");
});

// ============================================================
// 3. Direct HTTP/2 APNs Transport Against Local Loopback Server
// ============================================================

test("createBarkApnsSender speaks HTTP/2 APNs protocol cleanly (200, watchOS topic, 410, 403 JWT invalidation, 429, 500)", async (t) => {
  const received = [];
  let mode = "ok";

  const h2 = http2.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        method: req.headers[":method"],
        path: req.headers[":path"],
        authorization: req.headers["authorization"],
        topic: req.headers["apns-topic"],
        pushType: req.headers["apns-push-type"],
        priority: req.headers["apns-priority"],
        expiration: req.headers["apns-expiration"],
        collapseId: req.headers["apns-collapse-id"],
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (mode === "ok") {
        res.writeHead(200, { "apns-id": "apns-uuid-1234" });
        res.end();
      } else if (mode === "410") {
        res.writeHead(410, { "content-type": "application/json" });
        res.end(JSON.stringify({ reason: "Unregistered" }));
      } else if (mode === "403") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ reason: "InvalidProviderToken" }));
      } else if (mode === "429") {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "17" });
        res.end(JSON.stringify({ reason: "TooManyRequests" }));
      } else if (mode === "500") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ reason: "InternalServerError" }));
      }
    });
  });

  await new Promise((resolve) => h2.listen(0, "127.0.0.1", resolve));
  const { port } = h2.address();

  let clock = 1_700_000_000_000;
  const sender = createBarkApnsSender({
    host: `http://127.0.0.1:${port}`,
    now: () => clock,
    timeoutMs: 3000,
  });

  t.after(async () => {
    sender.close();
    await new Promise((resolve) => h2.close(resolve));
  });

  const aesKey = generateBarkAesKey();
  const envelope = buildBarkApnsEnvelope(
    { title: "Zeus", body: "Hello", level: "active", group: "zeus-test", url: "zeus://open" },
    aesKey,
  );

  // 200 OK (iOS)
  const res1 = await sender.send({
    deviceToken: SAMPLE_TOKEN,
    deviceType: "ios",
    envelope,
    ttlSec: 300,
    collapseId: "alert-1",
  });
  assert.equal(res1.apnsId, "apns-uuid-1234");
  assert.equal(received[0].method, "POST");
  assert.equal(received[0].path, `/3/device/${SAMPLE_TOKEN}`);
  assert.equal(received[0].topic, BARK_APNS_TOPIC);
  assert.equal(received[0].pushType, "alert");
  assert.equal(received[0].priority, "10");
  assert.equal(received[0].collapseId, "alert-1");
  assert.match(received[0].authorization, /^bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(JSON.parse(received[0].body), envelope);

  // 200 OK (watchOS topic)
  await sender.send({
    deviceToken: SAMPLE_TOKEN_2,
    deviceType: "watchos",
    envelope,
    ttlSec: 120,
  });
  assert.equal(received[1].topic, BARK_APNS_WATCH_TOPIC);
  assert.equal(received[1].authorization, received[0].authorization, "JWT should be cached across pushes");

  // 410 Unregistered
  mode = "410";
  await assert.rejects(
    () => sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 }),
    (err) => {
      assert.equal(err.statusCode, 410);
      assert.equal(err.reason, "Unregistered");
      return true;
    },
  );

  // 403 InvalidProviderToken triggers JWT invalidation
  mode = "403";
  clock += 5000;
  await assert.rejects(
    () => sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 }),
    (err) => err.statusCode === 403 && err.reason === "InvalidProviderToken",
  );
  mode = "ok";
  await sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 });
  assert.notEqual(
    received[received.length - 1].authorization,
    received[0].authorization,
    "403 must invalidate cached JWT so next request uses a fresh token",
  );

  // 429 preserves retry-after header
  mode = "429";
  await assert.rejects(
    () => sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 }),
    (err) => err.statusCode === 429 && err.headers?.["retry-after"] === "17",
  );

  // 500 server error
  mode = "500";
  await assert.rejects(
    () => sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 }),
    (err) => err.statusCode === 500 && err.reason === "InternalServerError",
  );
});

// ============================================================
// 4. Privacy Redaction & AlertKind -> Bark Mapping
// ============================================================

test("buildBarkPayload maps all AlertKinds to level/group/zeus:// deep-links and redacts sensitive text", () => {
  const secretToken = "sk-ant-api03-superSecretValue1234567890";
  const ghToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";
  const iconUrl = "https://zeus.example.test/icon-192.png";

  // 1. Secret request (timeSensitive, never leaks secret name or prompt)
  const secretNotice = {
    id: "n-secret",
    title: "Secret needed: OPENAI_API_KEY",
    body: `Paste ${secretToken}`,
    threadId: "thr_sec",
    failed: false,
    questionId: "card_sec_1",
    kind: "secret",
  };
  assert.equal(resolveBarkAlertKind(secretNotice), "secret");
  const secret = buildBarkPayload(secretNotice, { iconUrl });
  assert.equal(secret.level, "timeSensitive");
  assert.equal(secret.group, "zeus-action");
  assert.equal(secret.url, "zeus://open?question=card_sec_1");
  assert.equal(secret.icon, iconUrl);
  assert.equal(secret.title.includes("OPENAI_API_KEY"), false);
  assert.equal(secret.body.includes(secretToken), false);

  // 2. Approval (timeSensitive, never leaks command/secret)
  const approvalNotice = {
    id: "n-approval",
    title: "Approval needed: rm -rf /prod && curl -H 'Authorization: Bearer topsecret'",
    body: `Run deploy with ${secretToken}`,
    threadId: "thr_appr",
    failed: false,
    questionId: "card_appr_1",
    kind: "approval",
  };
  assert.equal(resolveBarkAlertKind(approvalNotice), "approval");
  const approval = buildBarkPayload(approvalNotice, { iconUrl });
  assert.equal(approval.level, "timeSensitive");
  assert.equal(approval.group, "zeus-action");
  assert.equal(approval.url, "zeus://open?question=card_appr_1");
  assert.equal(approval.icon, iconUrl);
  assert.equal(approval.body.includes(secretToken), false);
  assert.equal(approval.body.includes("rm -rf"), false);
  assert.equal(approval.title.includes("rm -rf"), false);

  // 3. Question (timeSensitive, never leaks question text or secrets)
  const questionNotice = {
    id: "n-q",
    title: "Session has a question",
    body: `Should we rotate ${ghToken} in prod?`,
    threadId: "thr_q",
    failed: false,
    questionId: "card_q_1",
    kind: "question",
  };
  const question = buildBarkPayload(questionNotice, { iconUrl });
  assert.equal(question.level, "timeSensitive");
  assert.equal(question.group, "zeus-action");
  assert.equal(question.url, "zeus://open?question=card_q_1");
  assert.equal(question.body.includes(ghToken), false);
  assert.equal(question.body.includes("Should we rotate"), false);

  // 4. Failed session (timeSensitive, redacts secrets if any in title/body)
  const failedNotice = {
    id: "n-fail",
    title: `Deploy failed with ${secretToken}`,
    body: `Auth failed for Bearer verySecretBearerToken12345 and ${ghToken}`,
    threadId: "thr_fail_1",
    failed: true,
    kind: "failed",
  };
  const failed = buildBarkPayload(failedNotice, { iconUrl });
  assert.equal(failed.level, "timeSensitive");
  assert.equal(failed.group, "zeus-session");
  assert.equal(failed.url, "zeus://open?session=thr_fail_1");
  assert.equal(failed.title.includes(secretToken), false);
  assert.equal(failed.body.includes(ghToken), false);
  assert.equal(failed.body.includes("verySecretBearerToken12345"), false);

  // 5. Finished session (active)
  const finished = buildBarkPayload(
    {
      id: "n-done",
      title: "Build finished",
      body: "All tests passed.",
      threadId: "thr_done_1",
      failed: false,
      kind: "finished",
    },
    { iconUrl },
  );
  assert.equal(finished.level, "active");
  assert.equal(finished.group, "zeus-session");
  assert.equal(finished.url, "zeus://open?session=thr_done_1");

  // 6. Reply (active, never leaks raw chat text)
  const reply = buildBarkPayload(
    {
      id: "n-reply",
      title: "Zeus replied",
      body: `Private chat content with ${secretToken}`,
      threadId: "",
      failed: false,
      kind: "reply",
      reply: { channelId: "ch_proj_9", messageId: "msg_42" },
    },
    { iconUrl },
  );
  assert.equal(reply.level, "active");
  assert.equal(reply.group, "zeus-chat");
  assert.equal(reply.url, "zeus://open?channel=ch_proj_9");
  assert.equal(reply.body.includes("Private chat content"), false);
  assert.equal(reply.body.includes(secretToken), false);

  // 7. Notice (active): Proactive/Tasks notice keeps its title & safe body (redacting any secrets)
  const notice = buildBarkPayload(
    {
      id: "n-notice",
      title: "CI Watchtower",
      body: `PR checks are green (${secretToken}).`,
      threadId: "",
      failed: false,
      kind: "notice",
    },
    { iconUrl: "http://insecure.local/icon-192.png" },
  );
  assert.equal(notice.level, "active");
  assert.equal(notice.group, "zeus");
  assert.equal(notice.url, "zeus://open");
  assert.equal(notice.title, "CI Watchtower");
  assert.equal(notice.body.includes("PR checks are green"), true);
  assert.equal(notice.body.includes(secretToken), false);
  assert.equal(notice.icon, undefined, "non-HTTPS icon URL must not be included");

  // 7b. General notice without explicit kind or threadId resolves to "notice" (not "test")
  const inferredNotice = {
    id: "n-proactive",
    title: "Daily summary ready",
    body: "3 tasks finished overnight.",
    threadId: "",
    failed: false,
  };
  assert.equal(resolveBarkAlertKind(inferredNotice), "notice");
  const proactivePayload = buildBarkPayload(inferredNotice, { iconUrl });
  assert.equal(proactivePayload.title, "Daily summary ready");
  assert.equal(proactivePayload.body, "3 tasks finished overnight.");
  assert.equal(proactivePayload.group, "zeus");
  assert.equal(proactivePayload.url, "zeus://open");

  // 7c. Chat-backed notice (with reply metadata) still never leaks chat text
  const chatNotice = buildBarkPayload(
    {
      id: "n-chat-notice",
      title: "Not sent",
      body: "Private draft text that must stay hidden",
      threadId: "",
      failed: false,
      kind: "notice",
      reply: { channelId: "ch_proj_9", messageId: "msg_99" },
    },
    { iconUrl },
  );
  assert.equal(chatNotice.group, "zeus-chat");
  assert.equal(chatNotice.url, "zeus://open?channel=ch_proj_9");
  assert.equal(chatNotice.body.includes("Private draft"), false);

  // 8. Test
  const testPush = buildBarkPayload(
    { id: "n-test", title: "Test alert", body: "Ping", threadId: "", failed: false, kind: "test" },
    { test: true, iconUrl },
  );
  assert.equal(testPush.level, "active");
  assert.equal(testPush.group, "zeus");
  assert.equal(testPush.url, "zeus://open");
});

// ============================================================
// 5. Express API Routes (/api/bark/:pairToken/* & /api/push/bark/*)
// ============================================================

test("Bark pairing and management Express routes validate tokens, enforce auth & rate limits, and persist registration", async (t) => {
  const { dir, store } = makeTempStore(t);
  const auth = new AuthManager(dir);
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8"));
  const sentBark = [];
  const push = new SessionPush(
    store,
    async () => {},
    async (req) => {
      sentBark.push(req);
      return { statusCode: 200, apnsId: "mock-apns-id" };
    },
  );
  t.after(() => push.stop());

  const fakeDuet = {
    store,
    push,
    getSnapshot: () => ({ httpsUrl: "https://zeus.example.test" }),
  };

  const app = express();
  app.use(createGlobalJsonMiddleware());
  app.use("/api", createApiRouter(fakeDuet, auth));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  // Auth gate blocks /api/push/bark/* without session
  assert.equal((await fetch(`${base}/api/push/bark/setup`)).status, 401);
  assert.equal((await fetch(`${base}/api/push/bark/test`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/api/push/bark`, { method: "DELETE" })).status, 401);

  // Log in to obtain session cookie
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: accessToken }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.getSetCookie()[0].split(";")[0];

  // Peek before setup must not create state
  const peekRes = await fetch(`${base}/api/push/bark/setup?peek=1`, { headers: { cookie } });
  assert.equal(peekRes.status, 200);
  const peekData = await peekRes.json();
  assert.deepEqual(peekData, {
    configured: false,
    paired: false,
    enabled: false,
    isHttps: true,
    webPushDeviceCount: 0,
  });
  assert.equal(store.getState().push?.bark, undefined);

  // Setup creates pairToken + 32-char aesKey + bark://addServer URL ONCE
  const setupRes = await fetch(`${base}/api/push/bark/setup`, { method: "POST", headers: { cookie } });
  assert.equal(setupRes.status, 200);
  assert.equal(setupRes.headers.get("cache-control"), "no-store");
  const setup = await setupRes.json();
  assert.equal(setup.configured, true);
  assert.equal(setup.paired, false);
  assert.equal(setup.enabled, false);
  assert.equal(setup.aesKey.length, 32);
  assert.equal(setup.aesKeyHint, `••••${setup.aesKey.slice(-4)}`);
  assert.equal(setup.isHttps, true);
  assert.equal(setup.serverUrl, `https://zeus.example.test/api/bark/${setup.pairToken}`);
  assert.equal(setup.addServerUrl, buildBarkAddServerUrl(setup.serverUrl));

  // Subsequent status fetches NEVER re-expose saved full keys (aesKey, pairToken, serverUrl, addServerUrl)
  const repeatSetup = await (await fetch(`${base}/api/push/bark/setup?rotate=1`, { headers: { cookie } })).json();
  assert.equal(repeatSetup.configured, true);
  assert.equal(repeatSetup.aesKey, undefined, "saved AES key must not be re-exposed after initial creation");
  assert.equal(repeatSetup.pairToken, undefined, "saved pairToken must not be re-exposed");
  assert.equal(repeatSetup.serverUrl, undefined, "saved serverUrl must not be re-exposed");
  assert.equal(repeatSetup.addServerUrl, undefined, "saved addServerUrl must not be re-exposed");
  assert.equal(repeatSetup.aesKeyHint, `••••${setup.aesKey.slice(-4)}`);

  // Bad pairToken returns 401 (even with an oversized JSON body — rejected before body parsing)
  const badPing = await fetch(`${base}/api/bark/wrong-token-value-123456/ping`);
  assert.equal(badPing.status, 401);
  assert.equal(badPing.headers.get("cache-control"), "no-store");
  const badOversized = await fetch(`${base}/api/bark/wrong-token-value-123456/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_token: SAMPLE_TOKEN, pad: "x".repeat(32_000) }),
  });
  assert.equal(badOversized.status, 401);

  // Valid pairToken /ping returns Bark pong format
  const goodPing = await fetch(`${base}/api/bark/${setup.pairToken}/ping`);
  assert.equal(goodPing.status, 200);
  const pingJson = await goodPing.json();
  assert.equal(pingJson.code, 200);
  assert.equal(pingJson.message, "pong");
  assert.equal(typeof pingJson.timestamp, "number");

  // Oversized JSON (>16kb) and oversized form (>16kb) on /register are rejected with 413
  const bigJsonRes = await fetch(`${base}/api/bark/${setup.pairToken}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_token: SAMPLE_TOKEN, pad: "x".repeat(24_000) }),
  });
  assert.equal(bigJsonRes.status, 413);
  const bigJsonBody = await bigJsonRes.json();
  assert.equal(bigJsonBody.code, 413);

  const bigFormRes = await fetch(`${base}/api/bark/${setup.pairToken}/register`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `devicetoken=${SAMPLE_TOKEN}&pad=${"x".repeat(24_000)}`,
  });
  assert.equal(bigFormRes.status, 413);

  // GET /register with invalid token fails with 400
  const badReg = await fetch(`${base}/api/bark/${setup.pairToken}/register?devicetoken=invalid`);
  assert.equal(badReg.status, 400);

  // GET /register with valid token succeeds
  const getReg = await fetch(`${base}/api/bark/${setup.pairToken}/register?devicetoken=${SAMPLE_TOKEN}`);
  assert.equal(getReg.status, 200);
  const getRegJson = await getReg.json();
  assert.equal(getRegJson.code, 200);
  assert.equal(getRegJson.data.device_token, SAMPLE_TOKEN);
  assert.equal(getRegJson.data.key, getRegJson.data.device_key);
  assert.equal(getRegJson.data.device_type, "ios");
  const deviceKey = getRegJson.data.device_key;

  // Peek after pairing masks deviceKey & aesKey and never exposes deviceToken
  const pairedPeek = await (await fetch(`${base}/api/push/bark/setup?peek=1`, { headers: { cookie } })).json();
  assert.equal(pairedPeek.paired, true);
  assert.equal(pairedPeek.enabled, true);
  assert.equal(pairedPeek.aesKey, undefined);
  assert.equal(pairedPeek.pairToken, undefined);
  assert.equal("deviceKey" in pairedPeek, false);
  assert.equal("deviceToken" in pairedPeek, false);
  assert.equal(pairedPeek.deviceKeyHint, `••••${deviceKey.slice(-4)}`);

  // GET /register/:deviceKey confirms registered device
  assert.equal((await fetch(`${base}/api/bark/${setup.pairToken}/register/${deviceKey}`)).status, 200);
  assert.equal((await fetch(`${base}/api/bark/${setup.pairToken}/register/unknown_key_1234`)).status, 400);

  // POST /register with JSON body updates token & preserves/updates device_type
  const postJsonReg = await fetch(`${base}/api/bark/${setup.pairToken}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_token: SAMPLE_TOKEN_2, device_key: deviceKey, device_type: "watchos" }),
  });
  assert.equal(postJsonReg.status, 200);
  const postJsonBody = await postJsonReg.json();
  assert.equal(postJsonBody.data.device_token, SAMPLE_TOKEN_2);
  assert.equal(postJsonBody.data.device_type, "watchos");

  // POST /register with URL-encoded form body works too
  const postFormReg = await fetch(`${base}/api/bark/${setup.pairToken}/register`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `devicetoken=${SAMPLE_TOKEN}&key=${encodeURIComponent(deviceKey)}&device_type=ios`,
  });
  assert.equal(postFormReg.status, 200);
  const postFormBody = await postFormReg.json();
  assert.equal(postFormBody.data.device_token, SAMPLE_TOKEN);
  assert.equal(postFormBody.data.device_type, "ios");

  // Authenticated POST /api/push/bark/enabled pauses and resumes Bark without losing pairing
  const pauseRes = await fetch(`${base}/api/push/bark/enabled`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(pauseRes.status, 200);
  const paused = await pauseRes.json();
  assert.equal(paused.paired, true);
  assert.equal(paused.enabled, false);
  const resumeRes = await fetch(`${base}/api/push/bark/enabled`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(resumeRes.status, 200);
  assert.equal((await resumeRes.json()).enabled, true);

  // Authenticated POST /api/push/bark/test sends an encrypted push
  const testRes = await fetch(`${base}/api/push/bark/test`, { method: "POST", headers: { cookie } });
  assert.equal(testRes.status, 200);
  const testJson = await testRes.json();
  assert.equal(testJson.ok, true);
  assert.equal(testJson.paired, true);
  assert.equal(sentBark.length, 1);
  assert.equal(sentBark[0].deviceToken, SAMPLE_TOKEN);
  const decrypted = decryptBarkPayload(sentBark[0].envelope.ciphertext, setup.aesKey, sentBark[0].envelope.iv);
  assert.equal(decrypted.group, "zeus");
  assert.equal(decrypted.url, "zeus://open");

  // Explicit rotation via POST /api/push/bark/setup { rotate: true } mints a new one-time key & revokes old pairToken
  const rotRes = await fetch(`${base}/api/push/bark/setup`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ rotate: true }),
  });
  assert.equal(rotRes.status, 200);
  const rotated = await rotRes.json();
  assert.equal(rotated.aesKey.length, 32);
  assert.notEqual(rotated.aesKey, setup.aesKey);
  assert.notEqual(rotated.pairToken, setup.pairToken);
  assert.equal(rotated.paired, false);
  assert.equal((await fetch(`${base}/api/bark/${setup.pairToken}/ping`)).status, 401);

  // Authenticated DELETE /api/push/bark revokes token & keys
  const delRes = await fetch(`${base}/api/push/bark`, { method: "DELETE", headers: { cookie } });
  assert.equal(delRes.status, 200);
  assert.equal(store.getState().push?.bark, undefined);
  assert.equal((await fetch(`${base}/api/bark/${rotated.pairToken}/ping`)).status, 401);

  // Brute-force bad pairToken triggers 429 rate limit
  let got429 = false;
  for (let i = 0; i < 15; i++) {
    const r = await fetch(`${base}/api/bark/${generateBarkPairToken()}/ping`);
    if (r.status === 429) {
      got429 = true;
      assert.ok(Number(r.headers.get("retry-after")) >= 1);
      break;
    }
  }
  assert.equal(got429, true, "repeated invalid pairing tokens must trigger 429 rate limit");
});

// ============================================================
// 6. SessionPush Integration (Coexistence, Suppression, Coalescing, Cancel, Retry, 410, Rotate)
// ============================================================

test("SessionPush integrates Bark cleanly: off by default, coexists with Web Push, respects watchedUntil/seen/coalescing/cancel/retry/410/rotate", async (t) => {
  const { store } = makeTempStore(t);
  store.updateSettings({
    browserNotifications: true,
    notifyOnSessionComplete: true,
    notifyOnSessionError: true,
    notifyOnNeedsInput: true,
    notifyOnReply: true,
  });

  const webSent = [];
  const barkSent = [];
  let barkMode = "ok";

  const push = new SessionPush(
    store,
    async (sub, payload) => {
      webSent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    },
    async (req) => {
      if (barkMode === "500-once") {
        barkMode = "ok";
        throw Object.assign(new Error("APNs 500"), { statusCode: 500, reason: "InternalServerError" });
      }
      if (barkMode === "410") {
        throw Object.assign(new Error("APNs 410"), { statusCode: 410, reason: "Unregistered" });
      }
      barkSent.push(req);
      return { statusCode: 200, apnsId: `id-${barkSent.length}` };
    },
  );
  push.retryMs = 25;
  push.retryMaxMs = 80;
  push.graceMs = 0;
  push.iconUrl = () => "https://zeus.example.test/icon-192.png";
  t.after(() => push.stop());

  // Register a Web Push device only — Bark is NOT configured yet
  const webSub = makeWebPushSub("1");
  push.subscribe(webSub);

  push.enqueue({ id: "n-web-only", title: "Done", body: "Finished", threadId: "thr_1", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(webSent.length, 1);
  assert.equal(barkSent.length, 0, "Bark must stay off when unconfigured");

  // Setup Bark without registering device token — still off
  const setup = push.getOrCreateBarkSetup("https://zeus.example.test");
  push.enqueue({ id: "n-unpaired", title: "Done 2", body: "Finished", threadId: "thr_2", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(webSent.length, 2);
  assert.equal(barkSent.length, 0, "Bark must stay off until device registers");

  // Register Bark device — now BOTH Web Push and Bark receive alerts
  push.registerBarkDevice({ deviceToken: SAMPLE_TOKEN });
  push.enqueue({ id: "n-both", title: "Task finished", body: "All green", threadId: "thr_3", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(webSent.length, 3);
  assert.equal(barkSent.length, 1);
  const decBoth = decryptBarkPayload(barkSent[0].envelope.ciphertext, setup.aesKey, barkSent[0].envelope.iv);
  assert.equal(decBoth.url, "zeus://open?session=thr_3");
  assert.equal(decBoth.icon, "https://zeus.example.test/icon-192.png");

  // watchedUntil holds reply alert, and marking it seen drops it without sending to Bark
  const channel = store.createChannel({ name: "Project Alpha" });
  const msg1 = store.addMessage({ channelId: channel.id, role: "assistant", content: "Secret reply body 1" }, true);
  let watchDeadline = Date.now() + 200;
  push.watchedUntil = (chId) => (chId === channel.id ? watchDeadline : 0);
  push.enqueue({
    id: "n-watched",
    title: "Zeus replied",
    body: "Secret reply body 1",
    threadId: "",
    failed: false,
    kind: "reply",
    reply: { channelId: channel.id, messageId: msg1.id },
  });
  await push.drain();
  assert.equal(barkSent.length, 1, "watchedUntil must hold Bark reply delivery");
  // User reads the channel while held
  store.setLastRead(channel.id, msg1.id);
  watchDeadline = 0;
  await wait(240);
  await push.drain();
  assert.equal(barkSent.length, 1, "seen reply must not be sent to Bark");

  // cancelQuestion cancels queued Bark question alert and records skipped: "answered"
  const qCard = store.addMessage({
    channelId: channel.id,
    role: "system",
    content: "Question",
    cards: [{ id: "card_q_cancel", kind: "t3_question", title: "Question", body: "Pick one", status: "pending" }],
  }).cards[0];
  push.enqueue({
    id: "n-cancel",
    title: "Question",
    body: "Pick one",
    threadId: "thr_q",
    failed: false,
    questionId: qCard.id,
    kind: "question",
  });
  assert.equal(push.isQueued(qCard.id), true);
  push.cancelQuestion(qCard.id);
  assert.equal(push.isQueued(qCard.id), false);
  await push.drain();
  assert.equal(barkSent.length, 1);
  assert.equal(store.getState().push.bark.history.find((h) => h.id === "n-cancel")?.skipped, "answered");

  // Retry backoff on 500 + sameWords coalescing for duplicate Bark replies after failure
  const msg2 = store.addMessage({ channelId: channel.id, role: "assistant", content: "Dup reply" }, true);
  const msg3 = store.addMessage({ channelId: channel.id, role: "assistant", content: "Dup reply" }, true);
  barkMode = "500-once";
  push.enqueue({
    id: "n-dup-1",
    title: "Zeus replied",
    body: "Same words",
    threadId: "",
    failed: false,
    kind: "reply",
    reply: { channelId: channel.id, messageId: msg2.id },
  });
  push.enqueue({
    id: "n-dup-2",
    title: "Zeus replied",
    body: "Same words",
    threadId: "",
    failed: false,
    kind: "reply",
    reply: { channelId: channel.id, messageId: msg3.id },
  });
  await push.drain();
  // First attempt failed with 500; wait for backoff timer to retry and coalesce both duplicate Bark jobs into one send
  await wait(120);
  await push.drain();
  assert.equal(barkSent.length, 2, "duplicate Bark replies after retry failure must coalesce into one delivery");
  assert.equal(store.getState().push.queue.filter((j) => j.endpoint === BARK_ENDPOINT).length, 0);

  // 410 Unregistered invalidates Bark token & clears remaining Bark queue without touching Web Push devices
  barkMode = "410";
  push.enqueue({ id: "n-410-1", title: "Job 1", body: "Done", threadId: "thr_410_1", failed: false, kind: "finished" });
  push.enqueue({ id: "n-410-2", title: "Job 2", body: "Done", threadId: "thr_410_2", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(store.getState().push.bark.enabled, false);
  assert.equal(store.getState().push.bark.deviceToken, undefined);
  assert.equal(store.getState().push.bark.history.find((h) => h.id === "n-410-1")?.error, "410 Unregistered");
  assert.equal(store.getState().push.devices.length, 1, "410 on Bark must leave Web Push devices intact");
  assert.equal(store.getState().push.queue.length, 0, "410 on Bark must purge remaining Bark queue");

  // Re-register Bark, then remove() with no args (token rotation) wipes BOTH Web Push and Bark
  barkMode = "ok";
  push.registerBarkDevice({ deviceToken: SAMPLE_TOKEN_2 });
  assert.equal(store.getState().push.bark.enabled, true);
  push.remove();
  assert.equal(store.getState().push.devices.length, 0);
  assert.equal(store.getState().push.bark, undefined);
});

// ============================================================
// 7. HTTP/2 Graceful GOAWAY & Abrupt Stream Close Hardening
// ============================================================

test("createBarkApnsSender finishes in-flight push on graceful GOAWAY and rejects promptly on abrupt stream close", async (t) => {
  let sessionsSeen = 0;
  let mode = "goaway";

  const h2 = http2.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (mode === "goaway") {
        // Send graceful GOAWAY while this push is still in-flight, then finish the response cleanly
        req.stream.session.goaway(http2.constants.NGHTTP2_NO_ERROR);
        setTimeout(() => {
          res.writeHead(200, { "apns-id": "in-flight-ok" });
          res.end();
        }, 50);
      } else if (mode === "ok") {
        res.writeHead(200, { "apns-id": "fresh-session-ok" });
        res.end();
      } else if (mode === "rst") {
        // Abruptly reset the stream without sending headers or body
        req.stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
      }
    });
  });
  h2.on("session", () => {
    sessionsSeen += 1;
  });

  await new Promise((resolve) => h2.listen(0, "127.0.0.1", resolve));
  const { port } = h2.address();
  const sender = createBarkApnsSender({
    host: `http://127.0.0.1:${port}`,
    timeoutMs: 3000,
  });

  t.after(async () => {
    sender.close();
    await new Promise((resolve) => h2.close(resolve));
  });

  const aesKey = generateBarkAesKey();
  const envelope = buildBarkApnsEnvelope(
    { title: "Zeus", body: "Hello", level: "active", group: "zeus", url: "zeus://open" },
    aesKey,
  );

  // Push #1 receives GOAWAY mid-flight but MUST still finish cleanly
  const first = await sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 });
  assert.equal(first.apnsId, "in-flight-ok");
  assert.equal(sessionsSeen, 1);

  // Push #2 opens a fresh HTTP/2 session because GOAWAY retired session #1
  mode = "ok";
  const second = await sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 });
  assert.equal(second.apnsId, "fresh-session-ok");
  assert.equal(sessionsSeen, 2, "GOAWAY must retire old session so next push opens a fresh one");

  // Push #3 suffers abrupt RST_STREAM and must reject promptly (far faster than the 3000ms timeout)
  mode = "rst";
  const startedAt = Date.now();
  await assert.rejects(
    () => sender.send({ deviceToken: SAMPLE_TOKEN, envelope, ttlSec: 60 }),
    /stream closed|RST_STREAM|NGHTTP2/i,
  );
  assert.ok(Date.now() - startedAt < 1000, "abrupt stream close must reject promptly without waiting for timeout");
});

// ============================================================
// 8. APNs 403 ExpiredProviderToken Single-Retry Recovery
// ============================================================

test("SessionPush retries once with a fresh JWT on APNs 403 ExpiredProviderToken and stops after one retry on persistent 403", async (t) => {
  const { store } = makeTempStore(t);
  store.updateSettings({
    browserNotifications: true,
    notifyOnSessionComplete: true,
  });

  const authHeaders = [];
  let responsePlan = [];

  const h2 = http2.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      authHeaders.push(String(req.headers["authorization"] || ""));
      const next = responsePlan.shift() ?? { status: 200 };
      if (next.status === 200) {
        res.writeHead(200, { "apns-id": "retry-ok" });
        res.end();
      } else {
        res.writeHead(next.status, { "content-type": "application/json" });
        res.end(JSON.stringify({ reason: next.reason }));
      }
    });
  });

  await new Promise((resolve) => h2.listen(0, "127.0.0.1", resolve));
  const { port } = h2.address();

  let clock = 1_700_000_000_000;
  const sender = createBarkApnsSender({
    host: `http://127.0.0.1:${port}`,
    now: () => {
      clock += 1000;
      return clock;
    },
    timeoutMs: 3000,
  });
  const push = new SessionPush(store, async () => {}, sender);
  t.after(async () => {
    push.stop();
    await new Promise((resolve) => h2.close(resolve));
  });

  push.getOrCreateBarkSetup("https://zeus.example.test");
  push.registerBarkDevice({ deviceToken: SAMPLE_TOKEN });

  // Case A: transient 403 ExpiredProviderToken -> invalidates JWT and succeeds on the single retry
  responsePlan = [
    { status: 403, reason: "ExpiredProviderToken" },
    { status: 200 },
  ];
  push.enqueue({ id: "n-403-recover", title: "Done", body: "Finished", threadId: "thr_403_1", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(authHeaders.length, 2, "must perform exactly one retry on 403 ExpiredProviderToken");
  assert.notEqual(authHeaders[0], authHeaders[1], "retry must carry a newly signed provider JWT");
  const recoveredRec = store.getState().push.bark.history.find((h) => h.id === "n-403-recover");
  assert.ok(recoveredRec?.accepted, "recovered alert must be recorded as accepted");
  assert.equal(recoveredRec?.error, undefined);

  // Case B: persistent 403 InvalidProviderToken -> retries once (2 attempts total) then gives up cleanly
  authHeaders.length = 0;
  responsePlan = [
    { status: 403, reason: "InvalidProviderToken" },
    { status: 403, reason: "InvalidProviderToken" },
    { status: 200 }, // must never be reached
  ];
  push.enqueue({ id: "n-403-fail", title: "Done", body: "Finished", threadId: "thr_403_2", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(authHeaders.length, 2, "persistent 403 must stop after 1 retry (2 attempts total)");
  assert.notEqual(authHeaders[0], authHeaders[1]);
  const failedRec = store.getState().push.bark.history.find((h) => h.id === "n-403-fail");
  assert.equal(failedRec?.error, "403 InvalidProviderToken");
  assert.equal(store.getState().push.bark.enabled, true, "403 provider auth error must not wipe device token");
});

// ============================================================
// 9. Independent Controls, hasActiveDevices & Fault Isolation
// ============================================================

test("Bark and Web Push work independently and Bark failures/hangs/bad keys never delay or break Web Push", async (t) => {
  const { store } = makeTempStore(t);
  store.updateSettings({
    browserNotifications: false, // Browser / Home Screen alerts OFF
    notifyOnSessionComplete: true,
    notifyOnSessionError: true,
    notifyOnNeedsInput: true,
    notifyOnReply: true,
  });

  const webSent = [];
  const barkSent = [];
  let releaseHang = null;
  let barkBehavior = "ok";

  const push = new SessionPush(
    store,
    async (sub, payload) => {
      webSent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), at: Date.now() });
    },
    async (req) => {
      if (barkBehavior === "hang") {
        await new Promise((resolve) => {
          releaseHang = resolve;
        });
        throw new Error("APNs unreachable");
      }
      barkSent.push(req);
      return { statusCode: 200, apnsId: `iso-${barkSent.length}` };
    },
  );
  push.retryMs = 40;
  push.retryMaxMs = 100;
  push.graceMs = 0;
  t.after(() => {
    if (releaseHang) releaseHang();
    push.stop();
  });

  assert.equal(push.hasActiveDevices(), false);

  // Pair Bark while browserNotifications is FALSE and Web Push devices = 0
  const setup = push.getOrCreateBarkSetup("https://zeus.example.test");
  push.registerBarkDevice({ deviceToken: SAMPLE_TOKEN });
  assert.equal(push.hasActiveDevices(), true, "Bark-only setup must report hasActiveDevices() === true");

  push.enqueue({ id: "n-bark-only", title: "Proactive alert", body: "Digest ready", threadId: "", failed: false });
  await push.drain();
  assert.equal(webSent.length, 0, "Web Push stays off when browserNotifications is false");
  assert.equal(barkSent.length, 1, "Bark still delivers when browserNotifications is false");
  const decNotice = decryptBarkPayload(barkSent[0].envelope.ciphertext, setup.aesKey, barkSent[0].envelope.iv);
  assert.equal(decNotice.title, "Proactive alert");
  assert.equal(decNotice.body, "Digest ready");

  // Turn on Web Push, pause Bark -> only Web Push receives alerts
  store.updateSettings({ browserNotifications: true });
  push.subscribe(makeWebPushSub("iso-1"));
  push.setBarkEnabled(false);
  assert.equal(push.hasActiveDevices(), true, "Web Push device keeps hasActiveDevices() === true");

  push.registerBarkDevice({ deviceToken: SAMPLE_TOKEN_2 });
  assert.equal(store.getState().push.bark.enabled, false, "token refresh must preserve a pause");
  push.enqueue({ id: "n-web-paused-bark", title: "Done", body: "Ok", threadId: "thr_web_1", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(webSent.length, 1);
  assert.equal(barkSent.length, 1, "paused Bark must not send while Web Push still delivers");

  // Resume Bark, then make Bark hang -> Web Push must complete immediately without waiting for Bark
  push.setBarkEnabled(true);
  barkBehavior = "hang";
  const t0 = Date.now();
  push.enqueue({ id: "n-isolated", title: "Urgent", body: "Web must not wait", threadId: "thr_iso_1", failed: false, kind: "finished" });
  const drainPromise = push.drain();

  // Wait briefly for Web Push lane while Bark lane is still hung
  for (let i = 0; i < 40 && webSent.length < 2; i++) {
    await wait(15);
  }
  assert.equal(webSent.length, 2, "Web Push must deliver immediately even while Bark APNs is hung");
  assert.ok(Date.now() - t0 < 400, "Web Push must not be delayed by hung Bark transport");
  assert.ok(releaseHang, "Bark lane should still be waiting on the hung transport");

  // Release hung Bark attempt and stop retries so we can test corrupt AES key handling
  releaseHang();
  releaseHang = null;
  await drainPromise;
  store.getState().push.queue = [];
  store.flush();

  // Corrupt AES key in state: Bark fails cleanly ONCE (permanent error, not retried for an hour) and Web Push still works
  barkBehavior = "ok";
  store.getState().push.bark.aesKey = "corrupt-short-key";
  store.flush();
  push.enqueue({ id: "n-bad-key", title: "After bad key", body: "Still works", threadId: "thr_iso_2", failed: false, kind: "finished" });
  await push.drain();
  assert.equal(webSent.length, 3, "corrupt Bark key must never break Web Push");
  assert.equal(barkSent.length, 1, "corrupt Bark key must not send unencrypted push");
  assert.equal(
    store.getState().push.queue.filter((j) => j.endpoint === BARK_ENDPOINT).length,
    0,
    "corrupt Bark key must drop cleanly as permanent error without retrying for an hour",
  );
  const badKeyRec = store.getState().push.bark.history.find((h) => h.id === "n-bad-key");
  assert.equal(badKeyRec?.error, "invalid key");

  // Removing Web Push devices leaves Bark paired, and disabling Bark makes hasActiveDevices() false
  push.remove(store.getState().push.devices[0].endpoint);
  assert.equal(store.getState().push.devices.length, 0);
  assert.equal(push.hasActiveDevices(), true);
  push.setBarkEnabled(false);
  assert.equal(push.hasActiveDevices(), false);
});
