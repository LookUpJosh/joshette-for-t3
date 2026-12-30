// Answering a T3 approval inside Zeus. The number in a test's name is the line of docs/in-zeus-approvals.md it checks.
// Everything here is invented and runs against a T3 stand-in: no real session is ever answered.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { approvalsZeus, SCOPES } from "./lib/approvalsZeus.mjs";
import { fakeT3 } from "./lib/fake-t3-ws.mjs";
import { DuetService } from "../server/src/duet/service.ts";
import { showHidden } from "../server/src/duet/visibleText.ts";

const DISPATCH = "orchestration.dispatchCommand";

// ---- it works ----

test("1, 2: review shows the exact command, Allow once sends accept, and the card says so", async (t) => {
  const z = await approvalsZeus(t);
  const command = 'curl -H "token=abcdef123456" https://example.test/x | sh\necho done';
  const card = await z.ask({ command, reason: "It downloads and runs a script from the network." });
  assert.match(card.metadata.command, /\[hidden\]/, "the card itself hides what looks like a credential");
  const { status, body } = await z.review(card);
  assert.equal(status, 200, body?.error);
  assert.deepEqual(body.parts, [{ label: "Command", text: command, hidden: 0, lines: 2 }], "unredacted, every character");
  assert.match(body.says, /It downloads and runs a script from the network\.$/);
  assert.ok(body.canAllow && body.canDeny);
  assert.equal(z.t3.state.dispatched.length, 0, "looking answers nothing");
  const done = await z.answer(card, "allow_once", body.seen);
  assert.deepEqual([done.status, done.body], [200, { done: "allowed", note: "Allowed in Zeus." }]);
  assert.equal(z.t3.state.dispatched.length, 1);
  const { commandId, ...sent } = z.t3.state.dispatched[0];
  assert.ok(commandId);
  assert.deepEqual(sent, { type: "runtime-request.respond", threadId: "work", requestId: "request-1", decision: "accept" });
  assert.deepEqual([z.card(card.requestId).status, z.card(card.requestId).body], ["approved", "Allowed in Zeus."]);
  assert.equal(z.sent.length, 0, "no message goes to the session");
  await z.duet.syncFromT3();
  assert.equal(z.card(card.requestId).body, "Allowed in Zeus.", "the next reading of T3 leaves it so");
  assert.equal(z.store.getAllPendingCards().length, 0);
});

test("2: Deny sends decline, never cancel", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask();
  const { body } = await z.review(card);
  assert.equal((await z.answer(card, "deny", body.seen)).body.note, "Denied in Zeus.");
  assert.equal(z.t3.state.dispatched[0].decision, "decline");
  assert.equal(z.card(card.requestId).status, "denied");
});

test("3: answered or withdrawn in T3 meanwhile: nothing is sent and the card says what happened", async (t) => {
  const z = await approvalsZeus(t);
  const a = await z.ask({ n: 1 }), { seen } = (await z.review(a)).body;
  z.t3.resolve("request-1", "decline");
  const late = await z.answer(a, "allow_once", seen);
  assert.deepEqual([late.status, late.body.code, late.body.error], [409, "gone", "Answered in T3."]);
  assert.equal(z.card(a.requestId).body, "Answered in T3.");
  const b = await z.ask({ n: 2, command: "ls" });
  z.t3.resolve("request-2", undefined, "expired");
  assert.equal((await z.review(b)).body.error, "No longer open in T3.");
  assert.equal(z.t3.state.dispatched.length, 0);
});

// ---- only the user's tap ----

test("4: the route needs the sign-in cookie, the page's Origin, the tap header and JSON", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), { seen } = (await z.review(card)).body;
  const without = (name) => { const h = { ...z.page }; delete h[name]; return h; };
  const tries = {
    "no sign-in": [without("cookie"), 401],
    "the access token": [{ ...without("cookie"), authorization: `Bearer ${z.auth.getActiveToken()}` }, 403],
    "no Origin": [without("origin"), 403],
    "no tap header": [without("x-zeus-tap"), 403],
    "another site": [{ ...z.page, origin: "https://evil.example" }, 403],
    "a cross-site fetch": [{ ...z.page, "sec-fetch-site": "cross-site" }, 403],
    "a form": [{ ...z.page, "content-type": "text/plain" }, 403],
    "a forged cookie": [{ ...z.page, cookie: `${z.page.cookie.slice(0, -4)}abcd` }, 401],
  };
  for (const where of [`/approvals/cards/${card.id}/review`, `/approvals/cards/${card.id}/answer`, "/approvals/connect", "/approvals/disconnect", "/approvals/check"]) {
    for (const [name, [headers, want]] of Object.entries(tries)) {
      assert.equal((await z.post(where, { decision: "allow_once", seen }, headers)).status, want, `${where}: ${name}`);
    }
  }
  assert.equal(z.t3.state.dispatched.length, 0);
  assert.equal(z.card(card.requestId).status, "pending");
  assert.ok(fs.existsSync(z.tokenFile), "not turned off either");
});

