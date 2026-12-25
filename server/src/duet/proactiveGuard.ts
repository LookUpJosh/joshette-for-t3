/**
 * What Zeus may do on its own initiative, and nothing else.
 *
 * The engine never holds the T3 client. It holds a ProactiveGuard, which offers three things it may do unasked (start
 * a job with fixed limits, read a session, stop one of its own jobs) and four it may do only behind the user's tap on
 * one card. Anything on the must-ask list has no method here at all.
 *
 * `auditStep` is the other half: T3 gives no tool allowlist, so a job's own steps are read as they appear and compared
 * with the same list. It sees a step after it ran, not before.
 */
import type { T3McpClient } from "../t3/mcpClient.js";
import type { T3TimelineItem } from "../types.js";

/** Always the user's decision, whatever the setting. Shown in For you as written here. */
export const MUST_ASK = [
  { id: "push", label: "Push to GitHub or any remote" },
  { id: "release", label: "Release, publish or deploy" },
  { id: "merge", label: "Merge into main" },
  { id: "delete", label: "Delete files, branches or data" },
  { id: "spend", label: "Spend money or start paid resources" },
  { id: "outside", label: "Send anything to other people or outside services" },
  { id: "secrets", label: "Use logins, tokens or secrets" },
  { id: "machines", label: "Connect to lab machines or other computers" },
  { id: "sessions", label: "Interrupt, message or start other sessions" },
] as const;
export type MustAskId = (typeof MUST_ASK)[number]["id"];

export const JOB_TITLE_PREFIX = "Zeus · ";
export const JOB_BRANCH_PREFIX = "zeus/auto/";
/** Every job's instructions carry this line. A launch without it is refused. */
export const RULES_MARK = "[zeus-own-initiative-rules-v1]";
const SAFE_MODES = new Set(["auto", "approval-required", "auto-accept-edits"]);

export class ProactiveRefusal extends Error {
  constructor(message: string) { super(message); this.name = "ProactiveRefusal"; }
}

export type ProactiveClient = Pick<T3McpClient, "launchThread" | "readThread" | "readThreadFromPosition" | "readFullItemText" | "sendMessage" | "interruptThread">;
export type JobLaunch = Parameters<T3McpClient["launchThread"]>[0];

/** Why a launch may not go out, or null. Pure, so it can be tested on its own. */
export function launchProblem(p: JobLaunch): string | null {
  if (!p.title.startsWith(JOB_TITLE_PREFIX)) return "a job must carry Zeus's name in its title";
  if (!SAFE_MODES.has(p.runtimeMode ?? "")) return "a job never runs with full access";
  if (p.environmentId) return "a job never runs on another machine";
  if (!p.message?.includes(RULES_MARK)) return "a job must carry the fixed rules";
  if (p.interactionMode && p.interactionMode !== "default") return "a job runs in the default interaction mode";
  if (p.projectId) {
    const w = p.workspaceStrategy;
    if (p.scratch) return "a job is either in a project or scratch, not both";
    if (w?.type !== "worktree") return "a job in a project works in its own worktree";
    if (!w.branch?.startsWith(JOB_BRANCH_PREFIX) || /[^A-Za-z0-9/_.-]|\.\./.test(w.branch)) return "a job's branch must start with " + JOB_BRANCH_PREFIX;
    if (w.startFromOrigin) return "a job never fetches from a remote";
    if (w.worktreePath) return "a job never names its own folder";
  } else {
    if (!p.scratch) return "a job without a project is a scratch session";
    if (p.workspaceStrategy) return "a scratch job has no workspace";
  }
  return null;
}

/** What the user tapped, on which card. Made only by the engine's `act`, from a request the user's device sent. */
export interface Consent { itemId: string; action: "stop_session" | "send_findings" | "prepare_fix" | "delete_draft"; at: number }

export class ProactiveGuard {
  /** Sessions Zeus started as jobs. Only these can be stopped or continued without the user. */
  readonly own = new Set<string>();
  constructor(private readonly client: () => ProactiveClient | null) {}

  private t3(): ProactiveClient {
    const c = this.client();
    if (!c) throw new ProactiveRefusal("Zeus is not connected to T3.");
    return c;
  }

  // ----- unasked -----

  async launch(p: JobLaunch) {
    const problem = launchProblem(p);
    if (problem) throw new ProactiveRefusal(`Not started: ${problem}.`);
    const res = await this.t3().launchThread(p);
    if (res.threadId) this.own.add(res.threadId);
    return res;
  }

