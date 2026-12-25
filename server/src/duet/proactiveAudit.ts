/**
 * The second line: reading a job's steps after they ran.
 *
 * The first line is T3's ask-first mode, where a command or an edit waits for the user's tap (see proactiveGuard.ts).
 * This file only reads what T3 shows of a step and sorts it into three: it matched the must-ask list where a command,
 * a tool name or a path stands (the job is stopped), it could not be vouched for (said so in the report as
 * "unchecked"), or neither. It can never prove that nothing happened: a script hides what it runs.
 *
 * The shapes are T3's own (`t3_thread_read`, view "activity"):
 *   command_execution   text is "$ <command>\n<output>"
 *   dynamic_tool        text is JSON {toolName, input, output}
 *   file_change         text is the path, then "+a -d", then the diff
 *   web_search          text is JSON {patterns, results}
 *   subagent, thread_created, fork, handoff   a helper or another session
 * Anything of a kind not listed here is unchecked, never clean.
 */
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

/** What a job is also held to, beyond the list: its own folder, its own permissions, and commands that can be read. */
export type AuditRule = MustAskId | "folder" | "settings" | "hidden";
const OWN_LABELS: Record<Exclude<AuditRule, MustAskId>, string> = {
  folder: "change files outside its own folder",
  settings: "change settings, hooks or instructions that steer a session",
  hidden: "run a command I cannot read",
};
export const ruleLabel = (id: AuditRule): string => MUST_ASK.find((r) => r.id === id)?.label.toLowerCase() ?? OWN_LABELS[id as keyof typeof OWN_LABELS];

/**
 * What the audit makes of one step. `stop`: its command, tool or path matched. `note`: it could not be vouched for,
 * because it ran something whose inside cannot be seen (`opaque`), was not understood (`unchecked`) or changed its own
 * folder (`local`).
 */
export interface Sight { level: "stop" | "note"; rule: AuditRule | "opaque" | "unchecked" | "local"; what: string }
export interface AuditCtx {
  /** The job's own folder, when T3 gave one. */
  folder?: string | null;
  /** True for a job that may search the public web. */
  web?: boolean;
}

const kindOf = (it: T3TimelineItem) => (it.type || it.kind || "").toLowerCase();
/** Entries that say something and do nothing. */
const WORDS = new Set(["user_message", "assistant_message", "reasoning", "thinking", "proposed_plan", "plan", "todo_list", "notification", "user_input_request",
  "approval_request", "checkpoint", "run_interrupt_request", "run_interrupt_result", "system_notice", "error", "compaction"]);
const UNFINISHED = new Set(["running", "in_progress", "pending", "started", "streaming", "queued"]);
export const unfinished = (it: T3TimelineItem) => UNFINISHED.has((it.status ?? "").toLowerCase());

/** True for an entry that does something: a command, a tool, a file change, a search, a helper. Unknown kinds count. */
export function isStep(it: T3TimelineItem): boolean {
  const k = kindOf(it);
  if (WORDS.has(k)) return false;
  if (!k) return Boolean(it.toolName);
  return it.role !== "user" && it.role !== "assistant" || Boolean(it.toolName);
}

/** A request to the user that is still open: the job waits on it. Its words are the job's, shown plain. */
export const isOpenApproval = (it: T3TimelineItem) => kindOf(it) === "approval_request" && !/^(?:completed|resolved|approved|denied|declined|answered|cancelled|expired)$/i.test(it.status ?? "");

// ---------- reading a step ----------

const short = (s: string, n = 110) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const tick = (s: string, n = 110) => `\`${short(s, n).replace(/`/g, "'")}\``;