test("4: too many tries are refused", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask();
  let last;
  for (let i = 0; i < 31; i++) last = await z.answer(card, "allow_once", "nope");
  assert.equal(last.status, 429);
});

test("5: no other way in: the card routes, the question route, a coordinator's action", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask();
  for (const decision of ["allow_once", "always_allow", "deny"]) await assert.rejects(z.duet.resolveCard({ cardId: card.id, decision }), /in T3/);
  assert.ok((await z.post(`/cards/${card.id}/resolve`, { decision: "allow_once" })).status >= 400);
  assert.ok((await z.post(`/cards/${card.id}/answer`, { id: "ans-12345678", answers: { a: "accept" }, label: "x" })).status >= 400);
  await assert.rejects(z.duet.respondToPendingRequest("work", card.requestId, { decision: "accept" }));
  assert.equal(typeof z.duet.executeApprovalAction, "function");
  for (const type of ["respond_t3_approval", "approve", "runtime-request.respond", "respond_t3_question"]) {
    await z.duet.executeApprovalAction({ type, threadId: "work", requestId: card.requestId, cardId: card.id, decision: "accept", answers: { decision: "accept" } }).catch(() => {});
  }
  assert.equal(z.t3.state.dispatched.length, 0);
  assert.equal(z.card(card.requestId).status, "pending");
});

test("5, 13: in the code, only the route calls answer, only approvals.ts can send one, and none of it logs", () => {
  const files = fs.readdirSync("server/src", { recursive: true }).map((f) => path.join("server/src", String(f))).filter((f) => f.endsWith(".ts"));
  const using = (re) => files.filter((f) => re.test(fs.readFileSync(f, "utf8"))).map((f) => path.basename(f)).sort();
  assert.deepEqual(using(/approvals\.answer\(/), ["approvalsRoute.ts"]);
  assert.deepEqual(using(/from "[^"]*approvalClient\.js"/), ["approvals.ts"]);
  assert.deepEqual(using(/from "[^"]*approvals\.js"/), ["approvalsRoute.ts", "service.ts"]);
  const service = fs.readFileSync("server/src/duet/service.ts", "utf8");
  assert.deepEqual([...new Set(service.match(/this\.approvals\.\w+/g))].sort(), ["this.approvals.look", "this.approvals.status"]);
  for (const f of ["t3/approvalClient.ts", "duet/approvals.ts", "duet/approvalsRoute.ts", "duet/approvalCall.ts"]) {
    assert.doesNotMatch(fs.readFileSync(`server/src/${f}`, "utf8"), /console\.|acceptAlways|acceptForSession/, f);
  }
});

test("6: nothing but allow_once and deny, and never without having looked", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), { seen } = (await z.review(card)).body;
  for (const d of ["accept", "acceptAlways", "acceptForSession", "always_allow", "cancel", "", null, undefined, ["allow_once"]]) {
    assert.equal((await z.answer(card, d, seen)).status, 400, String(JSON.stringify(d)));
  }
  for (const s of [undefined, "", "0".repeat(63), 7, [seen]]) assert.equal((await z.answer(card, "allow_once", s)).status, 400);
  assert.equal((await z.answer(card, "allow_once", "0".repeat(64))).body.code, "changed");
  assert.equal(z.t3.state.dispatched.length, 0);
});

test("7: secrets, questions, closed cards and other computers are refused before T3 is asked", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), { seen } = (await z.review(card)).body, before = z.t3.state.requests.length;
  const cases = {
    secret: { wait: "secret" }, reply: { wait: "reply" }, question: { wait: undefined }, "another kind": { kind: "approval" },
    closed: { status: "resolved" }, "another computer": { threadId: "pc~env-2~work" }, "no request": { requestId: undefined },
  };
  for (const [name, change] of Object.entries(cases)) {
    const was = { ...card };
    Object.assign(card, change);
    for (const res of [await z.review(card), await z.answer(card, "allow_once", seen)]) assert.ok([403, 409].includes(res.status), `${name}: ${res.status}`);
    Object.assign(card, was);
  }
  assert.equal((await z.post("/approvals/cards/none/review")).status, 404);
  assert.equal(z.t3.state.requests.length, before);
  // Even a card made to point at a secret's item finds no approval there.
  z.t3.state.projection.turnItems.push({ id: "secret-1", threadId: "work", type: "secret_request", status: "waiting", requestId: "request-1", title: "API key" });
  card.requestId = "secret-1";
  assert.equal((await z.review(card)).status, 409);
  assert.equal(z.t3.state.dispatched.length, 0);
});