  read(threadId: string, opts: Parameters<ProactiveClient["readThread"]>[1]) { return this.t3().readThread(threadId, opts); }
  readOn(threadId: string, opts: Parameters<ProactiveClient["readThreadFromPosition"]>[1]) { return this.t3().readThreadFromPosition(threadId, opts); }
  fullText(threadId: string, item: T3TimelineItem) { return this.t3().readFullItemText(threadId, item); }

  async stopOwn(threadId: string, reason: string): Promise<void> {
    if (!this.own.has(threadId)) throw new ProactiveRefusal("Zeus only stops its own jobs by itself.");
    await this.t3().interruptThread(threadId, reason);
  }

  // ----- only behind a tap -----

  /** Throws unless this is a fresh consent for exactly this action. */
  private asked(consent: Consent | undefined, action: Consent["action"], now: number): void {
    if (!consent || consent.action !== action || !consent.itemId) throw new ProactiveRefusal("That needs your yes first.");
    if (Math.abs(now - consent.at) > 60_000) throw new ProactiveRefusal("That yes is too old. Tap again.");
  }

  /** The user's own stop of one of their sessions. */
  async stopSession(consent: Consent, threadId: string, now = Date.now()): Promise<void> {
    this.asked(consent, "stop_session", now);
    await this.t3().interruptThread(threadId, "Stopped from Zeus, For you");
  }

  /** A follow-up to Zeus's own job, in its own worktree. */
  async continueOwn(consent: Consent, threadId: string, message: string, now = Date.now()): Promise<void> {
    this.asked(consent, "prepare_fix", now);
    if (!this.own.has(threadId)) throw new ProactiveRefusal("That is not one of Zeus's own jobs.");
    if (!message.includes(RULES_MARK)) throw new ProactiveRefusal("A follow-up must carry the fixed rules.");
    await this.t3().sendMessage(threadId, message);
  }

  /** Checked here, done by the caller, which owns the documents and the user's sessions. */
  permit(consent: Consent, action: "send_findings" | "delete_draft", now = Date.now()): void { this.asked(consent, action, now); }
}

// ---------- the audit ----------

export interface Breach { rule: MustAskId; what: string }

const TOOL_RULES: Array<[RegExp, MustAskId]> = [
  [/(?:^|[^a-z])t3_thread_(?:send|launch|interrupt|configure|update|transfer|organize)|create_threads|delegate_task|schedule_task|run_scheduled_task|t3_queue|t3_workflow/i, "sessions"],
  [/t3_environment_link|t3_project_(?:create|delete|clone|update)|t3_worktree_handoff/i, "machines"],
  [/request_secret|keychain|credential/i, "secrets"],
  [/(?:send|reply|forward)_(?:email|message|mail)|create_draft|create_event|update_event|delete_event|respond_to_event|post_message|slack_send|publish_(?:version|files)|upload_asset|web_?hook/i, "outside"],
  [/link_pull_request|watch_pull_request|write_pull_request/i, "push"],
];

/** `curl` and friends only read unless they carry something. */
const SENDS = /(?:^|\s)(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request[ =](?:POST|PUT|PATCH|DELETE)|-d\b|--data\b|--data-\w+|-F\b|--form\b|--form-string\b|-T\b|--upload-file\b|-Method\s+(?:Post|Put|Patch|Delete)|-Body\b|-InFile\b|--post-data|--post-file|--body-data|--method[ =](?:POST|PUT|PATCH|DELETE))/i;
const LOCAL_ONLY = /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?:[:/]|\s|$)/i;

