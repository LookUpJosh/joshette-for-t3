/**
 * Shadow test of a faster call reply. A call runs exactly as before. Beside it, the phone tells Zeus what it has heard
 * at each pause, and Zeus asks Claude directly (not through T3) whether the user sounds finished and what it would
 * say. Nothing here is spoken, shown or sent to T3: timings go to the voice log, the words to `voice-shadow.log`.
 * Off unless `settings.voiceShadow` is on. See docs/voice-shadow.md.
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SHADOW_DEFAULT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-6"];
/** A reply that has not started a sentence by now is of no use to a call. */
const ASK_LIMIT_MS = 8000;
/** After the first sentence, how long the rest of the reply may take before it is cut. It is only kept for reading. */
const REST_LIMIT_MS = 4000;
/** A waiting process that no call used. */
const IDLE_LIMIT_MS = 180_000;
const MAX_AT_ONCE = 2;

/** Goes before the briefing the real call brain gets, and overrides the parts of it that need tools. */
export const SHADOW_HEADER = [
  "[SHADOW TEST: READ THIS FIRST]",
  "You are a fast stand-in for Zeus's call brain, run only to test speed. Nothing you write is spoken or shown to the user.",
  "Below is the briefing the real call brain gets. Keep its persona and its way of speaking, with these differences:",
  "- You have no tools here. You cannot look anything up, read or start sessions, or change anything. Never say you did.",
  "- Ignore every instruction below about tools, lookups and blocks (duet-loop, duet-detail, duet-reply, duet-react).",
  "The caller's words come from phone dictation, up to a short pause: ignore odd punctuation and misheard words.",
  "Every reply has exactly this form:",
  "First line: DONE if the caller's words so far can stand as a complete turn (a question, a request, an answer, an opinion or a remark, however informal), or WAIT if they stop in the middle of a clause or end on a word that promises more (and, so, but, because, like, um, or, the, to, is).",
  "Then, whichever you chose, what you would say aloud if the caller says no more: one or two short sentences, the first under ten words.",
  "If a proper answer needs a tool, fresh information or an action, begin the spoken part with HANDOFF: and then the few words you would say while passing it to the full brain, like \"Let me check that.\"",
].join("\n");

export interface ShadowReply {
  model: string;
  /** Does the user sound finished? null when the reply could not be read. */
  verdict: "done" | "wait" | null;
  /** The first sentence it would say. */
  sentence: string;
  /** Everything it would say, kept for reading afterwards. */
  text: string;
  /** It would pass this to the full brain. */
  handoff: boolean;
  /** From asking to the verdict, and to the end of the first sentence. */
  verdictMs: number | null;
  sentenceMs: number | null;
  error?: string;
}

/** What the model wrote, taken apart. Works on a reply that is still being written. */
export function parseShadowReply(raw: string, whole = false): { verdict: "done" | "wait" | null; spoken: string; handoff: boolean; sentence: string | null } {
  const text = raw.replace(/\r/g, "");
  const first = /^\s*(DONE|WAIT)\b/i.exec(text);
  const verdict = first ? (first[1].toLowerCase() as "done" | "wait") : null;
  let spoken = (first ? text.slice(first[0].length) : text).replace(/^[\s:.,-]+/, "");
  const handoff = /^HANDOFF\s*:/i.test(spoken);
  if (handoff) spoken = spoken.replace(/^HANDOFF\s*:\s*/i, "");
  // "3.5" and "e.g." are not ends: an end is followed by a space, or by nothing once the reply is whole.
  const end = /[.!?]["')\]]?(?=\s)/.exec(spoken);
  const sentence = end ? spoken.slice(0, end.index + end[0].length).trim() : whole && spoken.trim() ? spoken.trim() : null;
  return { verdict, spoken: spoken.trim(), handoff, sentence };
}

export interface ShadowConfig { bin: string; home?: string; models: string[] }
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9.[\]-]{2,60}$/;

/** `voice-shadow.json` in the data folder: {"claudeBin","claudeHome","models"}. All optional. */
export function loadShadowConfig(dataDir: string, env: NodeJS.ProcessEnv = process.env): ShadowConfig {
  let file: Record<string, unknown> = {};
  try { file = JSON.parse(fs.readFileSync(path.join(dataDir, "voice-shadow.json"), "utf8")) as Record<string, unknown>; } catch { /* none, or unreadable: defaults */ }
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const models = Array.isArray(file.models) ? file.models.filter((m): m is string => typeof m === "string" && MODEL_NAME.test(m)).slice(0, 2) : [];
  return {
    bin: text(file.claudeBin) ?? text(env.ZEUS_SHADOW_CLAUDE) ?? "claude",
    home: text(file.claudeHome) ?? text(env.ZEUS_SHADOW_CLAUDE_HOME),
    models: models.length ? models : SHADOW_DEFAULT_MODELS,
  };
}

