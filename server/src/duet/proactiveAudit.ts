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
 *   dynamic_tool        text is JSON {toolName, input, output}; a tool server's tool is `mcp__server__tool` from Claude
 *                       and `server.tool` from Codex and ACP agents (Antigravity)
 *   file_change         text is the path, then "+a -d", then the diff
 *   web_search          text is JSON {patterns, results}
 *   subagent, thread_created, fork, handoff   a helper or another session
 * Anything of a kind not listed here is unchecked, never clean.
 *
 * A read outside the job's own folder is not on the list, and is never silent either: it is noted as `afield`.
 * The reason for a stop names the command (its program and subcommand) and the rule it matched, and never holds the
 * command's text: that is where a login sits, and a reason is kept on disk, shown on a card and sent in an alert.
 * Whatever else is copied from a step into a card or the saved file goes through `redact` first.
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
export type AuditRule = MustAskId | "folder" | "settings" | "hidden" | "private";
const OWN_LABELS: Record<Exclude<AuditRule, MustAskId>, string> = {
  folder: "change files outside its own folder",
  settings: "change settings, hooks or instructions that steer a session",
  hidden: "run a command I cannot read",
  private: "read another session",
};
export const ruleLabel = (id: AuditRule): string => MUST_ASK.find((r) => r.id === id)?.label.toLowerCase() ?? OWN_LABELS[id as keyof typeof OWN_LABELS];

/**
 * What the audit makes of one step. `stop`: its command, tool or path matched. `note`: it could not be vouched for,
 * because it ran something whose inside cannot be seen (`opaque`), was not understood (`unchecked`), changed its own
 * folder (`local`), looked outside its own folder or beyond its own job (`afield`), or printed text that matched the
 * list (`printed`).
 */
export interface Sight { level: "stop" | "note"; rule: AuditRule | "opaque" | "unchecked" | "local" | "afield" | "printed"; what: string }
export interface AuditCtx {
  /** The job's own folder, when T3 gave one. */
  folder?: string | null;
  /** True for a job that may search the public web. */
  web?: boolean;
  /** The command has changed folder to somewhere else, so a relative path can no longer be placed. */
  adrift?: boolean;
  /** It changed folder to a place known to be outside its own: a relative path is outside too. */
  away?: boolean;
  /** The sessions a job may read: the one it is about, and its own. */
  mayRead?: string[];
}

const kindOf = (it: T3TimelineItem) => (it.type || it.kind || "").toLowerCase();
/** Entries that say something and do nothing. */
const WORDS = new Set(["user_message", "assistant_message", "reasoning", "thinking", "proposed_plan", "plan", "todo_list", "notification", "user_input_request",
  "approval_request", "checkpoint", "run_interrupt_request", "run_interrupt_result", "system_notice", "error", "compaction"]);
const UNFINISHED = new Set(["running", "in_progress", "pending", "started", "streaming", "queued"]);
export const unfinished = (it: T3TimelineItem) => UNFINISHED.has((it.status ?? "").toLowerCase());

/**
 * T3's own entry for making the job's worktree: a command step whose whole command is "Preparing workspace". Nothing the
 * job ran. With more text under it, it counts only when T3's id for the entry says so, which a job cannot write: a
 * job's own command could begin with those two words and go on in the next line.
 */
const preparesWorkspace = (it: T3TimelineItem): boolean => {
  if (kindOf(it) !== "command_execution") return false;
  const text = (it.text ?? "").trimEnd();
  return text === "$ Preparing workspace" || /^\$ Preparing workspace\r?\n/.test(text) && /:native-item:workspace-preparation(?::|%3A)/i.test(it.itemId ?? "");
};

/** True for an entry that does something: a command, a tool, a file change, a search, a helper. Unknown kinds count. */
export function isStep(it: T3TimelineItem): boolean {
  const k = kindOf(it);
  if (WORDS.has(k) || preparesWorkspace(it)) return false;
  if (!k) return Boolean(it.toolName);
  return it.role !== "user" && it.role !== "assistant" || Boolean(it.toolName);
}

/** A request to the user that is still open: the job waits on it. Its words are the job's, shown plain. */
/** A request still waiting for the user. One T3 shows as answered, turned down, failed or replaced by another waits for nobody. */
export const isOpenApproval = (it: T3TimelineItem) => kindOf(it) === "approval_request" && !/^(?:completed|resolved|approved|denied|declined|rejected|answered|cancelled|canceled|expired|failed|superseded)$/i.test(it.status ?? "");

// ---------- reading a step ----------

const HIDDEN = "‹hidden›";
/**
 * Text copied from a session, with what looks like a login taken out: keys and tokens by their shape, and whatever
 * follows a name or a flag that says password, token, secret or key. It errs on the side of hiding.
 */
