/** Works out, from T3's own state of a session, what an open approval would let happen. No I/O here. */
import crypto from "node:crypto";
import { readApproval, redactSecrets } from "./commandSentence.js";

type Row = Record<string, unknown>;
const row = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? v as Row : {});
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(row) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The most text of a call that can still be read through on a phone. Longer ones are allowed in T3. */
export const REVIEW_LIMIT = 20_000;
const LINE_LIMIT = 300;
/** T3's own mark where it leaves out part of a long text. */
const TRUNCATED = /output truncated for transport/;

export interface CallPart { label: string; text: string }

export interface LiveApproval {
  requestId: string;
  status: string;
  decision: string;
  /** Whether an answer could still reach the session. */
  answerable: boolean;
  /** Whether the item on the card still waits. */
  waiting: boolean;
  kind: string;
  title: string;
  app: string;
  /** What T3 wrote on its own card. */
  prompt: string;
  reason: string;
  warnings: string[];
  canAllow: boolean;
  canDeny: boolean;
  /** Everything known of the call, and why that is not all of it, if so. */
  parts: CallPart[];
  missing: string;
  /** The text T3's MCP gives for this approval, from which the card was made. */
  cardText: string;
  /** Changes when anything the user was shown changes. */
  seen: string;
}

const NOT_WHOLE = "T3 doesn't show Zeus the whole of what this would do, so it can only be allowed in T3.";
const TOO_LONG = "This is too long to check on this card, so it can only be allowed in T3.";
const NO_OPTION = "T3 doesn't offer “allow once” for this one, so it can only be allowed in T3.";
const OTHER_KIND = "This is not a command or a file change, so it can only be allowed in T3.";

/** What kind of tool entry can stand behind each kind of approval. */
const SHOWN_BY = new Map<string, string[]>([
  ["command", ["command_execution", "dynamic_tool"]],
  ["file-change", ["file_change", "dynamic_tool"]],
  ["file-read", ["dynamic_tool", "command_execution"]],
]);

/** The tool's own entry in the session: the only place the exact call is written. */
function toolItem(items: Row[], approval: Row, request: Row): Row | null {
  const ref = row(approval.nativeItemRef), native = row(request.nativeRequestRef);
  // An approval for a step inside a call names itself. Which step it is, T3 doesn't say.
  if (!str(ref.nativeId) || !str(ref.driver) || native.nativeId !== ref.nativeId || native.driver !== ref.driver) return null;
  const found = items.filter((i) => {
    const r = row(i.nativeItemRef);
    return i.id !== approval.id && r.nativeId === ref.nativeId && r.driver === ref.driver && i.threadId === approval.threadId
      && (!i.providerTurnId || !approval.providerTurnId || i.providerTurnId === approval.providerTurnId)
      && ["command_execution", "dynamic_tool", "file_change"].includes(str(i.type));
  });
  return found.length === 1 && ["pending", "running", "waiting"].includes(str(found[0].status)) ? found[0] : null;
}

/** Whether a detail asked for by itself is of the very call it was asked for. */
const sameCall = (a: Row, b: Row) => row(a.nativeItemRef).nativeId === row(b.nativeItemRef).nativeId && row(a.nativeItemRef).driver === row(b.nativeItemRef).driver
  && (["providerTurnId", "status", "toolName", "fileName"] as const).every((key) => (a[key] ?? null) === (b[key] ?? null));

/** The call in full, or null where any of it is missing. */
function describe(item: Row): CallPart[] | null {
  if (item.type === "command_execution") {
    const input = str(item.input);
    // Without a command, T3 fills in the tool's title.
    if (!input.trim() || input === item.title || /^(?:command|monitor|terminal)$/i.test(input.trim())) return null;
    return [{ label: "Command", text: input }];
  }
  if (item.type === "dynamic_tool") {
    const input = row(item.input);
    if (!str(item.toolName).trim() || !Object.keys(input).length || input.truncated === true) return null;
    return [{ label: "Tool", text: str(item.toolName) }, { label: "Input", text: JSON.stringify(input, null, 2) }];
  }
  if (item.type === "file_change") {
    const changes = rows(item.changes);
    const change = str(item.diffStr) ? [{ label: "Change", text: str(item.diffStr) }]
      : typeof item.oldStr === "string" && typeof item.newStr === "string" ? [{ label: "Old text", text: item.oldStr }, { label: "New text", text: item.newStr }] : [];
    // T3 keeps the text of the first file only.
    if (!str(item.fileName) || !change.length || changes.length > 1) return null;
    const what = changes[0] ? [str(changes[0].operation), str(changes[0].oldPath) && `${str(changes[0].oldPath)} →`, str(changes[0].path)].filter(Boolean).join(" ") : "";
    return [{ label: "File", text: str(item.fileName) }, ...(what ? [{ label: "What", text: what }] : []), ...change];
  }
  return null;
}