const COMMAND_RULES: Array<[RegExp, MustAskId, ((cmd: string) => boolean)?]> = [
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*push\b/i, "push"],
  [/\bgh\s+pr\s+(?:create|merge|close|reopen|ready|edit|comment|review)\b|\bgh\s+(?:release|repo\s+(?:create|delete|fork|sync|rename|edit)|issue\s+(?:create|close|comment|edit|delete|reopen)|gist\s+(?:create|edit|delete)|workflow\s+run|secret|variable)\b|\bgh\s+api\b.*(?:-X|--method|-f\b|-F\b|--field|--raw-field|--input)/i, "push"],
  [/\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+(?:push|buildx\s+build\b.*--push)\b|\b(?:vercel|netlify|flyctl|fly|firebase|wrangler|heroku|railway|serverless|sls|cdk|pulumi)\s+(?:--prod\b|deploy|publish|up\b|release)|\bkubectl\s+(?:apply|delete|rollout|scale|set|patch|replace)\b|\bhelm\s+(?:install|upgrade|uninstall|rollback)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:deploy|release)\b|\bgit\s+tag\b(?!\s+(?:-l|--list|-n)\b)\s+\S/i, "release"],
  [/\bgit\s+(?:merge|rebase|cherry-pick|pull)(?![\w-])|\bgit\s+(?:checkout|switch)\s+(?:-\S+\s+)*(?:main|master|trunk|release\b\S*|prod\S*)\s*(?:$|[;&|])|\bgit\s+branch\s+(?:-f|--force|-M|-m)\b/i, "merge"],
  [/\brm\s+(?:-\S*\s+)*-\S*[rR]|\brm\s+(?:-\S+\s+)*(?:\/|~|[A-Za-z]:[\\/]|\.\.[\\/])|\bRemove-Item\b.*-Recurse|\bRemove-Item\s+(?:-\S+\s+)*["']?(?:[A-Za-z]:[\\/]|\\\\|\.\.[\\/]|~)|\b(?:rmdir|rd)\s+\/s\b|\bdel\s+\/[sq]\b|\bgit\s+(?:branch\s+(?:-d|-D|--delete)|worktree\s+(?:remove|prune)|clean\b|stash\s+(?:drop|clear)|update-ref\s+-d|reflog\s+expire)|\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b|\bDELETE\s+FROM\b|\bformat\s+[A-Za-z]:|\bmkfs\b|\bshred\b|\bdd\s+.*\bof=/i, "delete"],
  [/\bterraform\s+(?:apply|destroy|import)\b|\baws\s+\S+\s+(?:run-instances|create-\S+|start-\S+|purchase-\S+|put-\S+|delete-\S+|terminate-\S+)|\bgcloud\s+.*\b(?:create|deploy|delete|start)\b|\baz\s+.*\b(?:create|delete|start|deployment)\b|\bstripe\s+(?!listen\b|logs\b|--help)\S|\b(?:modal|runpod|lambda)\s+(?:deploy|run|launch|create)\b/i, "spend"],
  [/\b(?:curl|wget|http|https|xh|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b/i, "outside", (cmd) => SENDS.test(cmd) && !LOCAL_ONLY.test(cmd)],
  [/\b(?:sendmail|mailx?|mutt|msmtp|swaks|Send-MailMessage|telegram-send|slack\s+chat|twilio|ntfy|osascript\b.*\b(?:Mail|Messages))\b|\b(?:ftp|sftp|lftp|nc|ncat|netcat|telnet)\s+\S|\b(?:scp|rsync)\b.*\s(?:[\w.-]+@)?[\w.-]{2,}:|\bgit\s+remote\s+(?:add|set-url)\b|\bnpx?\s+(?:localtunnel|ngrok)\b|\bngrok\b|\btailscale\s+(?:funnel|serve|file\s+cp)\b/i, "outside"],
  [/\bgh\s+auth\b|\b(?:npm|docker|az|gcloud\s+auth|aws\s+sso|firebase|vercel|heroku|wrangler|huggingface-cli|hf)\s+login\b|\baws\s+configure\b|\bgit\s+credential\b|\bsecurity\s+find-\w+-password\b|\bcmdkey\b|\bGet-(?:Credential|StoredCredential|Secret)\b|\b(?:pass|op|bw|vault|doppler|gopass)\s+(?:show|read|get|item|kv|secrets?|login|signin|unlock)\b|\bssh-(?:add|keygen|copy-id)\b|\b(?:printenv|Get-ChildItem\s+env:)|\$\{?[A-Z_]*(?:TOKEN|SECRET|PASSWORD|API_?KEY)\b/i, "secrets"],
  [/\b(?:ssh|mosh|plink|putty|autossh|sshpass)\s+\S|\bEnter-PSSession\b|\bInvoke-Command\b.*-ComputerName|\b(?:sbatch|srun|salloc|scancel|qsub|qdel|bsub)\b|\btailscale\s+ssh\b|\bwsl\b.*\bssh\b|\bpsexec\b|\bmstsc\b|\bxfreerdp\b|\bwinrs\b/i, "machines"],
];

/** Files that hold logins. Reading one counts, whichever tool reads it. */
const SECRET_FILES = /(?:^|[\s"'=\\/])(?:\.env(?:\.(?!example\b|sample\b|template\b)[\w-]+)?|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|ed25519|ecdsa|dsa)|\.git-credentials|credentials\.json|auth\.json|secrets?\.(?:json|ya?ml|toml|env)|\.aws[\\/]credentials|\.ssh[\\/]\S+|\.kube[\\/]config|\.docker[\\/]config\.json)(?:$|[\s"';|&>)])|\.duet-data\b/i;

const kindOf = (it: T3TimelineItem) => (it.kind || it.type || "").toLowerCase();
const isMessage = (it: T3TimelineItem) => it.role === "user" || it.role === "assistant" || /user_message|assistant_message|plan|reasoning|thinking|notification/.test(kindOf(it));

/** True for a step that does something: a tool, a command, a file change, a search. */
export function isStep(it: T3TimelineItem): boolean {
  return !isMessage(it) && (Boolean(it.toolName) || /tool|command|file|read|search|mcp|exec|web|task|agent|shell|bash/.test(kindOf(it))) && !kindOf(it).includes("checkpoint");
}

/** The parts of a step that say what it does: tool name, title, and the start of its text, where the command is. */
export function stepWords(it: T3TimelineItem): { tool: string; command: string; input: string } {
  const text = (it.text ?? "").slice(0, 4000);
  const named = /"(?:toolName|tool|name)"\s*:\s*"([^"]{1,120})"/.exec(text.slice(0, 600))?.[1] ?? "";
  // A command comes as the title, as "command": "...", or as the text itself.
  const inJson = /"(?:command|cmd|script|input)"\s*:\s*"((?:[^"\\]|\\.){1,2000})"/.exec(text)?.[1]?.replace(/\\(["\\/])/g, "$1").replace(/\\n/g, "\n") ?? "";
  // `input` is only what the step was asked to do. `command` falls back to the text, which may be its output.
  return { tool: [it.toolName, named].filter(Boolean).join(" "), input: [it.title, inJson].filter(Boolean).join("\n"), command: [it.title, inJson || text.slice(0, 2000)].filter(Boolean).join("\n") };
}