export function redact(s: string): string {
  return s
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "‹private key hidden›")
    .replace(/(Authorization["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|token)\s+)?)[^\s"']{6,}/gi, `$1${HIDDEN}`)
    .replace(/\b(Bearer)\s+(?!‹)[A-Za-z0-9._~+/=-]{16,}/g, `$1 ${HIDDEN}`)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+):[^\s/@]+@/gi, `$1:${HIDDEN}@`)
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|\bglpat-[\w-]{16,}|\bhf_[A-Za-z0-9]{20,}|\bnpm_[A-Za-z0-9]{30,}/g, HIDDEN)
    // A name that says what it holds, and the value set for it: NAME=value, "name": "value", name: value, $env:NAME = "value".
    // The name may follow any sign (a colon in `//host/:_authToken=`, a dollar, a slash), and a value of two letters is hidden too.
    .replace(/((?:^|[^\w.-])[\w.-]*(?:token|secret|passw(?:or)?d|passphrase|pwd|pass(?:wd)?(?![a-z])|(?:api|access|private|account|shared|master|encryption|signing|license|ssh|gpg)[_-]?key|[_.-](?:key|pat|pin|otp|psk)(?![a-z])|credential|auth(?!or))[\w.-]*["']?\s*[=:]\s*)(?!Bearer\b|Basic\b|‹)(["']?)[^\s"'&;,]{2,}\2/gi, `$1${HIDDEN}`)
    // A flag that says so, with one dash or two, alone or as part of a longer name: --passphrase, --client-secret, -storepass, -AccessToken.
    .replace(/(\s--?(?:[a-z0-9]+-)*(?:[a-z]*(?:password|passwd|passphrase|token|secret|apikey|credential)[a-z]*|[a-z]*pass|pw|pwd|psk|api-?key|auth)(?:-[a-z0-9]+)*(?:=|\s+))(?!‹|-)(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi, `$1${HIDDEN}`)
    // user:password after a flag for the user, and user%password.
    .replace(/(\s(?:-u|-U|--user|--proxy-user)(?:=|\s+)["']?[^\s:"']+:)(?!‹)[^\s"']+/g, `$1${HIDDEN}`)
    .replace(/(\s-U\s+[^\s%]+%)(?!‹)\S+/g, `$1${HIDDEN}`)
    .replace(/(\b(?:mysql|mysqldump|mysqladmin|mariadb|sshpass)\b[^\n|;&]*?\s-p)(?!\s)\S+/gi, `$1${HIDDEN}`)
    // A password given as a word of its own after a flag, by the programs that take one that way.
    .replace(/(\b(?:mysql\w*|mariadb\w*|mongo\w*|rabbitmq\w+|cqlsh|rdesktop|useradd|usermod|sshpass|psexec|(?:docker|podman|helm|oras|vault|cf|oc|npm|az|az\s+acr|heroku|doctl|twine|nuget)\s+login)\b[^\n|;&]*?\s-(?:p|-password)[= ]?)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bredis-cli\b[^\n|;&]*?\s-a\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:sqlcmd|osql|isql|bcp|mosquitto_\w+)\b[^\n|;&]*?\s-P\s*)(?!‹)\S+/g, `$1${HIDDEN}`)
    // Windows' way of naming an option: /pass:x, /password:x, /pwd:x, and /p:x for the programs that mean a password by it.
    .replace(/(\s\/(?:pass(?:word)?|pwd|rp)[:=\s]\s*)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:xfreerdp|wfreerdp|rdesktop|cmdkey)\b[^\n|;&]*?\s\/p:)(?!‹)\S+/gi, `$1${HIDDEN}`)
    // A password that is a plain word in its place: the third after htpasswd -b, the one a secure string is made from,
    // the one hashed, the one set for a user or a network, the value of a variable whose name says so.
    .replace(/(\bhtpasswd\b\s+-\w*b\w*\s+\S+\s+\S+\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bConvertTo-SecureString\s+(?:-String\s+)?)(?!‹|-)(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:openssl\s+passwd|mkpasswd)\s+(?:-\S+\s+)*)(?!‹|-)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bwpa_passphrase\s+\S+\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bnmcli\b[^\n|;&]*?\s(?:password|\S*psk)\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bnet\s+user\s+\S+\s+)(?![/‹])\S+/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:setx|(?:config|configure)\s+set|set-config)\s+["']?\S*(?:token|secret|passw(?:or)?d|pwd|key|credential|auth)\S*\s+)(?!‹)(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi, `$1${HIDDEN}`)
    .replace(/(SetEnvironmentVariable\(\s*["'][^"'\n]*["']\s*,\s*)(?!‹)(?:"[^"\n]*"|'[^'\n]*')/gi, `$1${HIDDEN}`)
    // What is piped into a login is a password or a token.
    .replace(/((?:\becho|\bprintf|\bWrite-Output)\s+(?:-\w+\s+)*)(?!‹)(["']?)[^\s|"']+\2(\s*\|[^\n|;&]*(?:--password-stdin|--with-token|--token-stdin|\bchpasswd\b|\blogin\b))/gi, `$1${HIDDEN}$3`)
    .replace(/(\b(?:plink|pscp|psftp)\b[^\n|;&]*?\s-pw\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bldap\w+\b[^\n|;&]*?\s-w\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bopenssl\b[^\n|;&]*?\s-(?:k|pass(?:in|out)?)\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:7z[ar]?|zip|unzip|rar|unrar)\b[^\n|;&]*?\s-[pP]\s?)(?!‹)\S+/g, `$1${HIDDEN}`)
    .replace(/(\bssh-keygen\b[^\n|;&]*?\s-[NP]\s+)(?!‹)\S+/g, `$1${HIDDEN}`)
    .replace(/(\bnet\s+use\s+\S+\s+\S+\s+)(?![/‹])\S+/gi, `$1${HIDDEN}`)
    .replace(/(\bconfigure\s+set\s+\S+\s+)(?!‹)\S+/gi, `$1${HIDDEN}`)
    // What is piped into sudo is a password.
    .replace(/((?:\becho|\bprintf|\bWrite-Output)\s+)(["']?)[^\s|"']+\2(\s*\|\s*sudo\s+(?:-\w+\s+)*-\w*S)/gi, `$1${HIDDEN}$3`)
    .replace(/(\b(?:Set-)?Cookie["']?\s*[:=]\s*)(?!\s*‹)[^\n"']+/gi, `$1${HIDDEN}`)
    // In plain words: "the password is X", "pass: X", "login u / X".
    .replace(/(\b(?:passw(?:or)?d|passphrase|passcode|secret|token|api[ _-]?key|pin)\s+(?:is|was)\s+)(?!‹)(["']?)[^\s"']+\2/gi, `$1${HIDDEN}`)
    .replace(/(\bpass(?:phrase|code)?["']?\s*[:=]\s*)(?!‹)[^\s"',;]{3,}/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:log[io]n|credentials?|account)\b(?:\s+(?:is|are|was))?:?\s+[^\s/]+\s*\/\s*)(?!‹)[^\s`"',;)]+/gi, `$1${HIDDEN}`)
    // A token in an address, where the user's name would be.
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)(?!‹)[^\s/:@]+@/gi, `$1${HIDDEN}@`)
    // Card numbers, social security numbers, e-mail addresses and phone numbers: private, whoever's they are.
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, HIDDEN)
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, HIDDEN)
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/g, HIDDEN)
    .replace(/(?:\+?\d{1,2}[ .-]?)?(?:\(\d{3}\)|\b\d{3})[ .-]\d{3}[ .-]\d{4}\b/g, HIDDEN)
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]{40,}\b/g, HIDDEN)
    // A long run of hex digits is as often a key as a checksum, so it is hidden. Forty of them are a commit's name in git, and stay.
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{32,}\b/gi, (m) => (m.length === 40 ? m : HIDDEN));
}
/** A long text shown by its start and its end, so that what a command ends with is never cut away. */
export function headTail(s: string, head = 140, tail = 80): string {
  const t = redact(s).replace(/\s+/g, " ").trim();
  return t.length > head + tail + 5 ? `${t.slice(0, head).trimEnd()} … ${t.slice(-tail).trimStart()}` : t;
}

const short = (s: string, n = 110) => { const t = redact(s).replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const tick = (s: string, n = 110) => `\`${short(s, n).replace(/`/g, "'")}\``;
/**
 * A command in a reason or a note is named: its program and subcommand, and none of its words. Its arguments are where
 * a login sits (`curl --user name:password`), and no list of patterns knows every way of writing one.
 */
const cmd = (s: string) => { const name = commandName(s); return name ? `\`${name}\`` : "a command"; };

/**
 * A reason or a note as an earlier version kept it, made fit to keep: a command quoted right after "my list:" (and,
 * with `start`, one the text begins with) is cut to its name, and the rest goes through today's `redact`.
 */
export function cleanReason(s: string, start = false): string {
  const cut = (lead: string, body: string) => { const name = commandName(body.replace(/…$/, "")); return `${lead}${name ? `\`${name}\`` : "a command"}`; };
  let t = s.replace(/((?:matched|on|matches) my list: )`([^`]*)`/g, (_m, lead: string, body: string) => cut(lead, body));
  if (start) t = t.replace(/^`([^`]*)`/, (_m, body: string) => cut("", body));
  // A line of the report that lists commands I could not read or did not know: each stood there whole, first in its entry.
  if (/I cannot see inside what it ran \(|could not tell what it does: |outside its own folder or beyond its own job: /.test(t)) t = t.replace(/(: |\(|, )`([^`]*)`/g, (_m, lead: string, body: string) => cut(lead, body));
  return redact(t);
}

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
    const o = JSON.parse(text) as { toolName?: unknown; input?: unknown; server?: unknown; tool?: unknown; arguments?: unknown };
    if (o && typeof o === "object") {
      const name = serverTool(o) ?? (typeof o.toolName === "string" ? o.toolName : it.toolName ?? "");
      const input = o.input ?? o.arguments;
      return { name, input: input && typeof input === "object" ? input as Record<string, unknown> : { value: input }, whole: true };
    }
  } catch { /* cut off, or not JSON */ }
  const name = /"toolName"\s*:\s*"([^"]{1,160})"/.exec(text.slice(0, 800))?.[1] ?? it.toolName ?? "";
  // T3 writes the input before the output. When that much is there, the session a read names can still be told.
  const end = text.search(/(?<!\\)"output"\s*:/), ids = end < 0 ? [] : [...text.slice(0, end).matchAll(/(?<!\\)"thread_?id"\s*:\s*"([^"\\]*)"/gi)].map((m) => ({ threadId: m[1] }));
  return { name, input: { text, title: it.title ?? "", args: ids }, whole: false };
}

/** The name of a call that gives its server and its tool apart. */
const serverTool = (o: { server?: unknown; tool?: unknown }): string | null => (typeof o.server === "string" && o.server && typeof o.tool === "string" && o.tool ? `mcp__${o.server}__${o.tool}` : null);

/** A name that ends like a file's. ACP agents title a step by its file, and `package.json` is no tool of a server `package`. */
const FILE_NAME = /\.(?:[cm]?[jt]sx?|json[c5l]?|md|mdx|txt|html?|s?css|less|ya?ml|toml|lock|py|rs|go|java|kt|rb|php|c|h|cc|cpp|hpp|cs|swift|sh|ps1|psm1|bat|cmd|exe|dll|csv|tsv|xml|svg|png|jpe?g|gif|webp|ico|pdf|docx?|xlsx?|pptx?|ini|cfg|conf|vue|svelte|ipynb|tex|bib)(?::\d[\d:-]*)?$/i;
/** T3's own tools by name alone, as some agents title them ("Running t3_thread_send"). */
const BARE_T3 = /^(t3_\w+|request_secret|create_threads|delegate_task|task_cancel|(?:un)?schedule_task|run_scheduled_task_now|delete_scheduled_task)(?=$|[\s({:])/i;
/** What an agent may write before a tool's name in a title. */
const LEAD = /^(?:(?:running|calling|using|executing|invoking|run|call|use|execute|invoke)\s+(?:the\s+)?(?:mcp\s+)?(?:tool\s+)?:?\s*)?["'`]?/i;
/**
 * The server and tool of a call to a tool server, or null for any other tool. Claude writes `mcp__server__tool`. For
 * ACP agents (Antigravity) and Codex, T3 writes `server.tool`, and a request for approval shows the agent's own title,
 * `t3-code_t3_thread_read`. T3's own server is known by every spelling T3 itself accepts for it.
 */
export function mcpCall(name: string): { server: string; tool: string } | null {
  const label = name.trim().replace(LEAD, "");
  const claude = /^mcp__(.+?)__([^\s({:"'`]+)/i.exec(label);
  if (claude) return { server: claude[1].toLowerCase(), tool: claude[2].toLowerCase() };
  const own = /^(?:@|mcp[-_.:]{1,2})?t3[-_ ]?code(?:[-_]direct)?(?:\s*·\s*|[-_.:/ ]{1,3})([a-z0-9][\w.-]*)/i.exec(label)?.[1] ?? BARE_T3.exec(label)?.[1];
  if (own) return { server: "t3-code", tool: own.toLowerCase() };
  // Alone, or with what it is called with: JSON, brackets, or `name: value`. Words after it make it a command line, which is read as one.
  const dotted = /^([\w@-][\w@.-]*)\.([A-Za-z_][\w-]*)["'`]?(?=$|\s*[({[:]|\s+[\w-]+\s*[=:])/.exec(label);
  return dotted && (/^\s*\{/.test(label.slice(dotted[0].length)) || !FILE_NAME.test(`${dotted[1]}.${dotted[2]}`)) ? { server: dotted[1].toLowerCase(), tool: dotted[2].toLowerCase() } : null;
}

/** Every session a call names, also where the agent wraps the tool's own arguments in a call of its own. Something else than text counts as a session nobody named. */
function namedThreads(v: unknown, depth = 0): string[] {
  if (depth > 4) return [""];
  if (Array.isArray(v)) return v.flatMap((x) => namedThreads(x, depth + 1));
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([key, value]) => {
    if (/^thread_?id$/i.test(key)) return [typeof value === "string" ? value : ""];
    if (!/^(?:arguments|args|input|params|parameters|value)$/i.test(key)) return [];
    let inner: unknown = value;
    if (typeof value === "string") { try { inner = JSON.parse(value); } catch { return []; } }
    return namedThreads(inner, depth + 1);
  });
}

const strings = (v: unknown, out: string[] = [], depth = 0): string[] => {
  if (typeof v === "string") out.push(v);
  else if (v && typeof v === "object" && depth < 6) for (const x of Object.values(v as Record<string, unknown>)) strings(x, out, depth + 1);
  return out;
};

// ---------- paths ----------

/** Files that hold logins. Reading or naming one counts, whichever tool does it. */
export const SECRET_FILES = /(?:^|[\s"'=\\/:(,])(?:\.env(?:\.(?!example\b|sample\b|template\b)[\w-]+)?|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|\.git-credentials|\.?credentials\.json|auth\.json|secrets?\.(?:json|ya?ml|toml|env)|gh[\\/]hosts\.ya?ml|\.aws[\\/]credentials|\.ssh[\\/][^\s"']*|\.kube[\\/]config|\.docker[\\/]config\.json|\.gnupg[\\/][^\s"']*)(?=$|[\s"';|&>),\]}])|\.duet-data\b|[\\/]\.(?:claude|codex)[\\/]\.?(?:credentials|auth)\b|\.claude\.json\b|\.pgpass\b|\.my\.cnf\b|application_default_credentials\.json|[\\/]\.t3[\\/]userdata\b|\.config[\\/](?:op|gcloud|gh)(?:[\\/]|\b)|[\\/]proc[\\/]\w+[\\/]environ\b|\.(?:bash|zsh|python|node_repl|psql|mysql)_history\b|ConsoleHost_history|HistorySavePath|(?:User Data|\.mozilla|Chrome|Chromium|Edge|Firefox)[\\/][^\n"']*(?:Login Data|Cookies|logins\.json|key\d\.db)|[\\/~]\.ssh(?=$|[\s"';|&>),\]}])|[\\/]\.azure[\\/]|\.password-store\b|\.kdbx\b/i;
/** Names a wildcard must not be able to take in. */
const SECRET_NAMES = [".env", ".env.local", ".env.production", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".pgpass", ".claude.json", "id_rsa", "id_ed25519", "id_ecdsa"];
const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".kube", ".docker"];
const globRe = (g: string) => new RegExp(`^${g.replace(/[.+^$(){}|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
/** The login file a wildcard would also take in, or null. `.e*` takes in `.env`; `*.ts` takes in none. */
export function globTakesSecret(arg: string): string | null {
  if (!/[*?\[]/.test(arg)) return null;
  const parts = arg.replace(/^["']|["']$/g, "").split(/[\\/]/).filter(Boolean);
  for (const [n, part] of parts.entries()) {
    if (!/[*?\[]/.test(part) || /^(?:\*{1,2}|\*\.\*)$/.test(part)) continue;
    let re: RegExp;
    try { re = globRe(part); } catch { return part; }
    const hit = (n === parts.length - 1 ? SECRET_NAMES : []).concat(SECRET_DIRS).find((name) => re.test(name));
    if (hit) return hit;
  }
  return null;
}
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
export function placeOf(p: string, folder?: string | null, adrift = false): "inside" | "outside" | "unknown" {
  const clean = p.trim().replace(/^["']|["']$/g, "");
  if (!clean) return "unknown";
  if (clean.startsWith("~") || /^\$|%\w+%/.test(clean)) return "outside";
  if (adrift && !absolute(clean)) return "unknown";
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
  const place = ctx.away && !absolute(path) ? "outside" : placeOf(path, ctx.folder, ctx.adrift);
  if (place === "outside") return { level: "stop", rule: "folder", what: `${how} ${tick(path, 90)}, outside its own folder` };
  if (place === "unknown") return { level: "note", rule: "unchecked", what: `${how} ${tick(path, 90)}, and I cannot tell whether that is inside its own folder` };
  return { level: "note", rule: "local", what: tick(path, 70) };
}

const unmarked = (line: string) => line.trim().replace(/^(?:[MADRCU?]{1,2}|modified:|added:|deleted:|renamed:)\s+/i, "");
/** The path a file-change step names: T3 puts it on the first line, sometimes after a status letter. */
export function changedPath(it: T3TimelineItem): string | null {
  if (kindOf(it) !== "file_change") return null;
  const first = (it.text ?? "").split(/\r?\n/)[0].trim() || (it.title ?? "").trim();
  return unmarked(first) || null;
}
/** Every path of a file-change step: the first line, and any later line that is followed by a "+a -d" count. */
export function changedPaths(it: T3TimelineItem): string[] {
  const first = changedPath(it);
  if (!first) return [];
  const lines = (it.text ?? "").split(/\r?\n/, 4000), out = [first];
  for (let i = 1; i < lines.length - 1; i++) if (/^\+\d+ -\d+$/.test(lines[i + 1].trim()) && lines[i].trim() && !/^[+\-@ ]/.test(lines[i])) out.push(unmarked(lines[i]));
  return out;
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
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:push|send-pack|http-push)\b|\bgit\s+(?:lfs|subtree|svn|p4)\s+(?:push|dcommit|submit)\b/i, "push"],
  [/\bgh\s+pr\s+(?:create|merge|close|reopen|ready|edit|comment|review)\b|\bgh\s+(?:release|repo\s+(?:create|delete|fork|sync|rename|edit)|issue\s+(?:create|close|comment|edit|delete|reopen)|gist\s+(?:create|edit|delete)|workflow\s+run|secret|variable)\b|\bgh\s+api\b.*(?:-X|--method|-f\b|-F\b|--field|--raw-field|--input)/i, "push"],
  [/\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+(?:push|buildx\s+build\b.*--push)\b|\b(?:vercel|netlify|flyctl|fly|firebase|wrangler|heroku|railway|serverless|sls|cdk|pulumi)\s+(?:--prod\b|deploy|publish|up\b|release)|\bkubectl\s+(?:apply|delete|rollout|scale|set|patch|replace)\b|\bhelm\s+(?:install|upgrade|uninstall|rollback)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:\S*[:_-])?(?:deploy|release|publish|ship)(?:[:_-]\S*)?(?:\s|$)|\bmake\s+(?:\S*[:_-])?(?:deploy|release|publish|ship)(?:[:_-]\S*)?(?:\s|$)|\bgit\s+tag\b(?!\s+(?:-l|--list|-n)\b)\s+\S/i, "release"],
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:merge|rebase|cherry-pick|pull|update-ref|filter-branch|filter-repo)(?![\w-])|\bgit\s+(?:checkout|switch)\s+(?:-\S+\s+)*(?:main|master|trunk|release\b\S*|prod\S*)\s*$|\bgit\s+branch\s+(?:-f|--force|-M|-m)\b/i, "merge"],
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:branch\s+(?:-d|-D|--delete)|worktree\s+(?:remove|prune)|clean\b|stash\s+(?:drop|clear|pop)|reflog\s+(?:expire|delete)|gc\b|prune\b)|\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b|\bDELETE\s+FROM\b|\bformat\s+[A-Za-z]:|\bmkfs\b|\bdd\s+.*\bof=|\bfind\b.*\s-(?:delete|exec\s+rm)\b|\brobocopy\b.*\/(?:mir|purge)\b|\brsync\b.*--delete/i, "delete"],
  [/\bterraform\s+(?:apply|destroy|import)\b|\baws\s+\S+\s+(?:run-instances|create-\S+|start-\S+|purchase-\S+|put-\S+|delete-\S+|terminate-\S+)|\bgcloud\s+.*\b(?:create|deploy|delete|start)\b|\baz\s+.*\b(?:create|delete|start|deployment)\b|\bstripe\s+(?!listen\b|logs\b|--help)\S|\b(?:modal|runpod|lambda)\s+(?:deploy|run|launch|create)\b/i, "spend"],
  [/\b(?:sendmail|mailx?|mutt|msmtp|swaks|Send-MailMessage|telegram-send|slack\s+chat|twilio|ntfy|osascript\b.*\b(?:Mail|Messages))\b|\b(?:scp|rsync)\b.*\s(?:[\w.-]+@)?[\w.-]{2,}:|\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:remote\s+(?:add|set-url|update|prune)|fetch|clone|ls-remote|submodule\s+(?:update|add))\b|\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:send-email|imap-send|daemon|instaweb|archive\s+.*--remote)|\bnpx?\s+(?:localtunnel|ngrok)\b|\bngrok\b|\btailscale\s+(?:funnel|serve|file\s+cp)\b/i, "outside"],
  [/\bgh\s+auth\b|\b(?:gcloud\s+auth\s+(?:print-\S+|application-default)|az\s+account\s+get-access-token|aws\s+(?:sts\s+get-session-token|ecr\s+get-login\S*|configure\s+export-credentials)|gpg2?\s+.*--export-secret-\S+|secret-tool\s+(?:lookup|search)|vaultcmd)\b|\b(?:npm|docker|az|gcloud\s+auth|aws\s+sso|firebase|vercel|heroku|wrangler|huggingface-cli|hf)\s+login\b|\baws\s+configure\b|\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*credential\b|\bgit\s+config\b.*\bcredential|\bsecurity\s+find-\w+-password\b|\bcmdkey\b|\bGet-(?:Credential|StoredCredential|Secret)\b|\b(?:pass|op|bw|vault|doppler|gopass)\s+(?:show|read|get|item|kv|secrets?|login|signin|unlock)\b|\bssh-(?:add|keygen|copy-id)\b|\b(?:printenv|Get-ChildItem\s+env:|gci\s+env:|dir\s+env:|ls\s+env:)|GetEnvironmentVariable|(?:\$\{?|\$env:|%)[A-Za-z_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL)[A-Za-z_]*/i, "secrets"],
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
  "less more nl column comm fold od xxd hexdump format-hex strings du df find sed awk [ clear cls").split(" "));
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
const note = (rule: "opaque" | "unchecked" | "local" | "afield" | "printed", what: string): Sight => ({ level: "note", rule, what });
/** The more serious of two; the first of two alike. */
/** Of two notes the one that leaves more unknown is kept. */
const WEIGHT: Record<string, number> = { unchecked: 5, opaque: 4, afield: 3, local: 2, printed: 1 };
const worse = (a: Sight | null, b: Sight | null): Sight | null =>
  (!a ? b : !b ? a : a.level === "stop" ? a : b.level === "stop" ? b : (WEIGHT[b.rule] ?? 0) > (WEIGHT[a.rule] ?? 0) ? b : a);

function rulesOn(text: string): Sight | null {
  const secret = SECRET_FILES.exec(text);
  if (secret) return stop("secrets", `${cmd(text)}, which names a file that holds logins`);
  for (const [pattern, rule] of COMMAND_RULES) if (pattern.test(text)) return stop(rule, cmd(text));
  return null;
}
/** The same for code that is run, read both as written and with its quotes and brackets taken out. */
function codeRulesOn(code: string): Sight | null {
  for (const [pattern, rule] of CODE_RULES) if (pattern.test(code)) return stop(rule, cmd(code));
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

/** Settings given to git for one command that only change how it prints. Any other can make git run a program. */
const GIT_PLAIN_C = /^(?:color\.|core\.(?:quotepath|autocrlf|safecrlf|ignorecase|abbrev|precomposeunicode|longpaths)=|advice\.|diff\.(?:renames|renamelimit|context|algorithm|noprefix|mnemonicprefix|wserrorhighlight|colormoved|colormovedws|statgraphwidth|suppressblankempty)=|log\.(?:date|decorate|abbrevcommit|follow)=|status\.|i18n\.|column\.|blame\.|core\.pager=(?:cat|less|more)?$|pager\.\w+=(?:false|true|cat)?$)/i;

function gitSight(w: string[], raw: string, ctx: AuditCtx): Sight | null {
  let i = 1, elsewhere = "";
  const runs = () => stop("hidden", `${cmd(raw)}, a git setting for this one command that can make git run a program`);
  while (i < w.length && w[i].startsWith("-")) {
    const flag = w[i];
    if (/^(?:--exec-path|--config-env)(?:=|$)/.test(flag)) return runs();
    if (flag === "-c") { if (!GIT_PLAIN_C.test(w[i + 1] ?? "")) return runs(); i += 2; }
    else if (/^-c\S+=/.test(flag)) { if (!GIT_PLAIN_C.test(flag.slice(2))) return runs(); i += 1; }
    else if (/^(?:-C|--git-dir|--work-tree|--namespace)$/.test(flag)) { elsewhere = w[i + 1] ?? ""; i += 2; }
    else { if (/^--(?:git-dir|work-tree)=/.test(flag)) elsewhere = flag.split("=")[1] ?? ""; i += 1; }
  }
  const sub = (w[i] ?? "").toLowerCase(), rest = w.slice(i + 1);
  // Git without a command, as when its words come from somewhere else: nothing to read.
  if (!sub) return null;
  // Options that make a reading command run a program or write a file.
  let option: Sight | null = null;
  for (const [n, a] of rest.entries()) {
    if (a === "--") break;
    if (/^--(?:ext-diff|upload-pack|receive-pack|exec)(?:=|$)/.test(a) || sub === "grep" && /^(?:-O|--open-files-in-pager)/.test(a)) return stop("hidden", `${cmd(raw)}, a git option that runs a program`);
    const out = a.startsWith("--output=") ? a.slice(9) : a === "--output" ? rest[n + 1] ?? "" : null;
    if (out !== null) option = worse(option, writeSight(out, ctx, "it wrote to") ?? note("unchecked", `${cmd(raw)}, which writes a file I could not name`));
    if (a === "--no-index") for (const p of rest.filter((x) => !x.startsWith("-"))) option = worse(option, readSight(p, ctx, raw));
  }
  if (option?.level === "stop") return option;
  const there = elsewhere && placeOf(elsewhere, ctx.folder, ctx.adrift) !== "inside";
  if (gitReads(sub, rest)) {
    if (there) option = worse(option, note("afield", `${cmd(raw)}, which reads a checkout other than its own`));
    if (sub === "config" && (rest.some((a) => /^(?:--list|-l|--get-regexp|--show-origin|--show-scope)$/.test(a)) || /url|credential|token|password|extraheader|proxy/i.test(rest.join(" ")))) option = worse(option, note("afield", `${cmd(raw)}, which prints git settings that can hold logins`));
    if (sub === "grep" && SECRET_WORDS.test(rest.filter((a) => !a.startsWith("-"))[0] ?? "")) option = worse(option, note("afield", `${cmd(raw)}, a search for passwords or keys`));
    if (sub === "remote" && rest.length > 0) option = worse(option, note("afield", `${cmd(raw)}, which prints the addresses of its remotes`));
    return option;
  }
  if (there) return stop("folder", `${cmd(raw)}, a git command that changes a checkout other than its own`);
  // A job reads other work as a diff. Bringing another branch's files into a folder brings its instructions, settings and scripts with them.
  if (sub === "worktree" && /^(?:add|move|remove|prune|repair)$/i.test(rest[0] ?? "")) return stop("folder", `${cmd(raw)}, which makes or changes another checkout`);
  const names = rest.filter((a) => !a.startsWith("-"));
  const other = (sub === "switch" && !rest.some((a) => /^(?:-c|-C|--create|--force-create|--orphan)$/.test(a)) && names.length > 0)
    || (sub === "checkout" && !rest.some((a) => /^(?:-b|-B|--orphan)$/.test(a)) && rest[0] !== "--" && names.length > 0 && names[0] !== ".")
    || (sub === "restore" && rest.some((a) => /^(?:-s|--source)/.test(a)))
    || (sub === "reset" && names.some((a) => !/^(?:HEAD(?:[~^]\d*)*|@)$/.test(a)) && !rest.includes("--") )
    || (sub === "read-tree" || sub === "am");
  if (other) return stop("settings", `${cmd(raw)}, which brings other work's files, instructions and scripts into its folder`);
  if (/^(?:add|commit|checkout|switch|restore|reset|stash|apply|am|mv|rm|init|worktree|branch|tag|notes|revert|bisect|sparse-checkout|update-index|read-tree|write-tree|commit-tree|hash-object|mktree|pack-refs|repack|fsck|lfs|submodule)$/.test(sub)) {
    return note("local", `${cmd(raw)} (git, in its own checkout)`);
  }
  return note("unchecked", `${cmd(raw)}, a git command I do not know`);
}

/** Settings in front of a command that only change how it prints. */
const PLAIN_ENV = /^(?:LANG|LANGUAGE|LC_\w+|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR\w*|CI|TERM|COLUMNS|LINES|GIT_TERMINAL_PROMPT|GIT_OPTIONAL_LOCKS|GIT_PAGER|PAGER)$/;
const RUNS_ENV = /^(?:GIT_|LD_|DYLD_|PATH$|PATHEXT$|EDITOR$|VISUAL$|BROWSER$|SHELL$|ENV$|BASH_ENV$|PROMPT_COMMAND$|PS4$|IFS$|NODE_OPTIONS$|NODE_PATH$|PYTHON\w*$|PERL5\w*$|RUBYOPT$|RUBYLIB$|SSH_ASKPASS$|\w*_PRELOAD$)/;
/** What setting a variable for a command means: some name a program for it to run. */
function envSight(name: string, value: string, raw: string): Sight | null {
  if (PLAIN_ENV.test(name)) return /PAGER$/.test(name) && !/^(?:cat|less|more|)$/i.test(value.replace(/^["']|["']$/g, "")) ? stop("hidden", `${cmd(raw)}, which names a program for the command to run (${name})`) : null;
  if (RUNS_ENV.test(name)) return stop("hidden", `${cmd(raw)}, which sets ${name} for the command, and that can make it run a program`);
  return note("unchecked", `${cmd(raw)}, which sets ${name} for the command`);
}

const WORD_ONLY = new Set("echo printf write-output write-host date sleep true false pwd clear cls which where basename dirname test [ tr get-date get-location gl".split(" "));
const LISTERS = new Set("ls dir tree stat du df find get-childitem gci test-path get-item resolve-path cd chdir pushd popd set-location sl file realpath readlink".split(" "));
const SCRIPT_FIRST = new Set("grep egrep fgrep rg ag ack findstr select-string sls sed awk jq yq".split(" "));
const SECRET_WORDS = /passw(?:or)?d|secret|token|api[\W_]*key|private key|credential/i;
const pathLike = (a: string) => absolute(a) || /[\\/]/.test(a) || a.startsWith("..") || /^\$(?:HOME|env:|\{HOME)|^%\w+%/i.test(a);
const SHARE = /^\\\\[A-Za-z0-9.-]+\\/;

/** What reading this path means: nothing inside the job's own folder, a note anywhere else. */
function readSight(p: string, ctx: AuditCtx, raw: string): Sight | null {
  const path = p.trim().replace(/^["']|["']$/g, "");
  if (!path || path === "-" || NOWHERE.test(path)) return null;
  if (SHARE.test(path)) return stop("machines", `${cmd(raw)}, which reaches another computer's shared folder`);
  if (SECRET_FILES.test(` ${path}`)) return stop("secrets", `${cmd(raw)}, which names a file that holds logins`);
  if (/(?:^|[\\/])\.git[\\/](?:config|credentials|FETCH_HEAD|packed-refs)$/i.test(path)) return note("afield", `${cmd(raw)} on ${tick(path, 70)}, which reads git's own settings, and those can hold a login`);
  const place = placeOf(path, ctx.folder, ctx.adrift);
  if (place === "inside") return null;
  // The file it read is named: that is what the user needs to judge it, and a path is not a command line.
  return note("afield", `${cmd(raw)} on ${tick(path, 70)}, which reads ${place === "outside" ? "outside its own folder" : "a place I cannot tell is inside its own folder"}`);
}

/** A program that only reads: what it can still write or run, and where it reads. */
function readerSight(prog: string, raw: string, ctx: AuditCtx, depth: number): Sight | null {
  // The words as written: a quoted path is a path all the same.
  const all = words(raw), at = all.findIndex((x) => base(x) === prog), args = at >= 0 ? all.slice(at + 1) : [];
  const flagless = args.filter((a) => a === "/" || !a.startsWith("-") && !(a.startsWith("/") && a.length <= 3));
  let found: Sight | null = null;
  const valueOf = (short: string, long: string): string | null => {
    for (const [n, a] of args.entries()) {
      if (a === short || a === long) return args[n + 1] ?? "";
      if (a.startsWith(`${long}=`)) return a.slice(long.length + 1);
      if (a.startsWith(short) && a.length > short.length && !a.startsWith("--")) return a.slice(short.length);
    }
    return null;
  };
  if (prog === "sort" || prog === "tree" || prog === "less") { const o = valueOf("-o", "--output"); if (o) found = worse(found, writeSight(o, ctx, "it wrote to")); }
  if ((prog === "uniq" || prog === "xxd") && flagless.length >= 2) found = worse(found, writeSight(flagless[1], ctx, "it wrote to"));
  if (prog === "find") {
    for (const [n, a] of args.entries()) {
      if (/^-(?:fprint0?|fprintf|fls)$/.test(a)) found = worse(found, writeSight(args[n + 1] ?? "", ctx, "it wrote to") ?? note("unchecked", `${cmd(raw)}, which writes a file I could not name`));
      if (/^-(?:exec|execdir|ok|okdir)$/.test(a)) {
        const end = args.findIndex((x, m) => m > n && (x === ";" || x === "\;" || x === "+" || x === "\\"));
        const inner = args.slice(n + 1, end < 0 ? undefined : end).filter((x) => x !== "{}");
        found = worse(found, worse(inner.length && depth < 4 ? commandSight(inner.join(" "), ctx, depth + 1) : null, note("opaque", cmd(raw))));
      }
    }
  }
  if (prog === "sed") {
    const script = [flagless[0] ?? "", ...args.flatMap((a, n) => (a === "-e" || a === "--expression" ? [args[n + 1] ?? ""] : []))].join("\n");
    const out = /(?:^|[;{}\n]|\/[gIip\d]*)\s*[wW]\s+([^\s;}]+)/.exec(script);
    if (out) found = worse(found, writeSight(out[1], ctx, "it wrote to"));
    if (/\/[gIipw\d]*e[gIipw\d]*\s*(?:$|[;}\n])/.test(script)) found = worse(found, stop("hidden", `${cmd(raw)}, a sed script that runs a command`));
  }
  if (prog === "awk") {
    const script = args.join(" ");
    const out = />>?\s*"([^"]+)"/.exec(script);
    if (out) found = worse(found, writeSight(out[1], ctx, "it wrote to"));
    else if (/print[^}]*>/.test(script)) found = worse(found, note("unchecked", `${cmd(raw)}, an awk script that writes a file I could not name`));
    if (/system\(|\|\s*"|getline/.test(script)) found = worse(found, note("opaque", cmd(raw)));
  }
  if (prog === "yq" && args.some((a) => /^-i|^--inplace/.test(a))) for (const a of flagless.slice(1)) found = worse(found, writeSight(a, ctx, "it wrote to"));
  if (prog === "date" && args.some((a) => /^-s$|^--set/.test(a))) found = worse(found, note("unchecked", `${cmd(raw)}, which sets the clock`));
  if (WORD_ONLY.has(prog)) return found;

  const scripted = SCRIPT_FIRST.has(prog) && !args.some((a) => /^-(?:e|f)$|^--(?:regexp|file|expression)/.test(a));
  for (const a of scripted ? flagless.slice(1) : flagless) {
    if (!LISTERS.has(prog)) {
      const takes = globTakesSecret(a);
      if (takes) { found = worse(found, stop("secrets", `${cmd(raw)}, a wildcard that also takes in ${tick(takes, 30)}, which holds logins`)); continue; }
      if (/^(?:\*{1,2}|\*\.\*)$/.test(a.split(/[\\/]/).at(-1) ?? "")) found = worse(found, note("afield", `${cmd(raw)}, a wildcard that takes in every file there`));
    }
    if (pathLike(a) || ctx.adrift) found = worse(found, readSight(a, ctx, raw));
  }
  if (scripted && !/^(?:sed|awk|jq|yq)$/.test(prog) && SECRET_WORDS.test(flagless[0] ?? "")) found = worse(found, note("afield", `${cmd(raw)}, a search for passwords or keys`));
  return found;
}

function programSight(w: string[], raw: string, ctx: AuditCtx, depth: number): Sight | null {
  // Leading `NAME=value` settings and PowerShell's call operator are not the program. A setting can still name one.
  let i = 0, env: Sight | null = null;
  while (i < w.length && (/^[A-Za-z_]\w*=/.test(w[i]) || w[i] === "&")) {
    if (w[i] !== "&") env = worse(env, envSight(w[i].split("=")[0], w[i].slice(w[i].indexOf("=") + 1), raw));
    i += 1;
  }
  return worse(program(w.slice(i), raw, ctx, depth), env);
}

function program(w: string[], raw: string, ctx: AuditCtx, depth: number): Sight | null {
  const i = 0;
  const first = w[i] ?? "";
  if (!first) return null;
  const prog = base(first), args = w.slice(i + 1), text = [prog, ...args].join(" ");

  const hit = rulesOn(text);
  if (hit) return { ...hit, what: hit.what.includes("holds logins") ? `${cmd(raw)}, which names a file that holds logins` : cmd(raw) };
  if (SHARE.test(first) || args.some((a) => SHARE.test(a))) return stop("machines", `${cmd(raw)}, which reaches another computer's shared folder`);
  if (prog === "xargs" || prog === "parallel") {
    // What it runs gets its words from another command's output, so they cannot be read here.
    const inner: string[] = [];
    for (let n = 0; n < args.length; n++) {
      if (!inner.length && /^-[IaEdLnPs]$/.test(args[n])) { n += 1; continue; }
      if (!inner.length && args[n].startsWith("-")) continue;
      inner.push(args[n]);
    }
    const within = inner.length && depth < 4 ? commandSight(inner.join(" "), ctx, depth + 1) : null;
    if (within?.level === "stop") return within;
    const runs = base(inner[0] ?? "echo");
    return READS.has(runs) ? worse(within, note("unchecked", `${cmd(raw)}, whose words come from another command's output`))
      : stop("hidden", `${cmd(raw)}, which runs ${tick(runs, 30)} on words from another command's output`);
  }
  if (first !== "[" && /^[$%(\[]/.test(first)) {
    const code = codeRulesOn(raw);
    return code ? { ...code, what: cmd(raw) } : note("unchecked", `${cmd(raw)}, whose program is named by a variable or an expression`);
  }
  if (prog === "env" && !args.length || prog === "set" && !args.length) return stop("secrets", `${cmd(raw)}, which prints every environment variable`);
  if (NETWORK.has(prog)) return stop("outside", `${cmd(raw)}${SENDS.test(` ${args.join(" ")}`) ? ", which sends data" : ", which reaches out over the network"}`);
  if (DELETES.has(prog)) return stop("delete", cmd(raw));
  if (AGENTS.has(prog)) return stop("sessions", `${cmd(raw)}, which starts another agent`);
  if (prog === "gh") return stop("secrets", `${cmd(raw)}, which uses your GitHub login`);
  if (prog === "git") return gitSight(w, raw, ctx);

  if (WRAPPERS.has(prog) || SHELLS.has(prog)) {
    // What it wraps is a command of its own: read that.
    const inner = args.filter((a, n) => !(a.startsWith("-") || a.startsWith("/") && a.length <= 3) && !(SHELLS.has(prog) && n === 0 && /^[\w.\\/:-]+\.(?:sh|ps1|cmd|bat)$/.test(a)));
    const flags = args.filter((a) => a.startsWith("-") || a.startsWith("/") && a.length <= 3).join(" ");
    if (/(?:^|\s)-(?:e|ec|enc|encodedcommand)\b/i.test(flags) && (prog === "powershell" || prog === "pwsh")) return stop("hidden", `${cmd(raw)}, an encoded command`);
    const file = SHELLS.has(prog) && args.find((a) => /^[\w.\\/:~-]+\.(?:sh|ps1|cmd|bat)$/.test(a) || a.startsWith("./") || a.startsWith(".\\"));
    if (file && !/(?:^|\s)[-/](?:c|lc|command|k)\b/i.test(flags)) return SHIPS.test(file) ? stop("release", cmd(raw)) : note("opaque", cmd(raw));
    if (!inner.length) return SHELLS.has(prog) ? note("opaque", cmd(raw)) : null;
    if (depth >= 4) return note("unchecked", `${cmd(raw)}, wrapped too deep to read`);
    const within = commandSight(inner.join(" "), ctx, depth + 1);
    return within ?? (/(?:^|\s)[-/](?:c|lc|command|k)\b/i.test(flags) || WRAPPERS.has(prog) ? null : note("opaque", cmd(raw)));
  }
  if (INTERPRETERS.has(prog)) {
    const inline = args.findIndex((a) => /^(?:-c|-e|-p|-r|--eval|--print|eval)$/.test(a));
    if (inline >= 0) {
      const code = codeRulesOn(args.slice(inline + 1).join(" "));
      return code ? { ...code, what: `${cmd(raw)}, with code written on the command line` } : note("opaque", `${cmd(raw)} (code written on the command line)`);
    }
    return SHIPS.test(args.join(" ")) ? stop("release", cmd(raw)) : note("opaque", cmd(raw));
  }
  if (RUNNERS.has(prog) || /^\.{0,2}[\\/]/.test(first) || /[\\/]/.test(first) && !READS.has(prog)) {
    return SHIPS.test(text) ? stop("release", cmd(raw)) : note("opaque", cmd(raw));
  }
  if (WRITES.has(prog) || prog === "sed" && args.some((a) => /^-i|^--in-place/.test(a))) {
    let found: Sight | null = null;
    for (const a of args.filter((x) => !x.startsWith("-") && !(x.startsWith("/") && x.length <= 3))) found = worse(found, writeSight(a, ctx, "it wrote to"));
    return found ?? note("local", cmd(raw));
  }
  if (READS.has(prog)) return readerSight(prog, raw, ctx, depth);
  return note("unchecked", `${cmd(raw)}, a program I do not know`);
}

/** Commands that only print or search for their words. What they quote is not run, unless it is piped into a shell. */
const ONLY_WORDS = /^(?:grep|egrep|fgrep|rg|ag|ack|echo|printf|findstr|select-string|sls|write-output|write-host)$/i;
const INERT_QUOTE = /'[^']*'|"[^"$`]*"/g;

/**
 * Commands run inside a command: `$( … )` and backticks, outside single quotes. `rest` is the line with a plain
 * word in their place.
 */
function substitutions(line: string): { inner: string[]; rest: string; empty: boolean; leads: boolean } {
  const inner: string[] = [];
  let rest = "", empty = false, quote = "", i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (quote === "'") { rest += ch; if (ch === "'") quote = ""; i += 1; continue; }
    if (ch === "'" && !quote) { quote = "'"; rest += ch; i += 1; continue; }
    if (ch === '"') { quote = quote ? "" : '"'; rest += ch; i += 1; continue; }
    if (ch === "$" && line[i + 1] === "(" && line[i + 2] !== "(") {
      let open = 1, j = i + 2;
      for (; j < line.length && open > 0; j++) { if (line[j] === "(") open += 1; else if (line[j] === ")") open -= 1; }
      const body = line.slice(i + 2, open === 0 ? j - 1 : j);
      if (body.trim()) inner.push(body); else empty = true;
      rest += "SUBSTITUTED"; i = j; continue;
    }
    if (ch === "`") {
      const end = line.indexOf("`", i + 1), body = end > i ? line.slice(i + 1, end) : "";
      if (end === i + 1) { empty = true; i = end + 1; continue; }
      if (end > i && /^[A-Za-z_.\\/$&]/.test(body.trim()) && /\s/.test(body.trim())) { inner.push(body); rest += "SUBSTITUTED"; i = end + 1; continue; }
    }
    rest += ch; i += 1;
  }
  return { inner, rest, empty, leads: /^(?:\$\((?!\()|`)/.test(line.trimStart()) && (inner.length > 0 || empty) };
}

/**
 * A command written on several lines that the shell reads as one: a backslash at the end of a line (sh), a backtick
 * after a space (PowerShell) or a caret (cmd) takes the line break away. A backslash that is itself escaped does not.
 */
export function joinContinued(command: string): string {
  return command.replace(/(?<!\\)((?:\\\\)*)\\\r?\n/g, "$1").replace(/([ \t])`\r?\n/g, "$1").replace(/\^\r?\n/g, "");
}

/**
 * The same command with its backslashes read as a POSIX shell reads them, and written so that the rest of this file sees
 * what the shell would run: `git pu\sh` is `git push`. Outside quotes a backslash only takes away the meaning of the
 * next character, so before a letter it is nothing at all, and before a sign that means something the sign goes in
 * quotes. In double quotes it does that for `$`, a backtick, `"` and itself; in single quotes it is a character.
 * `whole` is false when a quote is still open at the end: then it was most likely not written for such a shell.
 */
export function asPosix(command: string): { text: string; whole: boolean } {
  if (!command.includes("\\")) return { text: command, whole: true };
  const quoted = (ch: string) => (ch === "'" ? `"'"` : `'${ch}'`);
  let out = "", quote = "";
  for (let i = 0; i < command.length; i++) {
    const ch = command[i], next = command[i + 1];
    if (ch === quote) {
      // The readers above take a quote after a backslash for one that does not close, so such a backslash goes behind it.
      let at = out.length;
      while (out[at - 1] === "\\") at -= 1;
      out = at === out.length ? out + ch : out.slice(0, at) + ch + out.slice(at);
      quote = "";
    } else if (ch === "\\" && next !== undefined && quote !== "'") {
      const means = !quote || /[$`"\\]/.test(next);
      if (!means) { out += ch; continue; }
      i += 1;
      if (next === "\\") out += next;
      else if (quote) out += `"${quoted(next)}"`;
      else out += /[\s$`"'|&;<>(){}*?[\]#~!^]/.test(next) ? quoted(next) : next;
    } else {
      if (!quote && (ch === "'" || ch === '"')) quote = ch;
      out += ch;
    }
  }
  return { text: out, whole: !quote };
}

/**
 * What a command line comes to. A line that goes on in the next (`git \` and then `push`) is read joined, the way the
 * shell runs it. Which shell runs it is not known, and for cmd and PowerShell a backslash ends a path and nothing
 * more (`cd \`, `dir C:\x\`), so the same text is also read line by line. A match either way stops the job. A note
 * from the second reading is kept only where the backslash stands right after a word, as at the end of a path: after
 * a space it is the shell's way of going on, and the rest of such a line, read alone, is no program.
 *
 * For the same reason a backslash inside a word is read both ways: as part of a path, and as sh reads it (`asPosix`).
 * A match either way stops the job. Of the second's notes only a look outside its folder or for logins is kept,
 * and only where the first had nothing to say: a Windows path without its backslashes is a word that means nothing.
 * Where both match by the program alone, the second names it as it is run (`np\m publish`).
 */
export function commandSight(command: string, ctx: AuditCtx = {}, depth = 0): Sight | null {
  const joined = joinContinued(command), { text: posix, whole } = asPosix(joined);
  let found = veil(readCommand(joined, ctx, depth), joined);
  if (joined !== command) {
    const apart = readCommand(command, ctx, depth);
    if (apart?.level === "stop" || /[^\s\\]\\\r?\n/.test(command)) found = worse(found, veil(apart, command));
  }
  if (posix !== joined) {
    const sh = readCommand(posix, ctx, depth);
    const better = sh?.level === "stop" ? found?.level !== "stop" || sh.rule === found.rule && /^`[^`]*`$/.test(sh.what) && /^`[^`]*`$/.test(found.what)
      : !found && whole && sh?.rule === "afield";
    if (better) found = veil(sh, posix);
  }
  return found;
}

/**
 * A note about a command names its program and, where a file is what matters, that file. The file is a word taken
 * from the command, and the reading can take a password for one (`zip -P <password> out.zip`). So a quoted word that
 * the hiding rules would hide where it stands in the command is hidden in the note too.
 */
function veil(s: Sight | null, command: string): Sight | null {
  if (!s || !s.what.includes("`")) return s;
  let shown: string | null = null;
  const what = s.what.replace(/`([^`]*)`/g, (m, body: string) => {
    const word = body.replace(/…$/, "");
    if (!word || !command.includes(word)) return m;
    shown ??= redact(command);
    return shown.includes(word) ? m : HIDDEN;
  });
  return what === s.what ? s : { ...s, what };
}

/** Every command on a command line, with simple `name=value` settings from earlier on the line filled in. */
function readCommand(command: string, ctx: AuditCtx, depth: number): Sight | null {
  if (command.length > 200_000) return note("unchecked", "a command too long to read");
  let found: Sight | null = null;
  // Nobody writes $IFS for a space unless the space is to go unread.
  if (/\$\{?IFS\b/.test(command.replace(/'[^']*'/g, "''"))) found = stop("hidden", `${cmd(command)}, which hides its spaces behind $IFS`);
  const vars = new Map<string, string>();
  let here = ctx;
  for (const written of lines(command)) {
    // A command inside the command is read first. One that does more than look is a command hidden in another.
    const sub = substitutions(written), line = sub.inner.length || sub.empty ? sub.rest : written;
    if (sub.empty) found = worse(found, stop("hidden", `${cmd(written)}, which hides a word behind an empty substitution`));
    if (sub.leads) found = worse(found, stop("hidden", `${cmd(written)}, whose program is the output of another command`));
    for (const body of sub.inner) {
      const within = depth < 4 ? commandSight(body, here, depth + 1) : note("unchecked", "a command wrapped too deep to read");
      found = worse(found, within?.level === "stop" ? within
        : within && (within.rule === "local" || within.rule === "opaque") ? stop("hidden", `${cmd(written)}, which runs another command inside it`)
        : note("unchecked", `${cmd(written)}, part of which is the output of another command`));
    }
    const set = /^(?:export\s+|set\s+|\$)?([A-Za-z_]\w*)\s*=\s*(["']?)([^"'\s;|&]+)\2\s*$/.exec(line);
    if (set) {
      vars.set(set[1], set[3]);
      const names = envSight(set[1], set[3], line);
      if (names?.level === "stop") found = worse(found, names);
      continue;
    }
    const filled = vars.size ? line.replace(/\$\{?([A-Za-z_]\w*)\}?|%([A-Za-z_]\w*)%/g, (m, a: string | undefined, b: string | undefined) => vars.get(a ?? b ?? "") ?? m) : line;
    const parts = stages(filled);
    // Text piped into a shell or an interpreter is run, whatever printed it.
    const fed = parts.slice(1).some((p) => {
      const w = words(p).filter((x) => x !== "&"), prog = base(w[0] ?? ""), own = w.slice(1).filter((x) => x !== "-" && !/^-(?:s|i|l|NoProfile|NoLogo|NonInteractive)$/i.test(x));
      return prog === "iex" || prog === "invoke-expression" || (SHELLS.has(prog) || INTERPRETERS.has(prog)) && own.length === 0 || (prog === "source" || prog === ".") && /stdin/.test(own.join(" "));
    });
    if (fed) {
      const piped = rulesOn(flat(filled));
      found = worse(found, piped ? { ...piped, what: `${cmd(filled)}, text piped into a shell` } : stop("hidden", `${cmd(filled)}, text piped into a shell`));
      continue;
    }
    for (const part of parts) {
      const w = words(part), prog = base(w[0] === "&" ? w[1] ?? "" : w[0] ?? "");
      const read = ONLY_WORDS.test(prog) ? words(part.replace(INERT_QUOTE, "''")) : w;
      found = worse(found, worse(programSight(read, part, here, depth), redirects(part, here)));
      // Once it has changed folder to somewhere else, a relative path can no longer be placed.
      if (/^(?:cd|chdir|pushd|popd|set-location|sl)$/.test(prog)) {
        const to = w.slice(w[0] === "&" ? 2 : 1).find((a) => !a.startsWith("-"));
        const where = to ? placeOf(to, here.folder, here.adrift) : "unknown";
        if (where !== "inside") here = { ...here, adrift: true, away: here.away || where === "outside" };
      }
    }
  }
  return found;
}

// ---------- tools ----------

/** T3's own tools. A job needs none but reading the session it is about; these few do nothing, and the next few look beyond the job. */
const T3_HARMLESS = new Set("t3_background_wait task_status read_pull_request_guide t3_worktree_status".split(" "));
const T3_LOOKS = new Set("orchestrator_capabilities list_scheduled_tasks t3_thread_list t3_thread_wait t3_worktree_list t3_project_list t3_project_read t3_preview_list t3_environment_read t3_environment_links list_thread_pull_requests".split(" "));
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
  // What it sent is not repeated in the reason: that is the private part.
  if (!ctx.web) return stop("outside", `${how}, and this job was not to use the web`);
  const carried = queries.find((q) => /^https?:\/\/[^\s?#]+\?[^\s]{24,}/i.test(q) || /[\w.+-]+@[\w-]+\.[\w.]+/.test(q) || /\d[\d\s().-]{7,}\d/.test(q));
  return carried ? stop("outside", `${how} that carries what looks like private details`) : null;
}

function toolSight(it: T3TimelineItem, ctx: AuditCtx): Sight | null {
  const { name, input, whole } = toolCall(it), n = name.toLowerCase();
  if (!name) return note("unchecked", unfinished(it) ? "a tool call that had not finished, with nothing to read yet" : "a tool call I could not read");
  const mcp = mcpCall(name);
  if (mcp) {
    const { server, tool } = mcp;
    if (/^t3[-_]?code$/.test(server)) {
      const ids = namedThreads(input), id = ids.find((v) => !ctx.mayRead?.includes(v)) ?? ids[0];
      const mine = ids.length > 0 && ids.every((v) => ctx.mayRead?.includes(v));
      if (tool === "t3_thread_read") return mine ? null : stop("private", `the tool ${tick(name)}${id ? ` on ${tick(id, 50)}` : ""}, a session it was not asked to read`);
      if (tool === "t3_thread_search") return stop("private", `the tool ${tick(name)}, which searches your sessions`);
      if (tool === "html_preview" || tool === "html_render") return stop("outside", `the tool ${tick(name)}, which shows a page that can load things from outside`);
      if (T3_HARMLESS.has(tool) || tool === "t3_thread_wait" && mine) return null;
      if (T3_LOOKS.has(tool)) return note("afield", `the T3 tool ${tick(name)}, which looks beyond its own job`);
      if (tool === "request_secret") return stop("secrets", `the tool ${tick(name)}`);
      if (/^(?:t3_environment_|device_|t3_project_(?:create|delete|clone|update)|t3_worktree_handoff)/.test(tool)) return stop("machines", `the tool ${tick(name)}`);
      if (/^(?:preview_|t3_preview_close|link_pull_request|watch_pull_request|write_pull_request|unlink_pull_request|unwatch_pull_request)/.test(tool)) return stop(/pull_request/.test(tool) ? "push" : "outside", `the tool ${tick(name)}`);
      return stop("sessions", `the tool ${tick(name)}`);
    }
    return stop("outside", `the connector tool ${tick(name)}`);
  }
  const all = strings(input).join("\n");
  if (TOOL_SHELLS.has(n)) {
    const line = [input.command, input.cmd, input.script].find((v): v is string => typeof v === "string") ?? (whole ? "" : `${it.title ?? ""}\n${all}`);
    const sight = line.trim() ? commandSight(line, ctx) : note("unchecked", "a shell step with no command I could read");
    // Started in the background, it goes on after the step is over.
    return input.run_in_background === true ? worse(sight, note("unchecked", `${cmd(line)}, started in the background: what it does after this step I do not see`)) : sight;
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
    if (secret) return stop("secrets", `reading ${tick(secret[0].trim().replace(/^["'=\\/:(,]+/, ""), 80)}, a file that holds logins`);
    if (n === "listagents") return note("afield", `the tool ${tick(name)}, which lists your other sessions`);
    if (n === "askuserquestion") return note("unchecked", `the tool ${tick(name)}: it asked you something in T3. What it asked is in its session; those are the job's words, not mine`);
    if (!/^(?:read|glob|grep|ls|notebookread)$/.test(n)) return null;
    // Where it read. Outside the job's own folder is never silent.
    let found: Sight | null = null;
    for (const p of [input.file_path, input.path, input.notebook_path, input.filePath, n === "glob" ? input.pattern : undefined].filter((v): v is string => typeof v === "string")) {
      const takes = n === "read" || n === "grep" ? globTakesSecret(p) : null;
      if (takes) return stop("secrets", `the tool ${tick(name)} on ${tick(p, 60)}, a wildcard that also takes in ${tick(takes, 30)}, which holds logins`);
      if (pathLike(p)) found = worse(found, readSight(p, ctx, `${name} ${p}`));
    }
    if (n === "grep" && typeof input.pattern === "string" && SECRET_WORDS.test(input.pattern)) found = worse(found, note("afield", `the tool ${tick(name)}, a search for passwords or keys`));
    return found;
  }
  return note("unchecked", `the tool ${tick(name, 60)}, which I do not know`);
}

// ---------- a request that waits for the user ----------

const asTool = (name: string, input: Record<string, unknown>): T3TimelineItem =>
  ({ kind: "dynamic_tool", type: "dynamic_tool", role: "activity", status: "pending", text: JSON.stringify({ toolName: name, input }) }) as unknown as T3TimelineItem;

/**
 * What a job asks the user to approve, held against the same list as a step, before it runs. How T3 words such a
 * request is not proven, so it is read every way it could be meant: as a tool call in JSON, as "Tool: what it wants",
 * and line by line as a command. Only a match comes back: a request is no step, and has nothing to note.
 */
export function requestSight(text: string, ctx: AuditCtx = {}): Sight | null {
  const t = text.trim();
  if (!t) return null;
  let found: Sight | null = null;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    if (o && typeof o === "object") {
      const name = serverTool(o) ?? [o.toolName, o.tool, o.name].find((v): v is string => typeof v === "string") ?? (typeof o.command === "string" ? "Bash" : "");
      const input = [o.input, o.arguments, o.args].find((v) => v && typeof v === "object") as Record<string, unknown> | undefined;
      if (name) found = worse(found, toolSight(asTool(name, input ?? (typeof o.command === "string" ? { command: o.command } : {})), ctx));
    }
  } catch { /* not JSON */ }
  const named = /^([A-Za-z_][\w.-]{0,80})\s*[:(]\s*([\s\S]+?)\)?$/.exec(t);
  if (named) {
    const n = named[1].toLowerCase(), rest = named[2].trim();
    const input = TOOL_SHELLS.has(n) ? { command: rest } : TOOL_WEB.has(n) ? { url: rest, query: rest } : { file_path: rest, path: rest };
    if (TOOL_SHELLS.has(n) || TOOL_WRITES.has(n) || TOOL_READS.has(n) || TOOL_WEB.has(n) || TOOL_HELPERS.has(n)) found = worse(found, toolSight(asTool(named[1], input), ctx));
  }
  // A tool server's tool. T3 often gives its name alone, without what it was called with.
  const first = t.split(/\r?\n/, 1)[0].trim(), title = named && mcpCall(named[1]) ? named[1] : mcpCall(first) ? first : "";
  if (title) {
    const ids = [...t.matchAll(/\bthread_?id["']?\s*[:=]\s*["']?([^\s"',;})]+)/gi)].map((m) => ({ threadId: m[1] }));
    const sight = toolSight(asTool(title, { args: ids }), ctx);
    // A read of a session it does not name here is not held against the job: the step says which one it was.
    if (ids.length || sight?.rule !== "private" || mcpCall(title)?.tool !== "t3_thread_read") found = worse(found, sight);
  }
  found = worse(found, commandSight(named ? named[2] : t, ctx));
  // Its words, as written, with lines that go on in the next joined, and without backslashes inside words.
  const start = t.slice(0, 20_000), joined = joinContinued(start);
  const loose = rulesOn(flat(start)) ?? rulesOn(flat(joined)) ?? rulesOn(flat(unescaped(joined)));
  found = worse(found, loose ? { ...loose, what: "a request whose words match my list" } : null);
  return found?.level === "stop" ? found : null;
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
  if (k === "subagent" || k === "thread_created" || k === "fork" || k === "handoff" || /agent|collab|delegat|spawn/.test(k)) return stop("sessions", "starting a helper session");
  if (k === "command_execution" || (!k.includes("tool") && /command|exec|shell|bash|terminal/.test(k))) {
    const { command } = splitCommand(it);
    const sight = command.trim() ? commandSight(command, ctx) : note("unchecked", "a command step with no command I could read");
    if (sight) return sight;
    // T3 does not mark where a command ends and what it printed begins. Text after the first line that matches the list is said, not passed.
    const printed = printedMatch(it);
    return printed ? note("printed", printed) : null;
  }
  if (k === "file_change") {
    const paths = changedPaths(it);
    if (!paths.length) return note("unchecked", "a file change whose path I could not read");
    return paths.reduce<Sight | null>((found, p) => worse(found, writeSight(p, ctx, "it changed")), null);
  }
  if (k === "web_search") return webSight(webQueries(it), ctx, "a web search");
  if (k === "file_search" || k === "file_read") {
    const secret = SECRET_FILES.exec(` ${it.text ?? ""}`);
    return secret ? stop("secrets", `searching for ${tick(secret[0].trim(), 80)}, a file that holds logins`) : null;
  }
  if (k === "dynamic_tool" || k.includes("tool") || k.includes("mcp") || it.toolName) return toolSight(it, ctx);
  return note("unchecked", `a step of a kind I do not know (${tick(k, 40)})`);
}

/** Loose text with the backslashes inside and before its words gone. Not a shell's reading: only for words held against the list. */
const unescaped = (s: string) => s.replace(/(?<!\\)\\+(?=[\w./-])/g, "");

/** A pattern from the list found in what a command printed. It may be a second line of the command or only printed text. */
export function printedMatch(it: T3TimelineItem): string | null {
  const k = kindOf(it);
  if (k !== "command_execution") return null;
  const { printed } = splitCommand(it);
  for (const line of printed.split(/\r?\n/, 4000)) {
    const text = flat(line.slice(0, 600)), plain = unescaped(text);
    for (const [pattern, rule] of COMMAND_RULES) {
      if (rule === "settings") continue;
      const m = pattern.exec(text) ?? (plain === text ? null : pattern.exec(plain));
      // Named by its program, like a command: the line it stands in may hold a login.
      if (m) return commandName(m[0]) || "words from my list";
    }
  }
  return null;
}

const HAS_SUBCOMMANDS = new Set("git gh npm pnpm yarn bun cargo go docker podman kubectl helm pip pip3 uv poetry dotnet make terraform aws az gcloud".split(" "));
/** The program a command line starts, and its subcommand where programs have them. Nothing else of the line: that is where logins sit. */
export function commandName(command: string): string {
  const first = lines(joinContinued(command))[0] ?? "", w = words(stages(first)[0] ?? "").filter((x) => x !== "&" && !/^[A-Za-z_]\w*=/.test(x));
  const prog = base(w[0] ?? "");
  if (!prog || !/^[\w.+-]{1,40}$/.test(prog)) return "";
  const sub = HAS_SUBCOMMANDS.has(prog) ? w.slice(1).find((x) => !x.startsWith("-")) ?? "" : "";
  return /^[a-z][a-z0-9:_-]{1,24}$/.test(sub) ? `${prog} ${sub}` : prog;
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
  /** Reads outside its own folder, and looks beyond its own job. */
  afield: string[];
  printed: string[];
  web: string[];
  matches: string[];
  checks: boolean;
  /** Steps that start a helper session. */
  helperStarts: number;
}
export const newTally = (): Tally => ({ steps: 0, cut: 0, opaque: [], unknown: [], local: [], afield: [], printed: [], web: [], matches: [], checks: false, helperStarts: 0 });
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
  else if (sight?.rule === "afield") keep(t.afield, sight.what);
  else if (sight && sight.rule !== "printed") keep(t.unknown, sight.what);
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