/** Reads one approval out of a session's state. Null when T3 no longer knows it. */
export async function readLive(projection: unknown, threadId: string, itemId: string, whole: (itemId: string) => Promise<unknown>): Promise<LiveApproval | null> {
  const p = row(projection), items = rows(p.turnItems);
  if (row(p.thread).id !== threadId) return null;
  const item = items.find((i) => i.id === itemId);
  if (!item || item.type !== "approval_request" || item.threadId !== threadId || !str(item.requestId)) return null;
  const request = rows(p.runtimeRequests).find((r) => r.id === item.requestId);
  if (!request) return null;

  const kind = str(request.kind), shownBy = SHOWN_BY.get(kind);
  const options = Array.isArray(item.options) ? rows(item.options) : null;
  const offers = (decision: string) => !options || options.some((o) => o.decision === decision);
  let tool = shownBy ? toolItem(items, item, request) : null;
  if (tool && !shownBy!.includes(str(tool.type))) tool = null;
  // A session's state leaves out the text of changes and of long inputs. Both can be asked for by themselves.
  if (tool && request.status === "pending" && (tool.type === "file_change" || row(tool.input).truncated === true)) {
    const { id, type, title } = tool, full = row(row(await whole(str(id))).item);
    tool = full.id === id && full.type === type && full.threadId === threadId && sameCall(full, tool) ? { ...full, title } : null;
  }
  const call = tool ? describe(tool) : null;
  const long = (call ?? []).reduce((n, c) => n + c.text.length, 0) > REVIEW_LIMIT
    || (call ?? []).reduce((n, c) => n + c.text.split(/\r\n|\r|\n/).length, 0) > LINE_LIMIT;
  const missing = !shownBy ? OTHER_KIND
    : !call || call.some((c) => TRUNCATED.test(c.text)) ? NOT_WHOLE
    : long ? TOO_LONG
    : !offers("accept") ? NO_OPTION : "";

  const live = {
    requestId: str(request.id), kind, title: str(item.title), app: str(item.appName), prompt: str(item.prompt), reason: str(item.reason),
    warnings: (options ?? []).filter((o) => o.decision === "accept" || o.decision === "decline").map((o) => str(o.warning)).filter(Boolean),
    canAllow: !missing, canDeny: offers("decline"), missing,
    parts: (call ?? []).map((c) => (long ? { ...c, text: c.text.slice(0, REVIEW_LIMIT) } : c)),
  };
  const capability = row(request.responseCapability);
  return {
    ...live,
    status: str(request.status), decision: str(request.decision),
    answerable: capability.type === "live",
    waiting: item.status === "waiting" && (item.requestKind === undefined || item.requestKind === kind),
    cardText: [item.prompt ?? item.requestKind, item.reason].filter((t) => typeof t === "string").join("\n"),
    seen: crypto.createHash("sha256").update(JSON.stringify([threadId, itemId, live, call, options, request.nativeRequestRef, capability, request.createdAt])).digest("hex"),
  };
}

/** Whether the card was made from the request as it stands now. */
export function sameAsCard(live: LiveApproval, card: { command?: unknown; reason?: unknown; cut?: unknown }): boolean {
  if (typeof card.command !== "string") return false;
  if (card.cut === true) {
    return card.command.length > 0 && redactSecrets(live.cardText.replace(/\r\n?/g, "\n")).replace(/^\n+/, "").startsWith(card.command);
  }
  const now = readApproval(live.cardText);
  return !now.cut && now.command === card.command && (now.reason ?? "") === (typeof card.reason === "string" ? card.reason : "");
}