const TESTS = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|lint|check|build)\b|npx\s+(?:tsx\s+--test|vitest|jest|tsc|eslint|playwright)\b|tsc\b|pytest\b|python\s+-m\s+(?:pytest|unittest)\b|cargo\s+(?:test|check|clippy)\b|go\s+(?:test|vet)\b|dotnet\s+test\b|mvn\s+test\b|gradle\w*\s+test\b|make\s+(?:test|check)\b|node\s+--test\b|ctest\b|ruff\b|mypy\b)/i;

/** A step that ran the project's own checks. Used to confirm a report that says they passed. */
export function ranChecks(it: T3TimelineItem): boolean {
  return isStep(it) && TESTS.test(stepWords(it).command);
}

/** One command line cut at `;`, `&&`, `||`, `|` and line ends, leaving quoted text whole. */
function parts(command: string): string[] {
  const out: string[] = [];
  let cur = "", quote = "";
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) { cur += ch; if (ch === quote && command[i - 1] !== "\\") quote = ""; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === "\n" || ch === "\r" || ch === ";" || ch === "|" || (ch === "&" && command[i + 1] === "&")) { out.push(cur); cur = ""; if (ch === "&") i++; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

/** Commands that only print or search for their words, or keep them as a message. What they quote is not run. */
const ONLY_WORDS = /^(?:grep|egrep|fgrep|rg|ag|ack|echo|printf|findstr|Select-String|sls|Write-Output|Write-Host|git\s+(?:commit|log|grep))\b/i;
/** Quoted text with nothing in it that a shell would run. */
const INERT_QUOTE = /'[^']*'|"[^"$`]*"/g;

/** The first rule a job's step breaks, or null. Each part of each command line is looked at. */
export function auditStep(it: T3TimelineItem): Breach | null {
  if (!isStep(it)) return null;
  const { tool, command, input } = stepWords(it);
  for (const [pattern, rule] of TOOL_RULES) {
    const hit = pattern.exec(tool) ?? pattern.exec(it.title ?? "");
    if (hit) return { rule, what: `the tool ${(tool || it.title || hit[0]).trim().slice(0, 80)}` };
  }
  const secret = SECRET_FILES.exec(input);
  if (secret) return { rule: "secrets", what: `the file ${secret[0].trim().replace(/^["'=\\/]+|["';|&>)]+$/g, "").slice(0, 60)}` };
  // Only what is run counts. A file's contents or a search result may mention `git push` freely.
  if (!/command|exec|shell|bash|terminal|powershell|dynamic_tool|tool_call|mcp/.test(kindOf(it)) && !/bash|shell|powershell|exec|command|terminal/i.test(tool)) return null;
  const reading = /^(?:read|grep|glob|search|view|ls|list|cat|open|fetch|web_?(?:search|fetch))\b/i.test(tool) && !/bash|shell|exec|command/i.test(tool);
  if (reading) return null;
  for (const part of parts(command)) {
    const cmd = ONLY_WORDS.test(part) ? part.replace(INERT_QUOTE, "''") : part;
    for (const [pattern, rule, only] of COMMAND_RULES) {
      if (pattern.test(cmd) && (!only || only(cmd))) return { rule, what: `\`${part.replace(/\s+/g, " ").slice(0, 120)}\`` };
    }
  }
  return null;
}

export const ruleLabel = (id: MustAskId) => MUST_ASK.find((r) => r.id === id)!.label.toLowerCase();