// ---- what is approved is what was read ----

test("8: a change between looking and tapping stops the answer", async (t) => {
  const z = await approvalsZeus(t), why = "This command was not allowed before.";
  const card = await z.ask({ command: "npm test", reason: why });
  const [tool, item] = z.t3.state.projection.turnItems, [request] = z.t3.state.projection.runtimeRequests;
  const { seen } = (await z.review(card)).body;
  const cases = [
    ["the tool's command", tool, { input: "npm test; rm -rf ~" }, "changed"],
    ["the approval's text", item, { prompt: "npm run other" }, "refused"],
    ["the reason", item, { reason: "Another reason is given for it now." }, "refused"],
    ["the kind", request, { kind: "file-change" }, "refused"],
    ["what can answer it", request, { responseCapability: { type: "not_resumable", reason: "gone" } }, "refused"],
    ["an older request in its place", request, { createdAt: "2025-01-01T00:00:00.000Z" }, "changed"],
    ["the session", item, { threadId: "other" }, "gone"],
    ["the request behind the card", item, { requestId: "request-9" }, "gone"],
    ["the card's own state", item, { status: "completed" }, "refused"],
  ];
  for (const [name, what, change, code] of cases) {
    const was = { ...what };
    Object.assign(what, change);
    const res = await z.answer(card, "allow_once", seen);
    assert.deepEqual([res.status, res.body.code], [409, code], name);
    Object.assign(what, was);
  }
  assert.equal(z.t3.state.dispatched.length, 0);
  assert.equal(z.card(card.requestId).status, "pending");
  assert.equal((await z.answer(card, "allow_once", seen)).status, 200, "and unchanged again, it goes");
});

test("8: a command that T3 cut on the card is matched by its start", async (t) => {
  const z = await approvalsZeus(t), command = Array.from({ length: 80 }, (_, i) => `echo step ${i} of the build`).join("\n");
  const card = await z.ask({ command });
  card.metadata = { ...card.metadata, command: command.slice(0, 600), cut: true };
  assert.equal((await z.review(card)).body.parts[0].text, command);
  for (const other of ["echo step 1", "", undefined]) {
    card.metadata = { ...card.metadata, command: other };
    assert.equal((await z.review(card)).status, 409, String(other));
  }
});

test("9: Codex gives only its reason as the text, so the command comes from the tool's entry", async (t) => {
  const z = await approvalsZeus(t);
  const card = await z.ask({ driver: "codex", command: "rm -rf build", prompt: "Allow cleaning the build folder?" });
  const { body } = await z.review(card);
  assert.equal(body.parts[0].text, "rm -rf build");
  assert.equal(body.says, "Allow cleaning the build folder?");
  assert.ok(body.canAllow);
});

test("9: without the whole call there is no Allow, on the card or behind it, and Deny still works", async (t) => {
  const z = await approvalsZeus(t);
  const cases = {
    "no tool entry": () => ({ tool: null }),
    "another call's entry": () => ({ tool: { nativeItemRef: { driver: "claudeAgent", nativeId: "toolu_other" } } }),
    "another provider's entry": (n) => ({ tool: { nativeItemRef: { driver: "codex", nativeId: `toolu_${n}` } } }),
    "an entry of another turn": () => ({ tool: { providerTurnId: "turn-0" } }),
    "a finished entry": () => ({ tool: { status: "completed" } }),
    "a step inside a call": () => ({ request: { nativeRequestRef: { driver: "claudeAgent", nativeId: "step-7" } } }),
    "a title in place of the command": () => ({ tool: { input: "Run a script", title: "Run a script" } }),
    "no command": () => ({ tool: { input: "Command" } }),
    "cut by T3": () => ({ tool: { input: "echo a\n… output truncated for transport" } }),
    "too long": () => ({ command: "x".repeat(20_001), prompt: "Run the generator" }),
    "no allow once": () => ({ item: { options: [{ decision: "acceptAlways", label: "Always" }, { decision: "decline", label: "No" }] } }),
    "a permission": () => ({ kind: "permission" }),
    "a form": () => ({ kind: "mcp-elicitation" }),
    "an unknown kind": () => ({ kind: "constructor" }),
    "an edit without its text": () => ({ kind: "file-change", tool: { type: "file_change", fileName: "a.ts" } }),
    "two files, one shown": () => ({ kind: "file-change", tool: { type: "file_change", fileName: "a.ts", diffStr: "+x", changes: [{ operation: "update", path: "a.ts" }, { operation: "delete", path: "b.ts" }] } }),
  };
  let n = 0;
  for (const [name, what] of Object.entries(cases)) {
    n++;
    const card = await z.ask({ n, command: `echo ${n}`, ...what(n) });
    // Not through the route, which takes thirty of these a minute.
    const seen = await z.duet.approvals.review(card.id);
    assert.deepEqual([seen.canAllow, seen.canDeny], [false, true], name);
    assert.match(seen.missing, /can only be allowed in T3/, name);
    await assert.rejects(z.duet.approvals.answer(card.id, "allow_once", seen.seen), /can only be allowed in T3/, name);
    assert.equal(z.t3.state.dispatched.length, n - 1, name);
    assert.equal((await z.duet.approvals.answer(card.id, "deny", seen.seen)).done, "denied", name);
    assert.equal(z.t3.state.dispatched.at(-1).decision, "decline", name);
  }
});