/** `file` is the briefing it was started with: a process holding an older or another channel's briefing is not used. */
interface Waiting { child: ChildProcess; model: string; file: string; bornAt: number; dead: boolean }
type Spawn = typeof nodeSpawn;

export class ShadowRunner {
  private waiting = new Map<string, Waiting>();
  private running = new Set<ChildProcess>();
  private asking = 0;
  private reaper: NodeJS.Timeout | null = null;
  private promptFile = "";
  /** Stopped for good: a warm-up that was already on its way must not start anything. */
  private stopped = false;

  constructor(private dataDir: string, private opts: { spawn?: Spawn; config?: () => ShadowConfig; cwd?: string } = {}) {}

  private config(): ShadowConfig { return this.opts.config ? this.opts.config() : loadShadowConfig(this.dataDir); }

  /** The briefing goes to the CLI as a file: it is far longer than a command line may be. */
  private filePrompt(system: string): string {
    const dir = path.join(this.dataDir, "voice-shadow");
    const file = path.join(dir, `system-${crypto.createHash("sha1").update(system).digest("hex").slice(0, 16)}.txt`);
    if (file === this.promptFile && fs.existsSync(file)) return file;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(file)) fs.writeFileSync(file, system, { mode: 0o600 });
    for (const name of fs.readdirSync(dir)) {
      const other = path.join(dir, name);
      // A waiting process may still be about to read the one before.
      if (other !== file && /^system-[0-9a-f]+\.txt$/.test(name) && Date.now() - fs.statSync(other).mtimeMs > 600_000) fs.rmSync(other, { force: true });
    }
    return (this.promptFile = file);
  }

  private start(model: string, file: string, cfg: ShadowConfig): Waiting {
    const child = (this.opts.spawn ?? nodeSpawn)(cfg.bin, [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
      "--model", model, "--system-prompt-file", file, "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
    ], {
      // Away from this repo, so its CLAUDE.md is not read in.
      cwd: this.opts.cwd ?? os.tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      env: { ...process.env, ...(cfg.home ? { CLAUDE_CONFIG_DIR: cfg.home } : {}) },
    });
    const w: Waiting = { child, model, file, bornAt: Date.now(), dead: false };
    const gone = () => { w.dead = true; this.running.delete(child); if (this.waiting.get(model) === w) this.waiting.delete(model); };
    child.once("error", gone);
    child.once("close", gone);
    // A closed pipe must not take the server down.
    child.stdin?.on("error", () => {});
    return w;
  }

  private watch(): void {
    if (this.reaper) return;
    this.reaper = setInterval(() => {
      for (const [model, w] of this.waiting) if (Date.now() - w.bornAt > IDLE_LIMIT_MS) { this.waiting.delete(model); kill(w.child); }
      if (!this.waiting.size && this.reaper) { clearInterval(this.reaper); this.reaper = null; }
    }, 30_000);
    this.reaper.unref();
  }

  /** One waiting process per model, so a question does not pay for the start (about 0.4 s). */
  warm(system: string): void {
    if (this.stopped) return;
    try {
      const cfg = this.config(), file = this.filePrompt(system);
      for (const model of cfg.models) {
        const have = this.waiting.get(model);
        if (have && !have.dead && have.file === file) continue;
        if (have) kill(have.child);
        this.waiting.set(model, this.start(model, file, cfg));
      }
      this.watch();
    } catch (err) {
      console.warn("[Zeus] Shadow voice could not get ready:", err instanceof Error ? err.message : err);
    }
  }

  /**
   * Asks every model. `first` settles once each has a first sentence, failed, or ran out of time; `whole` once each
   * reply is finished. A dropped question (`signal`) stops its processes. Times count from `from`, the moment the
   * question reached Zeus, so starting a process that was not waiting is part of them.
   */
  ask(system: string, said: string, signal?: AbortSignal, from = performance.now()): { first: Promise<ShadowReply[]>; whole: Promise<ShadowReply[]> } | null {
    if (this.stopped || this.asking >= MAX_AT_ONCE) return null;
    const cfg = this.config();
    let file: string;
    try { file = this.filePrompt(system); } catch (err) {
      const failed = Promise.resolve(cfg.models.map((model) => blank(model, err instanceof Error ? err.message : "could not write the briefing")));
      return { first: failed, whole: failed };
    }
    let runs: Array<{ first: Promise<ShadowReply>; whole: Promise<ShadowReply> }>;
    try {
      runs = cfg.models.map((model) => {
        const had = this.waiting.get(model);
        if (had) this.waiting.delete(model);
        const fits = had && !had.dead && had.file === file ? had : null;
        if (had && !fits) kill(had.child);
        return this.run(fits ?? this.start(model, file, cfg), said, signal, from);
      });
    } catch (err) {
      const failed = Promise.resolve(cfg.models.map((model) => blank(model, err instanceof Error ? err.message : "could not start")));
      return { first: failed, whole: failed };
    }
    this.asking += 1;
    // The next question finds a process waiting again, with the briefing as it is now.
    setImmediate(() => this.warm(system));
    const whole = Promise.all(runs.map((r) => r.whole));
    void whole.finally(() => { this.asking -= 1; });
    return { first: Promise.all(runs.map((r) => r.first)), whole };
  }

  private run(w: Waiting, said: string, signal: AbortSignal | undefined, askedAt: number): { first: Promise<ShadowReply>; whole: Promise<ShadowReply> } {
    const { child, model } = w;
    this.running.add(child);
    const reply = blank(model);
    let raw = "", buf = "", errText = "", settled = false;
    let gotFirst!: (r: ShadowReply) => void, gotWhole!: (r: ShadowReply) => void;
    const first = new Promise<ShadowReply>((r) => (gotFirst = r)), whole = new Promise<ShadowReply>((r) => (gotWhole = r));
    const read = (done: boolean) => {
      const p = parseShadowReply(raw, done);
      if (p.verdict && reply.verdictMs === null) { reply.verdict = p.verdict; reply.verdictMs = Math.round(performance.now() - askedAt); }
      reply.handoff = p.handoff;
      reply.text = p.spoken;
      if (p.sentence && reply.sentenceMs === null) { reply.sentence = p.sentence; reply.sentenceMs = Math.round(performance.now() - askedAt); gotFirst({ ...reply }); clearTimeout(restTimer); restTimer = setTimeout(() => finish(), REST_LIMIT_MS); }
    };
    const finish = (error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(askTimer); clearTimeout(restTimer);
      signal?.removeEventListener("abort", dropped);
      if (!error) read(true);
      if (reply.sentenceMs === null) reply.error = error ?? "an empty reply";
      gotFirst({ ...reply });
      gotWhole({ ...reply });
      this.running.delete(child);
      kill(child);
    };
    const dropped = () => finish("dropped");
    const askTimer = setTimeout(() => { if (reply.sentenceMs === null) finish("no reply in time"); }, ASK_LIMIT_MS);
    let restTimer = setTimeout(() => finish(reply.sentenceMs === null ? "no reply in time" : undefined), ASK_LIMIT_MS + REST_LIMIT_MS);
    if (signal?.aborted) { dropped(); return { first, whole }; }
    signal?.addEventListener("abort", dropped, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev: { type?: string; is_error?: boolean; result?: unknown; event?: { type?: string; delta?: { type?: string; text?: string } } };
        try { ev = JSON.parse(line) as typeof ev; } catch { continue; }
        if (ev.type === "stream_event" && ev.event?.delta?.type === "text_delta" && typeof ev.event.delta.text === "string") {
          raw += ev.event.delta.text;
          read(false);
        } else if (ev.type === "result") {
          // Without partial messages the whole reply arrives here.
          if (!raw && typeof ev.result === "string" && !ev.is_error) raw = ev.result;
          finish(ev.is_error ? String(ev.result ?? "the model refused").slice(0, 160) : undefined);
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => { if (errText.length < 400) errText += chunk.toString("utf8"); });
    child.once("error", (err) => finish(/ENOENT/.test(String(err)) ? "the claude command was not found" : String(err).slice(0, 160)));
    child.once("close", () => finish(raw ? undefined : (errText.trim().split("\n").pop() ?? "").slice(0, 160) || "ended without a reply"));
    if (w.dead) finish("the claude command could not start");
    else child.stdin?.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: said }] } }) + "\n");
    return { first, whole };
  }

  /** The switch went off, or Zeus is closing. A runner that was stopped stays stopped; turning the switch on makes a new one. */
  stop(): void {
    this.stopped = true;
    for (const w of this.waiting.values()) kill(w.child);
    for (const child of this.running) kill(child);
    this.waiting.clear();
    this.running.clear();
    if (this.reaper) { clearInterval(this.reaper); this.reaper = null; }
  }
}

const blank = (model: string, error?: string): ShadowReply =>
  ({ model, verdict: null, sentence: "", text: "", handoff: false, verdictMs: null, sentenceMs: null, ...(error ? { error } : {}) });

function kill(child: ChildProcess): void {
  try { child.stdin?.end(); } catch { /* already closed */ }
  try { if (child.exitCode === null) child.kill(); } catch { /* already gone */ }
}

/** One line per question in `voice-shadow.log`. This file holds speech, unlike the voice log: it never leaves the data folder. */
export function logShadow(dataDir: string, entry: Record<string, unknown>): void {
  const file = path.join(dataDir, "voice-shadow.log");
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2_000_000) fs.renameSync(file, file + ".old");
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
  } catch (err) {
    console.warn("[Zeus] Could not write the shadow log:", err instanceof Error ? err.message : err);
  }
}
