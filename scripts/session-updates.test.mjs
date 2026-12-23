import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import * as webpush from "web-push";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { SessionPush } from "../server/src/duet/push.ts";

const thread = { title: "Build app", threadId: "app", projectId: null, latestRunId: "1",
  link: "https://app.t3.codes/threads/example/app", status: "completed", itemCount: 1526 };
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-test-"));
  const store = new DuetStore(dir);
  const service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true }); });
  const items = [{ role: "assistant", runId: "1", text: "Old result" },
    { role: "assistant", runId: "2", text: "Build passed.\n- First step for the new session: Install on phone." }];
  service.client = { readThreadFromPosition: async () => ({ items }) };
  const poll = (patch = {}) => service.detectProactiveEvents([{ ...thread, ...patch }], []);
  const feed = () => service.getSnapshot().messagesByChannel.everything.filter(m => m.cards?.[0]?.kind === "session_event");
  return { service, store, poll, feed, items, dir };
}

test("short run between polls, duplicate status, restart and next run", async t => {
  const { store, service, poll, feed, dir } = setup(t);
  await poll();
  assert.equal(feed().length, 0);
  await poll({ latestRunId: "2" });
  await poll({ latestRunId: "2", status: "running" });
  await poll({ latestRunId: "2" });
  assert.equal(feed().length, 1);
  assert.match(feed()[0].content, /Build passed\.\nNext: Install on phone/);
  assert.equal(feed()[0].cards[0].threadLink, thread.link);
  store.flush();
  const fresh = new DuetService(new DuetStore(dir));
  fresh.client = service.client;
  await fresh.detectProactiveEvents([{ ...thread, latestRunId: "2" }], []);
  assert.equal(fresh.getSnapshot().messagesByChannel.everything.length, store.getState().messagesByChannel.everything.length);
  fresh.client.readThreadFromPosition = async () => ({ items: [{ runId: "3", role: "assistant", text: "Recovered" }] });
  await fresh.detectProactiveEvents([{ ...thread, latestRunId: "3" }], []);
  assert.match(fresh.getSnapshot().messagesByChannel.everything.at(-1).content, /Recovered/);
  fresh.store.flush();
});

test("newly seen completion, delayed reply, no stale result", async t => {
  const { service, poll, feed, items } = setup(t);
  await service.detectProactiveEvents([], []);
  const patch = { createdAt: new Date().toISOString(), latestRunId: "3" };
  await poll(patch);
  assert.equal(feed().length, 0);
  items.push({ role: "assistant", runId: "3", text: "Tests passed" });
  await poll(patch);
  assert.match(feed()[0].content, /Tests passed/);
  assert.doesNotMatch(feed()[0].content, /Old result/);
});

test("internal and coordinator results suppressed, requests remain visible", async t => {
  const { service, poll, feed, store } = setup(t);
  for (const title of ["[zeus-internal] latency benchmark", "Zeus latency benchmark (temporary)", "Coordinator"]) {
    if (title === "Coordinator") store.getState().settings.coordinatorThreadId = "app";
    await poll({ title, status: "running", latestRunId: title });
    await poll({ title, latestRunId: title });
  }
  assert.equal(feed().length, 0);
  await service.detectProactiveEvents([], [{ threadId: "app", requestId: "req", threadTitle: "[zeus-internal] test" }]);
  assert.equal(service.getSnapshot().messagesByChannel.everything.at(-1).cards[0].kind, "t3_question");
});

test("muted completions stay muted and interruption uses error preference", async t => {
  const { store, poll, feed } = setup(t);
  store.getState().settings.notifyOnSessionComplete = false;
  await poll({ status: "running" });
  await poll();
  store.getState().settings.notifyOnSessionComplete = true;
  await poll();
  assert.equal(feed().length, 0);
  await poll({ latestRunId: "2", status: "interrupted" });
  assert.equal(feed()[0].cards[0].status, "failed");
  store.getState().settings.notifyOnSessionError = false;
  await poll({ latestRunId: "3", status: "failed" });
  assert.equal(feed().length, 1);
});