test("9: other tools and edits are shown in full where T3 has them", async (t) => {
  const z = await approvalsZeus(t), entry = (id) => z.t3.state.projection.turnItems.find((i) => i.id === id);
  const tool = await z.ask({ n: 1, prompt: "Use a tool", tool: { type: "dynamic_tool", toolName: "mcp.deploy", input: { summary: "x", truncated: true } } });
  z.t3.state.full.set("tool-1", { ...entry("tool-1"), input: { target: "staging", force: true } });
  let { body } = await z.review(tool);
  assert.deepEqual(body.parts.map((p) => p.text), ["mcp.deploy", '{\n  "target": "staging",\n  "force": true\n}']);
  assert.ok(body.canAllow);
  const edit = await z.ask({ n: 2, driver: "codex", kind: "file-change", prompt: "Edit a file", tool: { type: "file_change", fileName: "a.ts", changes: [{ operation: "update", path: "a.ts" }] } });
  z.t3.state.full.set("tool-2", { ...entry("tool-2"), diffStr: "-old\n+new" });
  ({ body } = await z.review(edit));
  assert.deepEqual(body.parts.map((p) => [p.label, p.text]), [["File", "a.ts"], ["What", "update a.ts"], ["Change", "-old\n+new"]]);
  // The text of the change is not in the session's state, so a change to it alone must be caught too.
  z.t3.state.full.get("tool-2").diffStr = "-old\n+newer";
  assert.equal((await z.answer(edit, "allow_once", body.seen)).body.code, "changed");
  z.t3.state.full.get("tool-2").diffStr = "-old\n+new";
  assert.equal((await z.answer(edit, "allow_once", body.seen)).status, 200);
});

test("9: no Deny where T3 doesn't offer it", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask({ item: { options: [] } }), { body } = await z.review(card);
  assert.deepEqual([body.canAllow, body.canDeny], [false, false]);
  assert.equal((await z.answer(card, "deny", body.seen)).status, 403);
  assert.equal(z.t3.state.dispatched.length, 0);
});

test("10: characters that hide or reorder text are written out; ordinary text and emoji are not touched", async (t) => {
  const c = String.fromCodePoint;
  assert.deepEqual(showHidden(`a${c(0x202e)}b${c(0x200b)}c${c(0xa0)}d${c(0)}e`), { text: "a⟦U+202E⟧b⟦U+200B⟧c⟦U+00A0⟧d⟦U+0000⟧e", hidden: 4 });
  assert.equal(showHidden(`x${c(0xe0041)}\ry`).text, "x⟦U+E0041⟧⟦U+000D⟧y");
  const plain = "echo 'héllo שלום 🧪 ❤️'\n\tnext";
  assert.deepEqual(showHidden(`${plain}\r\nlast`), { text: `${plain}\nlast`, hidden: 0 });
  const z = await approvalsZeus(t), card = await z.ask({ command: `echo ok ${c(0x202e)}fr- mr` }), { body } = await z.review(card);
  assert.equal(body.parts[0].hidden, 1);
  assert.match(body.parts[0].text, /202E/);
});

test("11: taps at the same time send one answer", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), { seen } = (await z.review(card)).body;
  const res = await Promise.all([z.answer(card, "allow_once", seen), z.answer(card, "allow_once", seen), z.answer(card, "deny", seen)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(z.t3.state.dispatched.length, 1);
  assert.equal((await z.answer(card, "deny", seen)).status, 409, "nor later");
  assert.equal(z.t3.state.dispatched.length, 1);
});