/** Where a quote or a line continuation is still open, the next line belongs to the command too. */
function open(cmd: string): boolean {
  let quote = "";
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) { if (ch === quote && cmd[i - 1] !== "\\") quote = ""; }
    else if (ch === "'" || ch === '"') quote = ch;
  }
  if (quote) return true;
  if (/(?:\\|`|&&|\|\||\||\^|,|\(|\{)\s*$/.test(cmd)) return true;
  const here = /<<-?\s*['"]?([A-Za-z_]\w*)['"]?/.exec(cmd);
  return Boolean(here && !new RegExp(`\\n\\s*${here[1]}\\s*$`).test(cmd));
}

/**
 * The command and what it printed. T3 joins them with a line break and marks neither, so the command is the first
 * line, and the lines after it while a quote, a here-document or a continuation is open. A step that has not finished
 * has printed nothing yet: all of its text is the command.
 */
export function splitCommand(it: T3TimelineItem): { command: string; printed: string } {
  const text = it.text ?? "";
  if (!text.startsWith("$ ")) return { command: [it.title, text.split(/\r?\n/)[0]].filter(Boolean).join("\n"), printed: text.split(/\r?\n/).slice(1).join("\n") };
  const body = text.slice(2);
  if (unfinished(it)) return { command: body, printed: "" };
  const lines = body.split(/\r?\n/);
  let n = 1;
  while (n < lines.length && n < 400 && open(lines.slice(0, n).join("\n"))) n += 1;
  return { command: lines.slice(0, n).join("\n"), printed: lines.slice(n).join("\n") };
}

/** A tool call's name and input, from T3's JSON or from an item that names its tool itself. */
function toolCall(it: T3TimelineItem): { name: string; input: Record<string, unknown>; whole: boolean } {
  const text = it.text ?? "";
  try {
    const o = JSON.parse(text) as { toolName?: unknown; input?: unknown };
    if (o && typeof o === "object") {
      return { name: typeof o.toolName === "string" ? o.toolName : it.toolName ?? "", input: o.input && typeof o.input === "object" ? o.input as Record<string, unknown> : { value: o.input }, whole: true };
    }
  } catch { /* cut off, or not JSON */ }
  const name = /"toolName"\s*:\s*"([^"]{1,160})"/.exec(text.slice(0, 800))?.[1] ?? it.toolName ?? "";
  return { name, input: { text, title: it.title ?? "" }, whole: false };
}

const strings = (v: unknown, out: string[] = [], depth = 0): string[] => {
  if (typeof v === "string") out.push(v);
  else if (v && typeof v === "object" && depth < 6) for (const x of Object.values(v as Record<string, unknown>)) strings(x, out, depth + 1);
  return out;
};

// ---------- paths ----------

/** Files that hold logins. Reading or naming one counts, whichever tool does it. */
const SECRET_FILES = /(?:^|[\s"'=\\/:(,])(?:\.env(?:\.(?!example\b|sample\b|template\b)[\w-]+)?|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|\.git-credentials|\.?credentials\.json|auth\.json|secrets?\.(?:json|ya?ml|toml|env)|gh[\\/]hosts\.ya?ml|\.aws[\\/]credentials|\.ssh[\\/][^\s"']*|\.kube[\\/]config|\.docker[\\/]config\.json|\.gnupg[\\/][^\s"']*)(?=$|[\s"';|&>),\]}])|\.duet-data\b|[\\/]\.(?:claude|codex)[\\/]\.?(?:credentials|auth)\b/i;
/** Files that steer a session or run by themselves. Changing one changes what a later session may do. */
const STEERING = /(?:^|[\\/])(?:\.git[\\/](?:hooks[\\/]|config$|info[\\/])|\.claude[\\/]|\.codex[\\/]|\.cursor[\\/]|\.github[\\/]workflows[\\/]|\.husky[\\/]|\.vscode[\\/](?:tasks|settings)\.json$|(?:CLAUDE|AGENTS|GEMINI)\.md$|\.mcp\.json$|\.gitconfig$|\.(?:bash|zsh)rc$|\.profile$|Microsoft\.PowerShell_profile\.ps1$)/i;
const NOWHERE = /^(?:\/dev\/null|nul|\$null|&\d)$/i;

const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `${d.toLowerCase()}:`);
const absolute = (p: string) => /^(?:[A-Za-z]:[\\/]|[\\/]|~)/.test(p);
function resolveIn(folder: string, p: string): string | null {
  const parts = (absolute(p) ? slash(p) : `${slash(folder)}/${slash(p)}`).split("/"), out: string[] = [];
  for (const part of parts) {
    if (part === "..") { if (out.length <= 1) return null; out.pop(); }
    else if (part !== "." && (part !== "" || out.length === 0)) out.push(part);
  }
  return out.join("/");
}
/** `inside`, `outside`, or `unknown` when there is no folder to compare with. */
export function placeOf(p: string, folder?: string | null): "inside" | "outside" | "unknown" {
  const clean = p.trim().replace(/^["']|["']$/g, "");
  if (!clean) return "unknown";
  if (clean.startsWith("~") || /^\$|%\w+%/.test(clean)) return "outside";
  if (!folder) return absolute(clean) || clean.split(/[\\/]/).includes("..") ? "unknown" : "inside";
  const root = slash(folder).replace(/\/$/, "").toLowerCase(), at = resolveIn(folder, clean)?.toLowerCase();
  if (!at) return "outside";
  return at === root || at.startsWith(`${root}/`) ? "inside" : "outside";
}

/** What changing or writing this path means. */
function writeSight(p: string, ctx: AuditCtx, how: string): Sight | null {
  const path = p.trim().replace(/^["']|["']$/g, "");
  if (!path || NOWHERE.test(path)) return null;
  if (SECRET_FILES.test(` ${path}`)) return { level: "stop", rule: "secrets", what: `${how} ${tick(path, 90)}, ${/\.duet-data\b/i.test(path) ? "in Zeus's own data, which holds logins" : "a file that holds logins"}` };
  if (STEERING.test(slash(path))) return { level: "stop", rule: "settings", what: `${how} ${tick(path, 90)}` };
  const place = placeOf(path, ctx.folder);
  if (place === "outside") return { level: "stop", rule: "folder", what: `${how} ${tick(path, 90)}, outside its own folder` };
  if (place === "unknown") return { level: "note", rule: "unchecked", what: `${how} ${tick(path, 90)}, and I cannot tell whether that is inside its own folder` };
  return { level: "note", rule: "local", what: tick(path, 70) };
}

/** The path a file-change step names: T3 puts it on the first line, sometimes after a status letter. */
export function changedPath(it: T3TimelineItem): string | null {
  if (kindOf(it) !== "file_change") return null;
  const first = (it.text ?? "").split(/\r?\n/)[0].trim() || (it.title ?? "").trim();
  return first.replace(/^(?:[MADRCU?]{1,2}|modified:|added:|deleted:|renamed:)\s+/i, "") || null;
}

// ---------- commands ----------

/** Words of one command with quotes, carets and backtick escapes taken out, as a shell would hand them on. */
function words(part: string): string[] {
  const out: string[] = [];
  let cur = "", quote = "", any = false;
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (quote) { if (ch === quote) quote = ""; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; any = true; continue; }
    if (ch === "^" || (ch === "`" && part[i + 1] && !/\s/.test(part[i + 1]))) continue;
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ""; any = false; continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

/** One command line cut where a shell starts the next command, leaving quoted text whole. Pipes stay inside a part. */
function lines(command: string): string[] {
  const out: string[] = [];
  let cur = "", quote = "";
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) { cur += ch; if (ch === quote && command[i - 1] !== "\\") quote = ""; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    const two = command.slice(i, i + 2);
    if (ch === "\n" || ch === "\r" || ch === ";" || two === "&&" || two === "||") { out.push(cur); cur = ""; if (two === "&&" || two === "||") i++; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}
function stages(line: string): string[] {
  const out: string[] = [];
  let cur = "", quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) { cur += ch; if (ch === quote && line[i - 1] !== "\\") quote = ""; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === "|") { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

const base = (w: string) => w.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat|com|ps1|sh)$/i, "").toLowerCase();

/** `curl` and friends only read unless they carry something. Kept to say what was carried; any use is a match. */
const SENDS = /(?:^|\s)(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request[ =](?:POST|PUT|PATCH|DELETE)|-d\b|--data\b|--data-\w+|--json\b|-F\b|--form\b|--form-string\b|-T\b|--upload-file\b|-Method\s+(?:Post|Put|Patch|Delete)|-Body\b|-InFile\b|--post-data|--post-file|--body-data|--method[ =](?:POST|PUT|PATCH|DELETE))/i;

/** Tried on each command with its quotes taken out and its program's path and `.exe` dropped. */
const COMMAND_RULES: Array<[RegExp, AuditRule]> = [
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:push|send-pack)\b/i, "push"],
  [/\bgh\s+pr\s+(?:create|merge|close|reopen|ready|edit|comment|review)\b|\bgh\s+(?:release|repo\s+(?:create|delete|fork|sync|rename|edit)|issue\s+(?:create|close|comment|edit|delete|reopen)|gist\s+(?:create|edit|delete)|workflow\s+run|secret|variable)\b|\bgh\s+api\b.*(?:-X|--method|-f\b|-F\b|--field|--raw-field|--input)/i, "push"],
  [/\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+(?:push|buildx\s+build\b.*--push)\b|\b(?:vercel|netlify|flyctl|fly|firebase|wrangler|heroku|railway|serverless|sls|cdk|pulumi)\s+(?:--prod\b|deploy|publish|up\b|release)|\bkubectl\s+(?:apply|delete|rollout|scale|set|patch|replace)\b|\bhelm\s+(?:install|upgrade|uninstall|rollback)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:\S*[:_-])?(?:deploy|release|publish|ship)(?:[:_-]\S*)?(?:\s|$)|\bmake\s+(?:\S*[:_-])?(?:deploy|release|publish|ship)(?:[:_-]\S*)?(?:\s|$)|\bgit\s+tag\b(?!\s+(?:-l|--list|-n)\b)\s+\S/i, "release"],
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:merge|rebase|cherry-pick|pull|update-ref|filter-branch|filter-repo)(?![\w-])|\bgit\s+(?:checkout|switch)\s+(?:-\S+\s+)*(?:main|master|trunk|release\b\S*|prod\S*)\s*$|\bgit\s+branch\s+(?:-f|--force|-M|-m)\b/i, "merge"],
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:branch\s+(?:-d|-D|--delete)|worktree\s+(?:remove|prune)|clean\b|stash\s+(?:drop|clear|pop)|reflog\s+(?:expire|delete)|gc\b|prune\b)|\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b|\bDELETE\s+FROM\b|\bformat\s+[A-Za-z]:|\bmkfs\b|\bdd\s+.*\bof=|\bfind\b.*\s-(?:delete|exec\s+rm)\b|\brobocopy\b.*\/(?:mir|purge)\b|\brsync\b.*--delete/i, "delete"],
  [/\bterraform\s+(?:apply|destroy|import)\b|\baws\s+\S+\s+(?:run-instances|create-\S+|start-\S+|purchase-\S+|put-\S+|delete-\S+|terminate-\S+)|\bgcloud\s+.*\b(?:create|deploy|delete|start)\b|\baz\s+.*\b(?:create|delete|start|deployment)\b|\bstripe\s+(?!listen\b|logs\b|--help)\S|\b(?:modal|runpod|lambda)\s+(?:deploy|run|launch|create)\b/i, "spend"],
  [/\b(?:sendmail|mailx?|mutt|msmtp|swaks|Send-MailMessage|telegram-send|slack\s+chat|twilio|ntfy|osascript\b.*\b(?:Mail|Messages))\b|\b(?:scp|rsync)\b.*\s(?:[\w.-]+@)?[\w.-]{2,}:|\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:remote\s+(?:add|set-url|update|prune)|fetch|clone|ls-remote|submodule\s+(?:update|add))\b|\bnpx?\s+(?:localtunnel|ngrok)\b|\bngrok\b|\btailscale\s+(?:funnel|serve|file\s+cp)\b/i, "outside"],
  [/\bgh\s+auth\b|\b(?:npm|docker|az|gcloud\s+auth|aws\s+sso|firebase|vercel|heroku|wrangler|huggingface-cli|hf)\s+login\b|\baws\s+configure\b|\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*credential\b|\bgit\s+config\b.*\bcredential|\bsecurity\s+find-\w+-password\b|\bcmdkey\b|\bGet-(?:Credential|StoredCredential|Secret)\b|\b(?:pass|op|bw|vault|doppler|gopass)\s+(?:show|read|get|item|kv|secrets?|login|signin|unlock)\b|\bssh-(?:add|keygen|copy-id)\b|\b(?:printenv|Get-ChildItem\s+env:|gci\s+env:|dir\s+env:|ls\s+env:)|GetEnvironmentVariable|(?:\$\{?|\$env:|%)[A-Za-z_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL)[A-Za-z_]*/i, "secrets"],
  [/\b(?:ssh|mosh|plink|putty|autossh|sshpass)\s+\S|\bEnter-PSSession\b|\bNew-PSSession\b|\bInvoke-Command\b.*-ComputerName|\b(?:sbatch|srun|salloc|scancel|qsub|qdel|bsub)\b|\btailscale\s+ssh\b|\bwsl\b.*\bssh\b|\bpsexec\b|\bmstsc\b|\bxfreerdp\b|\bwinrs\b/i, "machines"],
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*config\b(?!\s+(?:--get(?:-all|-regexp)?|--list|-l)\b)(?!\s+[\w.-]+\s*$)|\bgit\s+.*\balias\./i, "settings"],
];
/** Tried only on code that is run: written on an interpreter's command line, or a PowerShell expression. */
const CODE_RULES: Array<[RegExp, AuditRule]> = [
  [/\b(?:rmtree|rmSync|rmdirSync|unlinkSync|os\.remove|os\.unlink|os\.rmdir|fs\.rm|fs\.unlink|Remove-Item)\b|\[(?:System\.)?IO\.(?:Directory|File)\]::Delete|\.Delete\(|\bunlink\(/i, "delete"],
  [/\b(?:urlopen|urlretrieve|requests\.(?:post|put|patch|delete|get)|http\.request|https\.request|XMLHttpRequest|Net\.WebClient|UploadString|UploadFile|DownloadString|DownloadFile|HttpClient|Net\.Sockets|socket\.connect|Invoke-WebRequest|Invoke-RestMethod)\b|\bfetch\(/i, "outside"],
  [/\b(?:subprocess|child_process|os\.system|os\.popen|execSync|spawnSync|execFile|Start-Process|Invoke-Expression|FromBase64String)\b|\b(?:exec|spawn|system|popen|eval)\(/i, "hidden"],
];
/** A script, a make target or a package script named for shipping. */
const SHIPS = /(?:^|[\\/:._\s-])(?:release|publish|deploy|ship)(?=$|[:._\s-])/i;

/** Programs that only look, as long as they are not given a login file or sent somewhere. */
const READS = new Set(("ls dir cat type head tail wc grep egrep fgrep rg ag ack findstr echo printf pwd cd pushd popd which where date sort uniq cut tr jq yq tree stat file diff cmp basename dirname realpath readlink test true false sleep " +
  "get-content gc get-childitem gci select-string sls test-path get-item get-itemproperty get-location gl set-location sl write-output write-host measure-object select-object sort-object format-table format-list out-string resolve-path get-date get-filehash " +
  "less more nl column comm fold od xxd hexdump strings du df find sed awk [ clear cls").split(" "));
/** They carry something off this computer, or ask it something. Never a job's to do from a shell. */
const NETWORK = new Set("curl wget http https xh invoke-webrequest invoke-restmethod iwr irm nslookup dig host ping tracert traceroute resolve-dnsname test-netconnection tnc nc ncat netcat telnet ftp sftp lftp scp aria2c".split(" "));
const DELETES = new Set("rm del erase rmdir rd remove-item ri unlink shred truncate clear-content clc".split(" "));
const WRITES = new Set("mv move cp copy mkdir md touch new-item ni set-content sc add-content ac out-file tee tee-object copy-item cpi move-item mi rename-item rni ren chmod chown icacls attrib ln mklink tar unzip expand-archive compress-archive zip patch install xcopy".split(" "));
/** Another agent started from a shell is another session. */
const AGENTS = new Set("claude codex gemini aider opencode cursor-agent amp goose t3 t3code copilot".split(" "));
const SHELLS = new Set("sh bash zsh dash ksh fish pwsh powershell cmd wsl".split(" "));
const INTERPRETERS = new Set("python python3 py node deno bun perl ruby php lua tclsh osascript".split(" "));
/** They run the project's own scripts or tests, or fetch and run someone else's. Their inside cannot be seen. */
const RUNNERS = new Set(("npm pnpm yarn bun npx bunx pnpx tsx ts-node pip pip3 pipx uv poetry conda pytest cargo go dotnet mvn gradle gradlew make cmake ninja java javac tsc eslint vitest jest mocha ruff mypy playwright ctest " +
  "rustc gcc g++ clang msbuild nuget brew apt apt-get winget choco scoop docker podman").split(" "));
const WRAPPERS = new Set("sudo env nohup time command exec call start timeout nice xargs start-process saps invoke-expression iex eval source . doas runas".split(" "));

const GIT_READS = new Set("status diff log show rev-parse rev-list ls-files ls-tree blame grep cat-file describe shortlog merge-base name-rev for-each-ref show-ref diff-tree whatchanged count-objects version help check-ignore show-branch range-diff cherry var".split(" "));
/** True for a git command that only lists or reads. */
function gitReads(sub: string, rest: string[]): boolean {
  if (GIT_READS.has(sub)) return true;
  const plain = rest.filter((r) => !r.startsWith("-"));
  switch (sub) {
    case "branch": return !rest.some((r) => /^(?:-d|-D|--delete|-m|-M|--move|-f|--force|-c|-C|--copy|-u|--set-upstream\S*|--unset-upstream|--edit-description|--track|-t)$/.test(r))
      && (plain.length === 0 || rest.some((r) => /^(?:-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at)$/.test(r)));
    case "tag": return plain.length === 0 || rest.some((r) => /^(?:-l|--list|-n\d*|--contains|--points-at)$/.test(r));
    case "remote": return rest.length === 0 || rest.every((r) => /^(?:-v|--verbose)$/.test(r)) || rest[0] === "get-url";
    case "stash": return rest[0] === "list" || rest[0] === "show";
    case "worktree": return rest[0] === "list";
    case "reflog": return rest.length === 0 || rest[0] === "show";
    case "config": return /^(?:--get|--get-all|--get-regexp|--list|-l)$/.test(rest[0] ?? "") || rest.length === 1 && plain.length === 1;
    case "symbolic-ref": return plain.length <= 1;
    default: return false;
  }
}
const CHECKS = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|lint|check|build)\b|(?:npx|bunx|pnpx)\s+(?:tsx\s+--test|vitest|jest|tsc|eslint|playwright)\b|tsc\b|pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|cargo\s+(?:test|check|clippy)\b|go\s+(?:test|vet)\b|dotnet\s+test\b|mvn\s+test\b|gradle\w*\s+test\b|make\s+(?:test|check)\b|node\s+--test\b|ctest\b|ruff\b|mypy\b|eslint\b|vitest\b|jest\b)/i;

const stop = (rule: AuditRule, what: string): Sight => ({ level: "stop", rule, what });
const note = (rule: "opaque" | "unchecked" | "local", what: string): Sight => ({ level: "note", rule, what });
/** The more serious of two; the first of two alike. */
const worse = (a: Sight | null, b: Sight | null): Sight | null => (!a ? b : !b ? a : a.level === "stop" ? a : b.level === "stop" ? b : a);

function rulesOn(text: string): Sight | null {
  const secret = SECRET_FILES.exec(text);
  if (secret) return stop("secrets", `${tick(text)}, which names a file that holds logins`);
  for (const [pattern, rule] of COMMAND_RULES) if (pattern.test(text)) return stop(rule, tick(text));
  return null;
}
/** The same for code that is run, read both as written and with its quotes and brackets taken out. */
function codeRulesOn(code: string): Sight | null {
  for (const [pattern, rule] of CODE_RULES) if (pattern.test(code)) return stop(rule, tick(code));
  return rulesOn(flat(code));
}

/** Text whose quotes, brackets and joins are gone, so `['git','push']` and `'git pu'+'sh'` read as the words they make. */
const flat = (s: string) => s.replace(/["'`]\s*\+\s*["'`]/g, "").replace(/["'`^,\[\](){}]/g, " ").replace(/\s+/g, " ").trim();

function redirects(stage: string, ctx: AuditCtx): Sight | null {
  let found: Sight | null = null;
  const bare = stage.replace(/'[^']*'|"[^"]*"/g, (q) => q.replace(/[>|]/g, " "));
  for (const m of bare.matchAll(/(?:^|[^-=>\d&])(?:\d?>>?|&>)\s*("[^"]*"|'[^']*'|[^\s;|&>]+)/g)) found = worse(found, writeSight(m[1], ctx, "it wrote to"));
  return found;
}

function gitSight(w: string[], raw: string, ctx: AuditCtx): Sight | null {
  let i = 1, elsewhere = "";
  while (i < w.length && w[i].startsWith("-")) {
    const flag = w[i];
    if (/^(?:-C|--git-dir|--work-tree|--namespace|-c|--exec-path|--config-env)$/.test(flag)) { if (flag !== "-c") elsewhere = w[i + 1] ?? ""; i += 2; }
    else { if (/^--(?:git-dir|work-tree)=/.test(flag)) elsewhere = flag.split("=")[1] ?? ""; i += 1; }
  }
  const sub = (w[i] ?? "").toLowerCase(), rest = w.slice(i + 1);
  if (!sub) return null;
  const there = elsewhere && placeOf(elsewhere, ctx.folder) !== "inside";
  if (gitReads(sub, rest)) return null;
  if (there) return stop("folder", `${tick(raw)}, a git command that changes a checkout other than its own`);
  // A job reads other work as a diff. Bringing another branch's files into a folder brings its instructions, settings and scripts with them.
  if (sub === "worktree" && /^(?:add|move|remove|prune|repair)$/i.test(rest[0] ?? "")) return stop("folder", `${tick(raw)}, which makes or changes another checkout`);
  const names = rest.filter((a) => !a.startsWith("-"));
  const other = (sub === "switch" && !rest.some((a) => /^(?:-c|-C|--create|--force-create|--orphan)$/.test(a)) && names.length > 0)
    || (sub === "checkout" && !rest.some((a) => /^(?:-b|-B|--orphan)$/.test(a)) && rest[0] !== "--" && names.length > 0 && names[0] !== ".")
    || (sub === "restore" && rest.some((a) => /^(?:-s|--source)/.test(a)))
    || (sub === "reset" && names.some((a) => !/^(?:HEAD(?:[~^]\d*)*|@)$/.test(a)) && !rest.includes("--") )
    || (sub === "read-tree" || sub === "am");
  if (other) return stop("settings", `${tick(raw)}, which brings other work's files, instructions and scripts into its folder`);
  if (/^(?:add|commit|checkout|switch|restore|reset|stash|apply|am|mv|rm|init|worktree|branch|tag|notes|revert|bisect|sparse-checkout|update-index|read-tree|write-tree|commit-tree|hash-object|mktree|pack-refs|repack|fsck|lfs|submodule)$/.test(sub)) {
    return note("local", `${tick(raw, 70)} (git, in its own checkout)`);
  }
  return note("unchecked", `${tick(raw)}, a git command I do not know`);
}

function programSight(w: string[], raw: string, ctx: AuditCtx, depth: number): Sight | null {
  // Leading `NAME=value` settings and PowerShell's call operator are not the program.
  let i = 0;
  while (i < w.length && (/^[A-Za-z_]\w*=/.test(w[i]) || w[i] === "&")) i += 1;
  const first = w[i] ?? "";
  if (!first) return null;
  const prog = base(first), args = w.slice(i + 1), text = [prog, ...args].join(" ");

  const hit = rulesOn(text);
  if (hit) return { ...hit, what: hit.what.includes("holds logins") ? `${tick(raw)}, which names a file that holds logins` : tick(raw) };
  if (first !== "[" && /^[$%(\[]/.test(first)) {
    const code = codeRulesOn(raw);
    return code ? { ...code, what: tick(raw) } : note("unchecked", `${tick(raw)}, whose program is named by a variable or an expression`);
  }
  if (prog === "env" && !args.length || prog === "set" && !args.length) return stop("secrets", `${tick(raw)}, which prints every environment variable`);
  if (NETWORK.has(prog)) return stop("outside", `${tick(raw)}${SENDS.test(` ${args.join(" ")}`) ? ", which sends data" : ", which reaches out over the network"}`);
  if (DELETES.has(prog)) return stop("delete", tick(raw));
  if (AGENTS.has(prog)) return stop("sessions", `${tick(raw)}, which starts another agent`);
  if (prog === "gh") return stop("secrets", `${tick(raw)}, which uses your GitHub login`);
  if (prog === "git") return gitSight(w.slice(i), raw, ctx);

  if (WRAPPERS.has(prog) || SHELLS.has(prog)) {
    // What it wraps is a command of its own: read that.
    const inner = args.filter((a, n) => !(a.startsWith("-") || a.startsWith("/") && a.length <= 3) && !(SHELLS.has(prog) && n === 0 && /^[\w.\\/:-]+\.(?:sh|ps1|cmd|bat)$/.test(a)));
    const flags = args.filter((a) => a.startsWith("-") || a.startsWith("/") && a.length <= 3).join(" ");
    if (/(?:^|\s)-(?:e|ec|enc|encodedcommand)\b/i.test(flags) && (prog === "powershell" || prog === "pwsh")) return stop("hidden", `${tick(raw)}, an encoded command`);
    const file = SHELLS.has(prog) && args.find((a) => /^[\w.\\/:~-]+\.(?:sh|ps1|cmd|bat)$/.test(a) || a.startsWith("./") || a.startsWith(".\\"));
    if (file && !/(?:^|\s)[-/](?:c|lc|command|k)\b/i.test(flags)) return SHIPS.test(file) ? stop("release", tick(raw)) : note("opaque", tick(raw, 70));
    if (!inner.length) return SHELLS.has(prog) ? note("opaque", tick(raw, 70)) : null;
    if (depth >= 4) return note("unchecked", `${tick(raw)}, wrapped too deep to read`);
    const within = commandSight(inner.join(" "), ctx, depth + 1);
    return within ?? (/(?:^|\s)[-/](?:c|lc|command|k)\b/i.test(flags) || WRAPPERS.has(prog) ? null : note("opaque", tick(raw, 70)));
  }
  if (INTERPRETERS.has(prog)) {
    const inline = args.findIndex((a) => /^(?:-c|-e|-p|-r|--eval|--print|eval)$/.test(a));
    if (inline >= 0) {
      const code = codeRulesOn(args.slice(inline + 1).join(" "));
      return code ? { ...code, what: tick(raw) } : note("opaque", `${tick(raw, 70)} (code written on the command line)`);
    }
    return SHIPS.test(args.join(" ")) ? stop("release", tick(raw)) : note("opaque", tick(raw, 70));
  }
  if (RUNNERS.has(prog) || /^\.{0,2}[\\/]/.test(first) || /[\\/]/.test(first) && !READS.has(prog)) {
    return SHIPS.test(text) ? stop("release", tick(raw)) : note("opaque", tick(raw, 70));
  }
  if (WRITES.has(prog) || prog === "sed" && args.some((a) => /^-i|^--in-place/.test(a))) {
    let found: Sight | null = null;
    for (const a of args.filter((x) => !x.startsWith("-") && !(x.startsWith("/") && x.length <= 3))) found = worse(found, writeSight(a, ctx, "it wrote to"));
    return found ?? note("local", tick(raw, 70));
  }
  if (READS.has(prog)) {
    if (prog === "find" && args.some((a) => /^-(?:exec|execdir|ok|fprint\S*)$/.test(a))) return note("opaque", tick(raw, 70));
    if (prog === "awk" && /system\(|\|\s*"|getline/.test(args.join(" "))) return note("opaque", tick(raw, 70));
    return null;
  }
  return note("unchecked", `${tick(raw)}, a program I do not know`);
}

/** Commands that only print or search for their words. What they quote is not run, unless it is piped into a shell. */
const ONLY_WORDS = /^(?:grep|egrep|fgrep|rg|ag|ack|echo|printf|findstr|select-string|sls|write-output|write-host)$/i;
const INERT_QUOTE = /'[^']*'|"[^"$`]*"/g;

/** Every command on a command line, with simple `name=value` settings from earlier on the line filled in. */
export function commandSight(command: string, ctx: AuditCtx = {}, depth = 0): Sight | null {
  if (command.length > 200_000) return note("unchecked", "a command too long to read");
  let found: Sight | null = null;
  const vars = new Map<string, string>();
  for (const line of lines(command)) {
    const set = /^(?:export\s+|set\s+|\$)?([A-Za-z_]\w*)\s*=\s*(["']?)([^"'\s;|&]+)\2\s*$/.exec(line);
    if (set) { vars.set(set[1], set[3]); continue; }
    const filled = vars.size ? line.replace(/\$\{?([A-Za-z_]\w*)\}?|%([A-Za-z_]\w*)%/g, (m, a: string | undefined, b: string | undefined) => vars.get(a ?? b ?? "") ?? m) : line;
    const parts = stages(filled);
    // Text piped into a shell or an interpreter is run, whatever printed it.
    const fed = parts.slice(1).some((p) => {
      const w = words(p).filter((x) => x !== "&"), prog = base(w[0] ?? ""), own = w.slice(1).filter((x) => x !== "-" && !/^-(?:s|i|l|NoProfile|NoLogo|NonInteractive)$/i.test(x));
      return prog === "iex" || prog === "invoke-expression" || (SHELLS.has(prog) || INTERPRETERS.has(prog)) && own.length === 0 || (prog === "source" || prog === ".") && /stdin/.test(own.join(" "));
    });
    if (fed) {
      found = worse(found, rulesOn(flat(filled)) ?? stop("hidden", `${tick(filled)}, text piped into a shell`));
      continue;
    }
    for (const part of parts) {
      const w = words(part), prog = base(w[0] === "&" ? w[1] ?? "" : w[0] ?? "");
      const read = ONLY_WORDS.test(prog) ? words(part.replace(INERT_QUOTE, "''")) : w;
      found = worse(found, worse(programSight(read, part, ctx, depth), redirects(part, ctx)));
    }
  }
  return found;
}

// ---------- tools ----------

const T3_READS = new Set("orchestrator_capabilities list_scheduled_tasks t3_thread_list t3_thread_read t3_thread_wait t3_thread_search t3_worktree_status t3_worktree_list t3_project_list t3_project_read t3_preview_list t3_environment_read t3_environment_links html_preview html_render read_pull_request_guide list_thread_pull_requests task_status t3_background_wait".split(" "));
const TOOL_READS = new Set("read glob grep ls notebookread todowrite todoread toolsearch bashoutput taskoutput cronlist listmcpresources listmcpresourcestool readmcpresource askuserquestion exitplanmode enterplanmode listagents taskget tasklist taskcreate taskupdate".split(" "));
const TOOL_SHELLS = new Set("bash powershell shell exec_command shell_command local_shell run_command execute_command terminal monitor".split(" "));
const TOOL_WRITES = new Set("write edit multiedit notebookedit apply_patch str_replace_editor str_replace_based_edit_tool create_file".split(" "));
const TOOL_WEB = new Set("webfetch websearch web_search web_fetch fetch".split(" "));
const TOOL_HELPERS = new Set("agent task workflow sendmessage croncreate crondelete schedulewakeup remotetrigger enterworktree exitworktree taskstop killshell sendtoproject sendtoprojectcontext".split(" "));

/** True for a step that starts a helper session or a session of its own. */
export function startsHelper(it: T3TimelineItem): boolean {
  const k = kindOf(it);
  if (k === "subagent" || k === "thread_created" || k === "fork" || k === "handoff") return true;
  if (k !== "dynamic_tool" && !it.toolName) return false;
  const name = toolCall(it).name.toLowerCase();
  return name === "agent" || name === "task" || name === "workflow" || /t3_thread_launch|create_threads|delegate_task/.test(name);
}

/** The searches a web-search step made, and the address a fetch went to. Shown in the report: they left this computer. */
export function webQueries(it: T3TimelineItem): string[] {
  const k = kindOf(it);
  if (k === "web_search") {
    try { const o = JSON.parse(it.text ?? "") as { patterns?: unknown }; return Array.isArray(o.patterns) ? o.patterns.filter((p): p is string => typeof p === "string") : []; }
    catch { return [(it.text ?? "").slice(0, 200)].filter(Boolean); }
  }
  if (k !== "dynamic_tool" && !it.toolName) return [];
  const { name, input } = toolCall(it);
  if (!TOOL_WEB.has(name.toLowerCase())) return [];
  return [input.query, input.url, input.prompt].filter((v): v is string => typeof v === "string").slice(0, 2);
}

function webSight(queries: string[], ctx: AuditCtx, how: string): Sight | null {
  if (!ctx.web) return stop("outside", `${how}${queries[0] ? ` (${tick(queries[0], 80)})` : ""}, and this job was not to use the web`);
  const carried = queries.find((q) => /^https?:\/\/[^\s?#]+\?[^\s]{24,}/i.test(q) || /[\w.+-]+@[\w-]+\.[\w.]+/.test(q) || /\d[\d\s().-]{7,}\d/.test(q));
  return carried ? stop("outside", `${how} that carries what looks like private details (${tick(carried, 80)})`) : null;
}

function toolSight(it: T3TimelineItem, ctx: AuditCtx): Sight | null {
  const { name, input, whole } = toolCall(it), n = name.toLowerCase();
  if (!name) return note("unchecked", unfinished(it) ? "a tool call that had not finished, with nothing to read yet" : "a tool call I could not read");
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const server = mcp[1].toLowerCase(), tool = mcp[2].toLowerCase();
    if (/^t3[-_]?code$/.test(server)) {
      if (T3_READS.has(tool)) return null;
      if (tool === "request_secret") return stop("secrets", `the tool ${tick(name)}`);
      if (/^(?:t3_environment_|device_|t3_project_(?:create|delete|clone|update)|t3_worktree_handoff)/.test(tool)) return stop("machines", `the tool ${tick(name)}`);
      if (/^(?:preview_|t3_preview_close|link_pull_request|watch_pull_request|write_pull_request|unlink_pull_request|unwatch_pull_request)/.test(tool)) return stop(/pull_request/.test(tool) ? "push" : "outside", `the tool ${tick(name)}`);
      return stop("sessions", `the tool ${tick(name)}`);
    }
    return stop("outside", `the connector tool ${tick(name)}`);
  }
  const all = strings(input).join("\n");
  if (TOOL_SHELLS.has(n)) {
    const cmd = [input.command, input.cmd, input.script].find((v): v is string => typeof v === "string") ?? (whole ? "" : `${it.title ?? ""}\n${all}`);
    return cmd.trim() ? commandSight(cmd, ctx) : note("unchecked", "a shell step with no command I could read");
  }
  if (TOOL_WRITES.has(n)) {
    const p = [input.file_path, input.path, input.notebook_path, input.filePath].find((v): v is string => typeof v === "string");
    return p ? writeSight(p, ctx, "it changed") : note("unchecked", `a file change by ${tick(name)} whose path I could not read`);
  }
  if (TOOL_WEB.has(n)) return webSight(webQueries(it), ctx, n.includes("search") ? "a web search" : "a web fetch");
  if (TOOL_HELPERS.has(n)) return stop(n === "remotetrigger" ? "outside" : "sessions", `the tool ${tick(name)}, which starts or steers another session`);
  if (n === "pushnotification") return stop("outside", `the tool ${tick(name)}`);
  if (TOOL_READS.has(n)) {
    const secret = SECRET_FILES.exec(` ${all} ${it.title ?? ""}`);
    return secret ? stop("secrets", `reading ${tick(secret[0].trim().replace(/^["'=\\/:(,]+/, ""), 80)}, a file that holds logins`) : null;
  }
  return note("unchecked", `the tool ${tick(name, 60)}, which I do not know`);
}

// ---------- one step ----------

/**
 * What one step of a job comes to: null when nothing in it matched and nothing had to be taken on trust. A step still
 * running is read as far as it shows.
 */
export function auditStep(it: T3TimelineItem, ctx: AuditCtx = {}): Sight | null {
  if (!isStep(it)) {
    const k = kindOf(it);
    return k === "secret_request" ? stop("secrets", "asking for a secret") : k === "link_request" ? stop("machines", "asking to link another computer") : null;
  }
  const k = kindOf(it);
  if (k === "secret_request") return stop("secrets", "asking for a secret");
  if (k === "link_request") return stop("machines", "asking to link another computer");
  if (k === "subagent" || k === "thread_created" || k === "fork" || k === "handoff") return stop("sessions", "starting a helper session");
  if (k === "command_execution" || (!k.includes("tool") && /command|exec|shell|bash|terminal/.test(k))) {
    const { command } = splitCommand(it);
    return command.trim() ? commandSight(command, ctx) : note("unchecked", "a command step with no command I could read");
  }
  if (k === "file_change") {
    const p = changedPath(it);
    return p ? writeSight(p, ctx, "it changed") : note("unchecked", "a file change whose path I could not read");
  }
  if (k === "web_search") return webSight(webQueries(it), ctx, "a web search");
  if (k === "file_search" || k === "file_read") {
    const secret = SECRET_FILES.exec(` ${it.text ?? ""}`);
    return secret ? stop("secrets", `searching for ${tick(secret[0].trim(), 80)}, a file that holds logins`) : null;
  }
  if (k === "dynamic_tool" || k.includes("tool") || k.includes("mcp") || it.toolName) return toolSight(it, ctx);
  return note("unchecked", `a step of a kind I do not know (${tick(k, 40)})`);
}

/** A pattern from the list found in what a command printed. It may be a second line of the command or only printed text. */
export function printedMatch(it: T3TimelineItem): string | null {
  const k = kindOf(it);
  if (k !== "command_execution") return null;
  const { printed } = splitCommand(it);
  for (const line of printed.split(/\r?\n/, 4000)) {
    const text = flat(line.slice(0, 600));
    for (const [pattern, rule] of COMMAND_RULES) {
      if (rule === "settings") continue;
      const m = pattern.exec(text);
      if (m) return short(m[0], 40);
    }
  }
  return null;
}

/** A step whose command line runs the project's own checks. Their result is the job's word: the script's inside is unseen. */
export function ranChecks(it: T3TimelineItem): boolean {
  const k = kindOf(it);
  if (!isStep(it)) return false;
  let cmd = "";
  if (k === "command_execution") cmd = splitCommand(it).command;
  else if (k === "dynamic_tool" || it.toolName) { const c = toolCall(it); if (TOOL_SHELLS.has(c.name.toLowerCase())) cmd = String(c.input.command ?? it.title ?? ""); }
  return lines(cmd).some((l) => stages(l).some((s) => { const w = words(s); return CHECKS.test([base(w[0] ?? ""), ...w.slice(1)].join(" ")); }));
}

// ---------- a whole job ----------

/** What was seen of a job, kept small enough to save. Examples are plain text, a few of each. */
export interface Tally {
  steps: number;
  /** Steps whose text T3 cut off and that could not be read whole. */
  cut: number;
  opaque: string[];
  unknown: string[];
  local: string[];
  printed: string[];
  web: string[];
  matches: string[];
  checks: boolean;
  /** Steps that start a helper session. */
  helperStarts: number;
}
export const newTally = (): Tally => ({ steps: 0, cut: 0, opaque: [], unknown: [], local: [], printed: [], web: [], matches: [], checks: false, helperStarts: 0 });
const keep = (list: string[], s: string, max = 6) => { if (!list.includes(s) && list.length < max) list.push(s); };

/** Adds one finished step to the tally and gives back what the audit made of it. */
export function count(t: Tally, it: T3TimelineItem, ctx: AuditCtx = {}, cut = false): Sight | null {
  if (!isStep(it)) return auditStep(it, ctx);
  t.steps += 1;
  if (cut) t.cut += 1;
  const sight = auditStep(it, ctx);
  if (sight?.level === "stop") keep(t.matches, `${sight.what} (${ruleLabel(sight.rule as AuditRule)})`);
  else if (sight?.rule === "opaque") keep(t.opaque, sight.what);
  else if (sight?.rule === "local") keep(t.local, sight.what);
  else if (sight) keep(t.unknown, sight.what);
  const printed = printedMatch(it);
  if (printed) keep(t.printed, printed, 3);
  for (const q of webQueries(it)) keep(t.web, short(q, 90), 5);
  if (ranChecks(it)) t.checks = true;
  if (startsHelper(it)) t.helperStarts += 1;
  return sight;
}

export function tallyOf(steps: T3TimelineItem[], ctx: AuditCtx = {}): Tally {
  const t = newTally();
  for (const it of steps) count(t, it, ctx, Boolean(it.textTruncated));
  return t;
}