test("closed app, signed encrypted request, retry, preferences and expired endpoint", async t => {
  const { store, service, poll, feed } = setup(t);
  let calls = 0;
  service.push = new SessionPush(store, async (sub, body, options) => {
    const contact = new URL(options.vapidDetails.subject);
    assert.ok(["https:", "mailto:"].includes(contact.protocol));
    assert.doesNotMatch(contact.href, /localhost/i);
    const request = webpush.generateRequestDetails(sub, body, options);
    assert.ok(request.headers.Authorization);
    assert.ok(!request.body.toString().includes("Build passed"));
    calls++;
    if (calls === 1) throw { statusCode: 503 };
    if (calls === 3) throw { statusCode: 410 };
  });
  const sub = { endpoint: "https://web.push.apple.com/example", keys: {
    p256dh: webpush.generateVAPIDKeys().publicKey, auth: Buffer.alloc(16).toString("base64url") } };
  assert.throws(() => service.push.subscribe({ ...sub, endpoint: "https://localhost/" }));
  service.push.subscribe(sub);
  service.push.subscribe(sub);
  await poll({ status: "running" });
  await poll();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getState().push.queue.length, 1);
  await service.push.drain();
  assert.equal(calls, 2);
  assert.equal(store.getState().push.queue.length, 0);
  store.getState().settings.browserNotifications = false;
  await poll({ latestRunId: "2" });
  assert.equal(feed().length, 2);
  assert.equal(calls, 2);
  store.getState().settings.browserNotifications = true;
  await poll({ latestRunId: "3", status: "running" });
  service.client.readThreadFromPosition = async () => ({ items: [{ role: "assistant", runId: "3", text: "OK" }] });
  await poll({ latestRunId: "3" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getState().push.devices.length, 0);
});

test("worker displays tagged notification and opens matching session", async () => {
  const handlers = {};
  let notice, url, receipt, pending;
  const self = { addEventListener: (name, fn) => handlers[name] = fn,
    location: { origin: "https://zeus.test" }, clients: { openWindow: href => url = href },
    registration: { showNotification: async (_, options) => notice = options } };
  vm.runInNewContext(fs.readFileSync("web/public/push-worker.js", "utf8"), { self, URL, fetch: async (path, opts) => { receipt = [path, JSON.parse(opts.body).id]; } });
  handlers.push({ data: { json: () => ({ threadId: "a&b", id: "once" }) }, waitUntil(p) { pending = p; } });
  await pending;
  assert.deepEqual(receipt, ["/api/push/displayed", "once"]);
  assert.equal(notice.tag, "once");
  handlers.notificationclick({ notification: { ...notice, close() {} }, waitUntil() {} });
  assert.equal(url, "https://zeus.test/?session=a%26b");
});