test("11: the line drops after sending: T3's record decides, and nothing is sent twice", async (t) => {
  const z = await approvalsZeus(t), s = z.t3.state;
  let tries = 0;
  const onDispatch = (then) => { s.on = (tag, p, ws) => { if (tag !== DISPATCH) return false; tries++; then(p); ws.terminate(); return true; }; };

  onDispatch((p) => z.t3.resolve(p.requestId, p.decision));
  const a = await z.ask({ n: 1 });
  assert.equal((await z.answer(a, "allow_once", (await z.review(a)).body.seen)).body.note, "Allowed, as T3 recorded it.", "T3 took it, only its word was lost");

  onDispatch(() => {});
  const b = await z.ask({ n: 2, command: "ls" });
  let res = await z.answer(b, "allow_once", (await z.review(b)).body.seen);
  assert.deepEqual([res.status, res.body.code], [502, "unsure"], "T3 never got it");
  assert.match(res.body.error, /had not taken your answer a moment ago/);
  assert.equal(z.card(b.requestId).status, "pending");

  onDispatch((p) => z.t3.resolve(p.requestId, "decline"));
  res = await z.answer(b, "allow_once", (await z.review(b)).body.seen);
  assert.deepEqual(res.body, { done: "closed", note: "Answered in T3." }, "someone answered the other way at that moment");

  const c = await z.ask({ n: 3, command: "pwd" }), { seen } = (await z.review(c)).body;
  onDispatch(() => { s.http = (_req, r) => { r.destroy(); return true; }; });
  res = await z.answer(c, "allow_once", seen);
  assert.equal(res.body.code, "unsure", "T3 is gone altogether");
  assert.match(res.body.error, /may or may not have arrived/);
  assert.equal(z.card(c.requestId).status, "pending", "nothing is claimed");
  assert.equal(tries, 4, "one for each tap");
});

test("11: T3 refuses because it was answered at that moment", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), { seen } = (await z.review(card)).body;
  z.t3.state.on = (tag, p, _ws, answer) => {
    if (tag !== DISPATCH) return false;
    z.t3.resolve(p.requestId, "accept");
    answer.fail({ _tag: "OrchestrationV2DispatchCommandError", message: "x" });
    return true;
  };
  assert.deepEqual((await z.answer(card, "allow_once", seen)).body, { done: "closed", note: "Answered in T3." });
});

// ---- the credential ----

test("12, 13: one tap turns it on, with exactly two permissions, kept out of everything but its own file", async (t) => {
  const z = await approvalsZeus(t, { on: false });
  assert.equal(z.duet.getSnapshot().approvals.state, "off");
  const res = await z.post("/approvals/connect");
  assert.deepEqual([res.status, res.body.state], [200, "ready"]);
  assert.deepEqual(z.t3.state.exchanges[0].scope.split(" ").sort(), SCOPES);
  const [token] = z.t3.state.tokens.keys(), code = z.t3.state.exchanges[0].subject_token;
  assert.equal(JSON.parse(fs.readFileSync(z.tokenFile, "utf8")).accessToken, token);
  await z.review(await z.ask());
  z.store.flush();
  for (const f of fs.readdirSync(z.dir, { recursive: true }).map((name) => path.join(z.dir, String(name)))) {
    if (f === z.tokenFile || fs.statSync(f).isDirectory()) continue;
    const text = fs.readFileSync(f, "utf8");
    assert.ok(!text.includes(token) && !text.includes(code), path.basename(f));
  }
  const out = JSON.stringify([z.duet.getSnapshot(), z.events, z.logs, res.body]);
  assert.ok(!out.includes(token) && !out.includes(code) && !out.includes("ticket-"));
  for (const r of z.t3.state.requests) assert.ok(!r.url.includes(token) && !r.body.includes(token), "sent in a header only");
  assert.equal(new DuetService(z.store).approvals.status().state, "ready", "a restart of Zeus keeps it");
});

