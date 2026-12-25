import { createHash } from "node:crypto";
import type { T3McpClient } from "../t3/mcpClient.js";
import type { T3Thread } from "../types.js";

export interface Recovery {
  failed: string;
  tried: string[];
  task: "quick" | "complex";
  resumed?: string;
  notice: string;
}

type Item = Record<string, unknown>;
const marker = "[Zeus usage-cap recovery]";
const resume = marker + " Continue only the unfinished part of the user's existing request in this thread. Review the prior progress, current files and any running operations first. Preserve all instructions, permissions and approval boundaries. Do not repeat completed work or external actions. If uncertain, ask before proceeding.";
const cap = /^(?:(?:provider error|error|codex|claude(?: code)?|api error 429)[: ]+)?(?:you(?:'ve| have)? (?:hit|reached|exceeded) (?:your |the )?(?:(?:weekly|monthly|daily|session|plan|model|codex|claude|5.hour) )*(?:usage )?(?:limit|cap)\b|(?:usage|model usage|weekly usage|session usage|plan usage) (?:limit|cap) (?:reached|exceeded)\b|usage_limit_reached\b|you have reached your antigravity quota\b|out of (?:codex )?credits\b)/i;
export const isUsageCap = (text: string) => cap.test(text.trim().replaceAll("\u2019", "'")) &&
  !/cancelled|canceled|interrupted|context (?:window|length)|tokens per minute|requests per minute|billing|payment|out of (?:codex )?credits/i.test(text);

type Provider = {providerInstanceId: string; driverKind: string; displayName?: string; canRunChildTask: boolean;
  enabled?: boolean; status?: string; constraints?: string[]; runtimeModes?: string[];
  models: {id: string; enabled?: boolean; available?: boolean; status?: string; options?: {id:string; values?: unknown[]}[]}[]};

// T3 titles a real cap "Usage limit reached"; older adapters used "Provider error".
const capTitles = ["Usage limit reached", "Provider error"];
// Zeus and the chief of staff relay the user's requests over MCP, so T3 marks them as agent-created.
const isRequest = (i: Item) => i.createdBy === "user" || (i.createdBy === "agent" && i.creationSource === "mcp");
// Model options arrive either as a record or as [{id, value}].
const optionPairs = (options: unknown): [string, unknown][] => Array.isArray(options)
  ? options.map(o => [String(o?.id), o?.value]) : Object.entries(options ?? {});

// The user approved moving between these accounts when one reaches its cap.
const drivers = ["codex", "claudeAgent", "antigravity"];
const accountName = (p: Provider) => p.driverKind === "antigravity" ? "Google (Antigravity)"
  : p.driverKind === "claudeAgent" ? "Claude" + (p.displayName ? " (" + p.displayName + ")" : "") : p.displayName || "Codex";
const usable = (p: Provider, runtimeMode: string) => p.canRunChildTask && p.enabled !== false && drivers.includes(p.driverKind) &&
  !p.constraints?.length && (!p.status || ["available","ready","connected"].includes(p.status)) &&
  (!p.runtimeModes || p.runtimeModes.includes(runtimeMode));
// Older records hold bare model ids, always from the thread's own account.
const triedKey = (instance: string, model: string) => instance + "::" + model;
const triedOn = (state: Recovery, instance: string) => state.tried.filter(k => k.startsWith(instance + "::"));

// Each provider names its effort setting differently. Carry the level over, never above what was chosen.
const effortIds = ["reasoningEffort", "effort", "thinking_level"];
const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
function carryEffort(p: Provider, model: string, options: [string, unknown][]): [string, unknown][] {
  const wanted = options.find(([k]) => effortIds.includes(k))?.[1];
  const rank = levels.indexOf(wanted === "ultrathink" ? "max" : String(wanted));
  const option = p.models.find(m => m.id === model)?.options?.find(o => effortIds.includes(o.id));
  if (rank < 0 || !option) return [];
  const value = levels.slice(0, rank + 1).reverse().find(l => option.values?.includes(l));
  return value ? [[option.id, value]] : [];
}

function choose(p: Provider, state: Recovery, options: [string, unknown][]) {
  // Rank known subscription models only. Preserve T3's ordering within a tier.
  const tiers = state.task === "quick"
    ? [/haiku|luna|mini/, /sonnet|sol/, /terra|astra|opus/]
    : [/opus|astra/, /sonnet|sol/, /terra/, /haiku|mini|luna/];
  const models = p.models.filter(m => m.enabled !== false && m.available !== false &&
    (!m.status || ["available","ready"].includes(m.status)) &&
    (p.driverKind === "antigravity" ? /^gemini-[\w.-]+$/ : /^(?:gpt-[\w.-]+|claude-(?:haiku|sonnet|opus)-[\d.-]+)$/).test(m.id) &&
    !/priority|premium|fast|pro\b/.test(m.id) && !state.tried.includes(triedKey(p.providerInstanceId, m.id)) &&
    options.every(([k,v]) => m.options?.some(o => o.id === k && o.values?.includes(v))));
  for (const tier of tiers) {
    const hit = models.find(m => tier.test(m.id));
    if (hit) return hit.id;
  }
  // T3 lists its preferred Gemini model first.
  if (p.driverKind === "antigravity") return models[0]?.id;
  return models.find(m => /^gpt-\d+(?:\.\d+)?(?:-codex)?$/.test(m.id))?.id;
}

// Never derive a cap from chat, tool output, a generic 429 or a failed status alone.
export async function recoverCap(client: T3McpClient, t: T3Thread, records: Record<string, Recovery>,
  persist: () => void, connected: () => boolean): Promise<Recovery | undefined> {
  const id = t.threadId, run = t.latestRunId, model = t.model, instance = t.providerInstanceId;
  if (!run || !model || !instance || t.status !== "failed" || t.parentThreadId || t.hasPendingRequest ||
      t.pendingRequestCount || t.snoozed || !t.projectId) return;
  const key = "thread:" + id;
  const old = records[key];
  if (old?.failed === run) return old;
  const read = () => client.readThread(id, {view:"activity", limit:100, afterPosition:t.itemCount && t.itemCount > 96 ? t.itemCount - 96 : undefined, maxCharsPerItem:2000});
  const page = await read();
  const raw = page.raw.thread as Item;
  const items = page.raw.items as Item[];
  const latest = page.runs.find(r => r.runId === run);
  const error = items.findLast(i => i.runId === run && i.sourceThreadId === id && i.type === "error");
  if (raw.latestRunId !== run || latest?.status !== "failed" || latest.model !== model ||
      latest.providerInstanceId !== instance || error?.status !== "failed" || !capTitles.includes(String(error.title)) ||
      !isUsageCap(String(error.text))) return;
  const userMessage = (i:Item) => i.type === "user_message" && i.sourceThreadId === id;
  let last = items.findLast(userMessage);
  // Tool-heavy runs may have hundreds of activity items after the actual task.
  if (!last && (t.itemCount ?? 0) > 96) {
    const messages = await client.readThread(id,{view:"messages",limit:100,
      afterPosition: t.itemCount! > 1500 ? t.itemCount! - 1500 : undefined, maxCharsPerItem:2000});
    if (!messages.hasMore && (messages.raw.thread as Item).latestRunId === run)
      last = (messages.raw.items as Item[]).findLast(userMessage);
  }
  const task = String(last?.text || "");
  const continuing = old?.resumed === run;
  const state: Recovery = {failed:run, tried: continuing
      ? old.tried.map(k => k.includes("::") ? k : triedKey(instance, k)) : [triedKey(instance, model)],
    task: continuing ? old.task : /\b(summarize|summarise|typo|rename|translate|formatting|quick lookup)\b/i.test(task) &&
      !/\b(implement|investigate|debug|deploy|architecture|security|refactor|migration|test)\b/i.test(task) && task.length < 400 ? "quick" : "complex",
    notice:"Usage cap reached. Recovery was interrupted. Check the session and its model before starting it again by hand."};
  const stop = (reason:string) => {
    state.notice = "Usage cap reached on " + model + ". " + reason;
    return state;
  };
  const safe = (r:Item, expected:string, account = instance) => connected() && r.threadId === id && r.projectId === t.projectId &&
    r.latestRunId === run && r.status === "failed" && r.activeRunId === null && r.pendingRequestCount === 0 &&
    r.parentThreadId === null && r.archived === false && !r.snoozed &&
    r.itemCount === raw.itemCount && r.providerInstanceId === account && r.model === expected &&
    !!t.runtimeMode && r.runtimeMode === t.runtimeMode && !!t.interactionMode && r.interactionMode === t.interactionMode &&
    r.branch === raw.branch && r.worktreePath === raw.worktreePath;
  if (!safe(raw,model) || page.hasMore || !last || last.runId !== run || !task.trim() ||
      (continuing ? task !== resume : !isRequest(last) || task.startsWith(marker)) ||
      items.some(i => i.runId === run && /approval|pending_request|cancelled|interrupted/.test(String(i.type))) ||
      items.slice(items.indexOf(error) + 1).some(i => i.sourceThreadId === id && !["notification","checkpoint"].includes(String(i.type))) ||
      !(Math.abs(Date.now()-Date.parse(String(latest.completedAt))) < 15*60_000))
    return stop("Check the latest task, approvals and thread state before continuing manually.");
  if (state.tried.length >= 4) return stop("Three automatic switches used. Wait for reset or select another model manually.");
  try {
    const cfg = await client.configureThread(id);
    const selection = cfg.modelSelection as Item;
    const options = optionPairs(selection.options);
    const { providers } = await client.callTool<{providers:Provider[]}>("orchestrator_capabilities",{});
    const p = providers.find(p => p.providerInstanceId === instance);
    if (cfg.threadId !== id || selection.instanceId !== instance || selection.model !== model ||
        cfg.runtimeMode !== t.runtimeMode || cfg.interactionMode !== t.interactionMode ||
        !p || !drivers.includes(p.driverKind) ||
        options.some(([k,v]) => k === "serviceTier" && v !== "default"))
      return stop("No verified compatible provider configuration. Check your model and plan in T3.");
    // A cap covers the whole account unless it names a model, so another account comes first.
    // Default accounts lead, then additional ones. Each account is tried once before a second model on this one.
    const others = providers.filter(o => o !== p && usable(o,String(t.runtimeMode)) && !triedOn(state,o.providerInstanceId).length)
      .sort((a,b) => Number(a.providerInstanceId !== a.driverKind) - Number(b.providerInstanceId !== b.driverKind));
    const own = usable(p,String(t.runtimeMode)) && triedOn(state,instance).length < 3 ? [p] : [];
    const modelCap = /\b(?:model|opus|sonnet|haiku|fable) (?:usage )?(?:limit|cap)\b/i.test(String(error.text));
    let target: Provider | undefined, alternate: string | undefined;
    for (target of modelCap ? [...own,...others] : [...others,...own]) {
      alternate = choose(target,state,target === p ? options : []);
      if (alternate) break;
    }
    if (!target || !alternate) return stop("No compatible alternate on your connected accounts. Wait for reset or choose a model manually.");
    const account = target.providerInstanceId;
    const carried = target === p ? options : carryEffort(target,alternate,options);
    const nextOptions = target === p ? selection.options : !carried.length ? undefined
      : Array.isArray(selection.options) ? carried.map(([id,value]) => ({id,value})) : Object.fromEntries(carried);
    const idle = async (expected:string, on = instance) => {
      const pending = await client.callTool<{requestIds:string[]}>("t3_pending_request",{threadId:id,action:"list"});
      return Array.isArray(pending.requestIds) && !pending.requestIds.length && safe((await read()).raw.thread as Item,expected,on);
    };
    if (!await idle(model) || !connected() || records[key] !== old) return stop("Thread changed. Check the active turn or pending requests.");
    state.tried.push(triedKey(account,alternate));
    records[key] = state;
    persist(); // Claim before either mutation, including across crashes and ambiguous transport errors.
    // T3 answers a change with a sequence number only, so read the settings back.
    await client.callTool<Item>("t3_thread_configure",{threadId:id,
      modelSelection:{instanceId:account,model:alternate,...(nextOptions ? {options:nextOptions} : {})}},30000,false);
    const configured = await client.configureThread(id);
    if (configured.threadId !== id || (configured.modelSelection as Item)?.instanceId !== account ||
        (configured.modelSelection as Item)?.model !== alternate || configured.runtimeMode !== t.runtimeMode ||
        configured.interactionMode !== t.interactionMode || !await idle(alternate,account) || !connected())
      return stop("Model or thread state changed during the switch. Check T3 before resuming.");
    const clientRequestId = createHash("sha256").update(JSON.stringify(["zeus-cap",id,run])).digest("hex");
    const sent = await client.callTool<Item>("t3_thread_send",{threadId:id,message:resume,clientRequestId},30000,false);
    if (sent.threadId !== id || sent.delivery !== "started" || typeof sent.runId !== "string" || sent.runId === run)
      return stop("Could not confirm a new turn. Check T3 for queued or active work before retrying.");
    state.resumed = sent.runId;
    state.notice = "Usage cap on " + model + ". Switched to " + alternate + (target === p ? "" : " on " + accountName(target)) + " and resumed in the same thread.";
    persist();
    return state;
  } catch {
    return stop("Could not verify recovery. Check the selected model and latest turn in T3 before retrying.");
  }
}