test("Home Screen gesture, registration, durable restore, provider acceptance and worker receipt", async t => {
  const { store, dir } = setup(t);
  const { preparePush, configurePush, pushStatus } = await import("../web/src/api.ts");
  const push = new SessionPush(store, async () => ({ statusCode: 201 }));
  const keys = { p256dh: webpush.generateVAPIDKeys().publicKey, auth: Buffer.alloc(16).toString("base64url") };
  const endpoint = "https://web.push.apple.com/test";
  const notification = { permission: "default" };
  let gesture = false, subscribed = false;
  const sub = { endpoint, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => true };
  const manager = {
    getSubscription: async () => subscribed ? sub : null,
    subscribe: async opts => {
      assert.ok(gesture);
      assert.equal(opts.applicationServerKey.length, 65);
      notification.permission = "granted";
      subscribed = true;
      return sub;
    },
  };
  const nav = { userAgent: "iPhone", standalone: true,
    serviceWorker: { register: async () => {}, ready: Promise.resolve({ pushManager: manager }) } };
  const globals = {
    navigator: nav, window: { isSecureContext: true, matchMedia: () => ({ matches: false }) },
    Notification: notification, localStorage: { setItem() {}, removeItem() {} },
    fetch: async (path, opts) => {
      if (path === "/api/push/key") return Response.json({ key: push.publicKey });
      if (path === "/api/push/test") return Response.json(await push.test(endpoint));
      if (path === "/api/push" && opts.method === "POST") push.subscribe(JSON.parse(opts.body));
      if (opts.method === "DELETE") push.remove(endpoint);
      return Response.json(push.status(endpoint));
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  nav.standalone = false;
  await assert.rejects(preparePush(), /Add to Home Screen/);
  nav.standalone = true;
  const ready = await preparePush();
  notification.permission = "denied";
  await assert.rejects(configurePush(true, false, ready), /Settings/);
  notification.permission = "default";
  gesture = true;
  const registration = configurePush(true, false, ready);
  gesture = false;
  await registration;
  assert.ok(ready.status.registered);
  assert.equal(new DuetStore(dir).getState().push.devices.length, 1);
  const restored = await preparePush();
  assert.ok(restored.status.registered);
  const accepted = await pushStatus(sub, true);
  assert.ok(accepted.last.accepted);
  assert.equal(accepted.last.displayed, undefined);
  push.acknowledge(accepted.last.id);
  assert.ok((await pushStatus(sub)).last.displayed);
  await configurePush(false, false, restored);
  assert.equal(push.status(endpoint).registered, false);
});

test("Apple sender rejection preserves the phone subscription and reports the reason", async t => {
  const { store } = setup(t);
  const sender = new SessionPush(store, async () => {
    throw { statusCode: 403, body: JSON.stringify({ reason: "BadJwtToken" }) };
  });
  const endpoint = "https://web.push.apple.com/test";
  sender.subscribe({ endpoint, keys: { p256dh: webpush.generateVAPIDKeys().publicKey,
    auth: Buffer.alloc(16).toString("base64url") } });
  await assert.rejects(sender.test(endpoint), /403 BadJwtToken/);
  assert.equal(sender.status(endpoint).registered, true);
  assert.equal(sender.status(endpoint).last.accepted, undefined);
});

function limited(t) {
  const base = setup(t);
  const raw = { ...thread, projectId: "p", model: "gpt-6.3-astra", providerInstanceId: "codex",
    runtimeMode: "approval-required", interactionMode: "default", activeRunId: null, pendingRequestCount: 0,
    archived: false, parentThreadId: null, settled: false, latestRunId: "2", status: "failed" };
  const question = { sourceThreadId: "app", type: "user_message", createdBy: "user", text: "Debug the server", runId: "2" };
  const error = { sourceThreadId: "app", type: "error", title: "Usage limit reached", status: "failed",
    text: "You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:51 PM.", runId: "2" };
  const calls = [], pending = [], notices = [];
  const config = () => ({ threadId: "app", runtimeMode: raw.runtimeMode, interactionMode: raw.interactionMode,
    modelSelection: { instanceId: raw.providerInstanceId, model: raw.model } });
  base.service.push.enqueue = n => notices.push(n);
  const client = Object.assign(base.service.client, {
    readThread: async () => ({ raw: { thread: {...raw}, items: [question,error] },
      runs: [{ runId: raw.latestRunId, status:"failed", providerInstanceId:raw.providerInstanceId, model:raw.model, completedAt:new Date().toISOString() }] }),
    configureThread: async () => config(),
    callTool: async (name,args,ms,retry) => {
      if (name === "orchestrator_capabilities") return {providers:[{providerInstanceId:"codex",driverKind:"codex",canRunChildTask:true,
        models:["gpt-6.3-astra","gpt-6-luna","gpt-6.2-sol","gpt-6.1-terra"].map(id=>({id}))}]};
      if (name === "t3_pending_request") return {requestIds:pending};
      calls.push({name,args,retry});
      if (name === "t3_thread_configure") {
        raw.model = args.modelSelection.model;
        raw.providerInstanceId = args.modelSelection.instanceId;
        client.afterConfigure?.();
        return config();
      }
      if (name === "t3_thread_send") {
        if (client.timeout) throw Error("timeout");
        return {threadId:"app",delivery:"started",runId:String(Number(raw.latestRunId)+1)};
      }
      throw Error(name);
    }
  });
  return {...base,raw,question,error,client,calls,pending,notices};
}

test("cap switches once, preserves modes and context, then reports real completion", async t => {
  const {poll,raw,calls,notices,items,feed,dir,store,client} = limited(t);
  await poll();
  await poll(raw);
  await poll(raw);
  assert.deepEqual(calls.map(c=>c.name),["t3_thread_configure","t3_thread_send"]);
  assert.deepEqual(calls[0].args,{threadId:"app",modelSelection:{instanceId:"codex",model:"gpt-6.2-sol"}});
  assert.deepEqual(Object.keys(calls[1].args).sort(),["clientRequestId","message","threadId"]);
  assert.ok(calls.every(c=>c.retry===false));
  assert.equal(notices.length,1);
  assert.match(notices[0].body,/Switched/);
  store.flush();
  const fresh = new DuetService(new DuetStore(dir));
  fresh.client = client;
  await fresh.detectProactiveEvents([raw],[]);
  assert.equal(calls.length,2);
  fresh.store.flush();
  items.push({role:"assistant",runId:"3",text:"Verified the fix"});
  await poll({...raw,latestRunId:"3",status:"completed"});
  assert.match(feed().at(-1).content,/Verified the fix/);
  assert.equal(notices.length,2);
});

test("ordinary failures, spoofed chat, pending work and races never send", async t => {
  for (const patch of [
    x=>x.error.text="429 rate limit exceeded", x=>x.error.type="assistant_message",
    x=>x.error.runId="1", x=>x.raw.status="cancelled", x=>x.raw.status="interrupted",
    x=>x.raw.status="running", x=>x.raw.activeRunId="4", x=>x.pending.push("approval"),
    x=>x.raw.parentThreadId="parent", x=>x.client.afterConfigure=()=>x.raw.activeRunId="4",
    x=>x.client.afterConfigure=()=>x.raw.runtimeMode="full-access",
    x=>x.client.afterConfigure=()=>x.pending.push("secret")
  ]) {
    const x=limited(t);
    patch(x);
    await x.poll();
    await x.poll(x.raw);
    assert.ok(!x.calls.some(c=>c.name==="t3_thread_send"),patch.toString());
    if (!x.client.afterConfigure) assert.equal(x.calls.length,0);
  }
});

test("real T3 record variants recover; other agents' messages and other errors do not", async t => {
  const relay=x=>Object.assign(x.question,{createdBy:"agent",creationSource:"mcp"});
  const options=value=>x=>{
    const original=x.client.configureThread;
    x.client.configureThread=async()=>{const c=await original();c.modelSelection.options=[{id:"serviceTier",value}];return c;};
    const tool=x.client.callTool;
    x.client.callTool=async(name,...args)=>{
      const r=await tool(name,...args);
      if(name==="orchestrator_capabilities") for(const m of r.providers[0].models) m.options=[{id:"serviceTier",values:["default","priority"]}];
      return r;
    };
  };
  for (const [patch,sent] of [
    [relay,true], [x=>x.error.title="Provider error",true], [x=>x.raw.settled=true,true],
    [x=>x.tail={sourceThreadId:"app",type:"checkpoint",runId:"2"},true], [options("default"),true],
    [options("priority"),false], [x=>x.error.title="Tool failed",false],
    [x=>Object.assign(x.question,{createdBy:"agent",creationSource:"provider"}),false],
    [x=>x.tail={sourceThreadId:"app",type:"assistant_message",runId:"2"},false],
  ]) {
    const x=limited(t);
    patch(x);
    if(x.tail) {
      const read=x.client.readThread;
      x.client.readThread=async(...args)=>{const r=await read(...args);r.raw.items.push(x.tail);return r;};
    }
    await x.poll();
    await x.poll(x.raw);
    assert.equal(x.calls.some(c=>c.name==="t3_thread_send"),sent,patch.toString());
  }
});

test("quick task prefers light model, subsequent caps never loop", async t=>{
  const x=limited(t);
  x.question.text="Fix a typo";
  await x.poll();
  await x.poll(x.raw);
  assert.equal(x.raw.model,"gpt-6-luna");
  for(const id of ["3","4"]) {
    x.raw.latestRunId=x.error.runId=x.question.runId=id;
    x.question.text=x.calls.at(-1).args.message;
    await x.poll(x.raw);
  }
  assert.equal(x.calls.length,4);
  assert.match(x.feed().at(-1).content,/Wait for reset/);
});

test("uncertain send is never retried, even if status flaps", async t=>{
  const x=limited(t);
  x.client.timeout=true;
  await x.poll();
  await x.poll(x.raw);
  await x.poll({...x.raw,status:"running"});
  await x.poll(x.raw);
  assert.equal(x.calls.length,2);
  assert.match(x.feed().at(-1).content,/Check the selected model/);
});

test("unavailable models and unapproved, disabled or incompatible accounts cannot be selected", async t => {
  const x=limited(t);
  const original=x.client.callTool;
  x.client.callTool=async (name,...args) => name!=="orchestrator_capabilities" ? original(name,...args) :
    {providers:[{},{driverKind:"grok"},{canRunChildTask:false},{constraints:["Provider instance is disabled."]},
      {runtimeModes:["full-access"]}].map((p,i)=>({providerInstanceId:i ? "other"+i : "codex",driverKind:"codex",canRunChildTask:true,
      models:[{id:"gpt-6.2-sol",available:i>0},{id:"gpt-6.3-astra",available:!i}],...p}))};
  await x.poll();
  await x.poll(x.raw);
  assert.equal(x.calls.length,0);
  assert.match(x.feed().at(-1).content,/No compatible alternate/);
  assert.equal(x.notices.length,1);
});

test("restart after write-ahead claim cannot replay a send", async t=>{
  const x=limited(t);
  await x.poll();
  x.client.afterConfigure=()=>{
    const persisted=new DuetStore(x.dir).getState();
    assert.equal(persisted.recoveries["thread:app"].failed,"2");
    assert.equal(persisted.recoveries["thread:app"].resumed,undefined);
    x.client.timeout=true;
  };
  await x.poll(x.raw);
  assert.equal(x.calls.length,2);
  const fresh=new DuetService(new DuetStore(x.dir));
  fresh.client=x.client;
  await fresh.detectProactiveEvents([x.raw],[]);
  assert.equal(x.calls.length,2);
  fresh.store.flush();
});

// Shape recorded from orchestrator_capabilities on this machine.
const accounts = () => {
  const claude = ["claude-opus-5-6","claude-sonnet-5-6"].map(id=>({id,options:[{id:"effort",values:["low","medium","high","xhigh","max","ultrathink"]}]}));
  const base = {canRunChildTask:true,constraints:[]};
  return [{...base,providerInstanceId:"codex",driverKind:"codex",displayName:"Codex",models:["gpt-6.3-astra","gpt-6.2-sol"].map(id=>({id,
      options:[{id:"reasoningEffort",values:["low","medium","high","xhigh","max","ultra"]}]}))},
    {...base,providerInstanceId:"claudeAgent",driverKind:"claudeAgent",displayName:"Personal",models:claude},
    {...base,providerInstanceId:"SAML",driverKind:"claudeAgent",displayName:"SAML",models:claude},
    {...base,providerInstanceId:"antigravity",driverKind:"antigravity",displayName:"Antigravity",
      runtimeModes:["approval-required","auto-accept-edits","full-access"],
      models:[...["gemini-4-neon","gemini-4-carbon"],"claude-opus-5-5"].map(id=>({id,options:[{id:"thinking_level",values:["low","medium","high","xhigh"]}]}))}];
};
function multi(t, options) {
  const x=limited(t), tool=x.client.callTool, config=x.client.configureThread;
  x.client.callTool=async(name,...args)=>name==="orchestrator_capabilities"?{providers:accounts()}:tool(name,...args);
  if(options) x.client.configureThread=async()=>{const c=await config();c.modelSelection.options=options;return c;};
  return x;
}

test("a cap moves through each connected account once, then stops", async t=>{
  const x=multi(t);
  await x.poll();
  await x.poll(x.raw);
  const texts=["You've hit your session limit","You have reached your Antigravity quota for this period.","You've hit your session limit"];
  for(const [i,text] of texts.entries()) {
    x.raw.latestRunId=x.error.runId=x.question.runId=String(3+i);
    x.question.text=x.calls.at(-1).args.message;
    x.error.text=text;
    await x.poll(x.raw);
  }
  assert.deepEqual(x.calls.filter(c=>c.name==="t3_thread_configure").map(c=>c.args.modelSelection.instanceId+" "+c.args.modelSelection.model),
    ["claudeAgent claude-opus-5-6","antigravity gemini-4-neon","SAML claude-opus-5-6"]);
  assert.match(x.notices[0].body,/on Claude \(Personal\)/);
  assert.match(x.notices[1].body,/on Google \(Antigravity\)/);
  assert.match(x.feed().at(-1).content,/Three automatic switches used/);
});

test("switching accounts translates effort, and a model-only cap stays on the account", async t=>{
  const a=multi(t,[{id:"reasoningEffort",value:"ultra"}]);
  await a.poll();
  await a.poll(a.raw);
  assert.deepEqual(a.calls[0].args.modelSelection,{instanceId:"claudeAgent",model:"claude-opus-5-6",options:[{id:"effort",value:"max"}]});
  const b=multi(t);
  Object.assign(b.raw,{providerInstanceId:"claudeAgent",model:"claude-opus-5-6"});
  b.error.text="You've hit your model usage limit";
  await b.poll();
  await b.poll(b.raw);
  assert.deepEqual(b.calls[0].args.modelSelection,{instanceId:"claudeAgent",model:"claude-sonnet-5-6"});
});