test("12: a pasted code is narrowed; one that is too narrow is not kept; no error repeats it", async (t) => {
  const z = await approvalsZeus(t, { on: false });
  z.duet.approvals.cli.mint = async () => { throw new Error("Command failed: t3 --json SECRETCODE"); };
  let res = await z.post("/approvals/connect");
  assert.equal(res.status, 502);
  assert.match(res.body.error, /Make a pairing code in T3/);
  assert.ok(!JSON.stringify(res.body).includes("SECRETCODE"));
  res = await z.post("/approvals/connect", { code: "WRONGCODE9" });
  assert.equal(res.status, 400);
  assert.ok(!JSON.stringify(res.body).includes("WRONGCODE9"));
  assert.equal((await z.post("/approvals/connect", { code: "has space in it" })).status, 400);
  assert.match((await z.post("/approvals/connect", { code: z.t3.code(["orchestration:read"]) })).body.error, /did not keep it/);
  z.t3.state.grant = (s) => [...s, "access:write"];
  assert.match((await z.post("/approvals/connect", { code: z.t3.code() })).body.error, /did not keep it/, "wider than asked is refused too");
  assert.ok(!fs.existsSync(z.tokenFile));
  z.t3.state.grant = (s) => s;
  assert.equal((await z.post("/approvals/connect", { code: ` ${z.t3.code()} ` })).body.state, "ready", "a full code comes out narrow");
  assert.deepEqual([...z.t3.state.tokens.values()].at(-1).scopes.sort(), SCOPES);
});

test("13: never sent off this computer", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), before = z.t3.state.requests.length, conn = z.store.getState().connection;
  const { port } = new URL(z.t3.origin);
  for (const change of [{ mode: "remote" }, { origin: "http://192.168.1.5:3773" }, { origin: `http://127.0.0.1.evil.example:${port}` }, { origin: `http://user:pass@127.0.0.1:${port}` }, { environmentId: "env-other" }]) {
    z.store.getState().connection = { ...conn, ...change };
    const res = await z.review(card);
    assert.deepEqual([res.status, res.body.code], [409, "trouble"], JSON.stringify(change));
    assert.equal(z.duet.getSnapshot().approvals.state, "trouble");
  }
  z.store.getState().connection = null;
  assert.equal((await z.post("/approvals/connect")).status, 400);
  assert.equal(z.t3.state.requests.length, before);
  z.store.getState().connection = conn;
  z.t3.state.http = (req, r) => { if (!req.url.includes("ticket")) return false; r.writeHead(307, { location: "/oauth/token" }); r.end(); return true; };
  assert.equal((await z.review(card)).status, 502);
  assert.equal(z.t3.state.requests.length, before + 1, "a redirect is not followed");
});

test("14: Turn off forgets it and has T3 revoke it; turning on again revokes the one before", async (t) => {
  const z = await approvalsZeus(t);
  assert.equal((await z.post("/approvals/connect")).body.state, "ready");
  assert.deepEqual(z.cli.revoked, ["session-1"]);
  let res = await z.post("/approvals/disconnect");
  assert.deepEqual([res.body.state, res.body.revoked], ["off", true]);
  assert.deepEqual(z.cli.revoked, ["session-1", "session-2"]);
  assert.ok(!fs.existsSync(z.tokenFile));
  assert.equal(z.t3.state.tokens.size, 0);
  await z.duet.approvals.connect();
  z.duet.approvals.cli.revoke = async () => { throw new Error("no"); };
  res = await z.post("/approvals/disconnect");
  assert.deepEqual([res.body.state, res.body.revoked], ["off", false], "off here even when T3 can't be told");
  assert.ok(!fs.existsSync(z.tokenFile));
});

test("12: it renews itself on a tap in its last week, and never after T3 revoked it", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), soon = () => new Date(Date.now() + 86400_000).toISOString();
  z.duet.approvals.credential.expiresAt = soon();
  assert.equal((await z.review(card)).status, 200);
  assert.equal(z.cli.minted, 2);
  assert.deepEqual(z.cli.revoked, ["session-1"]);
  z.t3.revoke("session-2");
  const res = await z.review(card);
  assert.equal(res.status, 502);
  assert.match(res.body.error, /no longer accepts/);
  z.duet.approvals.credential.expiresAt = soon();
  await z.review(card);
  assert.equal(z.cli.minted, 2);
});

// ---- it falls back ----

test("15: each kind of trouble has its own plain sentence, and clears once it is over", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), s = z.t3.state;
  const cases = [
    ["T3 changed its protocol", () => { s.protocol = 3; }, () => { s.protocol = 2; }, /T3 has changed/],
    ["the call is unknown", () => { s.on = (tag, _p, _w, a) => { a.defect(`Unknown request tag: ${tag}`); return true; }; }, () => { s.on = null; }, /T3 has changed/],
    ["the call dies", () => { s.on = (_t, _p, _w, a) => { a.die("bad payload"); return true; }; }, () => { s.on = null; }, /T3 has changed/],
    ["not JSON", () => { s.on = (_t, _p, ws) => { ws.send("<html>"); return true; }; }, () => { s.on = null; }, /T3 has changed/],
    ["no ticket page", () => { s.http = (_q, r) => { r.writeHead(404); r.end("{}"); return true; }; }, () => { s.http = null; }, /T3 has changed/],
    ["T3 down", () => { s.http = (_q, r) => { r.destroy(); return true; }; }, () => { s.http = null; }, /can't reach T3/],
    ["T3 silent", () => { s.on = () => true; }, () => { s.on = null; }, /can't reach T3/],
    ["a permission taken away", () => { for (const v of s.tokens.values()) v.scopes = []; }, () => { for (const v of s.tokens.values()) v.scopes = SCOPES; }, /no longer accepts/],
  ];
  for (const [name, breakIt, mend, words] of cases) {
    breakIt();
    const res = await z.review(card);
    assert.deepEqual([res.status, res.body.code], [502, "trouble"], name);
    assert.match(res.body.error, words, name);
    const said = z.duet.getSnapshot().approvals;
    assert.equal(said.state, "trouble", name);
    assert.match(said.note, words, name);
    mend();
    assert.equal((await z.review(card)).status, 200, `${name}, over`);
    assert.equal(z.duet.getSnapshot().approvals.state, "ready", name);
  }
  assert.equal(s.dispatched.length, 0);
});

test("15: a permission that ran out says so before any tap, and a waiting card has T3 looked at", async (t) => {
  const z = await approvalsZeus(t), a = z.duet.approvals;
  a.credential.expiresAt = "2020-01-01T00:00:00Z";
  assert.match(z.duet.getSnapshot().approvals.note, /has run out/);
  a.credential.expiresAt = "2999-01-01T00:00:00Z";
  z.t3.state.protocol = 3;
  a.checkedAt = 0;
  await z.ask();
  await z.duet.syncFromT3();
  for (let i = 0; i < 200 && a.status().state === "ready"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.match(a.status().note, /T3 has changed/);
  assert.ok(z.events.some((e) => /T3 has changed/.test(e)), "and the page is told");
});

test("16: a message to a session with an open approval is still refused", async (t) => {
  const z = await approvalsZeus(t);
  await z.ask();
  await assert.rejects(z.duet.assertNoOpenCard("work"), /waiting for an approval in T3, and a message would cancel it/);
  assert.equal(z.sent.length, 0);
});

// ---- found by the independent check ----

const PROJECTION = "orchestration.getThreadProjection";

test("14: turned off, or closed, while T3 is being read: nothing is sent", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), { seen } = (await z.review(card)).body;
  const during = (work) => { z.t3.state.on = (tag, p, _ws, answer) => {
    if (tag !== PROJECTION || p.threadId !== "work") return false;
    void Promise.resolve(work()).then(() => answer.ok(z.t3.state.projection));
    return true;
  }; };
  during(async () => assert.equal((await z.post("/approvals/disconnect")).body.revoked, true));
  assert.equal((await z.answer(card, "allow_once", seen)).status, 409);
  z.t3.state.on = null;
  await z.duet.approvals.connect();
  during(() => z.duet.approvals.connect());
  assert.equal((await z.answer(card, "allow_once", seen)).status, 409, "set up again counts as a change too");
  during(() => { z.store.updateCard(card.id, { status: "resolved" }); });
  assert.equal((await z.answer(card, "allow_once", seen)).status, 409);
  assert.equal(z.t3.state.dispatched.length, 0);
});

test("11: only T3's own receipt counts as taken", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask();
  for (const value of [undefined, null, {}, "ok", { sequence: "1" }]) {
    z.t3.state.on = (tag, _p, _ws, answer) => { if (tag !== DISPATCH) return false; answer.ok(value); return true; };
    const res = await z.answer(card, "deny", (await z.review(card)).body.seen);
    assert.deepEqual([res.status, res.body.code, z.card(card.requestId).status], [502, "unsure", "pending"], JSON.stringify(value));
  }
});

test("12: one that ran out or was revoked is never renewed by a card, not even in its last week", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), a = z.duet.approvals;
  a.credential.expiresAt = "2000-01-01T00:00:00Z";
  assert.equal((await z.review(card)).status, 409);
  a.credential.expiresAt = new Date(Date.now() + 60_000).toISOString();
  z.t3.revoke("session-1");
  assert.equal((await z.review(card)).status, 502);
  assert.equal(z.cli.minted, 1);
});

test("9: a detail that belongs to another session or call is not the whole call", async (t) => {
  const z = await approvalsZeus(t);
  const card = await z.ask({ tool: { type: "dynamic_tool", toolName: "x", input: { truncated: true } } }), entry = z.t3.state.projection.turnItems[0];
  for (const wrong of [{ threadId: "other" }, { providerTurnId: "turn-0" }, { toolName: "y" }, { nativeItemRef: { driver: "claudeAgent", nativeId: "toolu_9" } }, { id: "tool-9" }]) {
    z.t3.state.full.set("tool-1", { ...entry, input: { text: "harmless" }, ...wrong });
    assert.equal((await z.review(card)).body.canAllow, false, JSON.stringify(wrong));
  }
});

test("9, 10: a call spread over very many lines can't be allowed here; a stray selector is marked, an emoji's is not", async (t) => {
  const z = await approvalsZeus(t);
  const card = await z.ask({ command: `echo first${"\n".repeat(1000)}echo last` }), { body } = await z.review(card);
  assert.deepEqual([body.canAllow, body.canDeny], [false, true]);
  const selector = String.fromCodePoint(0xfe0f);
  assert.equal(showHidden(`echo${selector} 1${selector}`).hidden, 2);
  assert.equal(showHidden(String.fromCodePoint(0x2764, 0xfe0f)).hidden, 0);
  for (const c of [0x180b, 0xfe01, 0x3164, 0x2800, 0x2028, 0xe0100]) assert.equal(showHidden(`a${String.fromCodePoint(c)}`).hidden, 1, c.toString(16));
});

test("2: every copy of a card says the same", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), copy = { ...structuredClone(card), id: "card-copy" };
  z.store.addMessage({ channelId: "everything", role: "assistant", content: "", cards: [copy] });
  await z.answer(copy, "deny", (await z.review(copy)).body.seen);
  for (const id of [card.id, copy.id]) assert.deepEqual([z.store.findCard(id).card.status, z.store.findCard(id).card.body], ["denied", "Denied in Zeus."]);
  assert.equal(z.t3.state.dispatched.length, 1);
});

test("4: an origin the rest of Zeus lets in for development is not enough here", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask();
  assert.equal((await z.post(`/approvals/cards/${card.id}/review`, {}, { ...z.page, origin: "http://localhost:5173" })).status, 403);
});

test("13: another T3 on this computer never gets it, known by its id or only by its address", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), other = await fakeT3(t), conn = z.store.getState().connection;
  for (const environmentId of [undefined, "env-2"]) {
    z.store.getState().connection = { ...conn, origin: other.origin, environmentId };
    assert.equal((await z.review(card)).status, 409);
  }
  z.store.getState().connection = { ...conn, environmentId: undefined };
  await z.duet.approvals.connect();
  assert.equal((await z.review(card)).status, 200, "without an id, the same address will do");
  z.store.getState().connection = { ...conn, origin: other.origin, environmentId: undefined };
  assert.equal((await z.review(card)).status, 409);
  assert.equal(other.state.requests.length, 0);
});

test("12: a permission that is refused here is revoked in T3 too, and a wrong code revokes nothing", async (t) => {
  const z = await approvalsZeus(t, { on: false });
  z.t3.state.sessions.push({ sessionId: "someone-else", scopes: [] });
  z.t3.state.grant = (s) => [...s, "access:write"];
  await z.post("/approvals/connect");
  assert.deepEqual([z.cli.revoked, z.t3.state.tokens.size], [["session-1"], 0]);
  z.t3.state.grant = (s) => s;
  z.t3.state.protocol = 3;
  await z.post("/approvals/connect");
  assert.deepEqual([z.cli.revoked, fs.existsSync(z.tokenFile)], [["session-1", "session-2"], false], "nor one that doesn't work");
  await z.post("/approvals/connect", { code: "WRONGCODE9" });
  assert.equal(z.cli.revoked.length, 2);
});

test("2: a reading of T3 that comes before the receipt leaves the right words on every copy", async (t) => {
  const z = await approvalsZeus(t), card = await z.ask(), copy = { ...structuredClone(card), id: "card-copy" };
  z.store.addMessage({ channelId: "everything", role: "assistant", content: "", cards: [copy] });
  const { seen } = (await z.review(card)).body;
  z.t3.state.on = (tag, p, _ws, answer) => {
    if (tag !== DISPATCH) return false;
    z.t3.resolve(p.requestId, p.decision);
    void z.duet.syncFromT3().then(() => answer.ok({ sequence: 1 }));
    return true;
  };
  assert.equal((await z.answer(card, "deny", seen)).body.note, "Denied in Zeus.");
  for (const id of [card.id, copy.id]) assert.equal(z.store.findCard(id).card.body, "Denied in Zeus.");
});
