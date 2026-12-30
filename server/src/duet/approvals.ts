/**
 * Answers a T3 approval for the user, from a tap in Zeus. See docs/in-zeus-approvals.md.
 *
 * `answer` has one caller, approvalsRoute.ts, which asks for the browser's sign-in. Never call it from anything a model
 * can reach, and never log anything here: what passes through is a credential or a command.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APPROVAL_SCOPES, ApprovalClientError, ApprovalConnection, exchangeForApprovals, isLoopback, readProjection, readTurnItem, respond, TROUBLE_WORDS } from "../t3/approvalClient.js";
import { whereIs } from "../t3/computerIds.js";
import { createLocalPairingCode, localT3Sessions, revokeLocalT3Session } from "../t3/oauth.js";
import type { DuetCard, T3ConnectionConfig } from "../types.js";
import { readLive, sameAsCard, type CallPart, type LiveApproval } from "./approvalCall.js";
import { showHidden } from "./visibleText.js";

const LABEL = "Zeus approvals";
const FILE = "approvals-token.json";
/** Within this long of its end, a tap renews the credential, and tries that once an hour. */
const RENEW_MS = 7 * 24 * 3600_000;
const RENEW_AGAIN_MS = 3600_000;
const RECHECK_MS = 5 * 60_000;

/** What the page is told. Never anything of the credential itself. */
export interface ApprovalsStatus {
  state: "off" | "ready" | "trouble";
  /** One plain sentence for a card or Settings. */
  note: string;
  expiresAt?: string;
}

export interface ApprovalReview {
  title: string;
  kind: string;
  app?: string;
  /** What T3 says on its own card, where that is more than the call itself. */
  says?: string;
  warnings: string[];
  parts: Array<CallPart & { hidden: number; lines: number }>;
  canAllow: boolean;
  canDeny: boolean;
  /** Why it can't be allowed here. */
  missing?: string;
  seen: string;
}

export type ApprovalDecision = "allow_once" | "deny";
export interface ApprovalResult { done: "allowed" | "denied" | "closed"; note: string }

export class ApprovalRefusal extends Error {
  constructor(readonly status: number, message: string, readonly code: "gone" | "changed" | "trouble" | "refused" | "busy" | "unsure" = "refused") {
    super(message);
    this.name = "ApprovalRefusal";
  }
}

/** Which T3 it belongs to: by its id, or by its address where T3 gave Zeus no id. */
interface Credential { version: 1; accessToken: string; expiresAt: string; origin: string; environmentId?: string; sessionId?: string }
type OpenCard = DuetCard & { threadId: string; requestId: string };

export interface ApprovalsHost {
  dir: string;
  connection: () => T3ConnectionConfig | null;
  card: (cardId: string) => DuetCard | null;
  close: (card: OpenCard, status: "approved" | "denied" | "resolved", note: string) => void;
  changed: () => void;
}

/** T3's command line. Replaceable in tests, which must not touch the real one. */
export interface ApprovalsCli {
  mint: () => Promise<string>;
  sessions: () => Promise<string[]>;
  revoke: (sessionId: string) => Promise<void>;
}

const realCli: ApprovalsCli = {
  mint: () => createLocalPairingCode(LABEL, APPROVAL_SCOPES),
  sessions: localT3Sessions,
  revoke: revokeLocalT3Session,
};

const OFF_NOTE = "Turn on approvals in Settings to answer this here.";
const REMOTE_NOTE = "This session runs on another computer, so it can only be answered in T3.";

export class Approvals {
  cli: ApprovalsCli = realCli;
  /** How long T3 may take over one step. Replaceable in tests. */
  timeoutMs = 15_000;
  private credential: Credential | null;
  private trouble: string | null = null;
  private checkedAt = 0;
  private renewTriedAt = 0;
  private checking = false;
  private settingUp = false;
  private readonly busy = new Set<string>();

  constructor(private readonly host: ApprovalsHost) {
    this.credential = this.load();
  }

  // ---- the credential ----

  private get file(): string {
    return path.join(this.host.dir, FILE);
  }

  private load(): Credential | null {
    try {
      const c = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<Credential>;
      return typeof c.accessToken === "string" && c.accessToken && typeof c.expiresAt === "string" && Number.isFinite(Date.parse(c.expiresAt)) ? c as Credential : null;
    } catch {
      return null;
    }
  }

  private keep(c: Credential): void {
    const tmp = `${this.file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(c), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      fs.rmSync(tmp, { force: true });
      throw new ApprovalRefusal(500, "Zeus could not save the permission on this computer.", "trouble");
    }
    this.credential = c;
  }

  /** Where T3 is, when it is on this computer. */
  private origin(): string | null {
    const c = this.host.connection();
    return c?.mode === "local" && isLoopback(c.origin) ? c.origin : null;
  }

  /** What is wrong that can be told without asking T3. */
  private plainTrouble(): string | null {
    const c = this.credential, environment = this.host.connection()?.environmentId;
    if (!this.origin()) return "Approvals can be answered here only while Zeus is connected to T3 on its own computer.";
    if (c?.environmentId && !environment) return "Zeus doesn't know yet which T3 it is connected to. Try again in a moment.";
    if (c && (c.environmentId ? c.environmentId !== environment : c.origin !== this.origin())) return "Zeus is connected to a different T3 than the one approvals were turned on for. Turn them on again in Settings.";
    return c && Date.parse(c.expiresAt) <= Date.now() ? TROUBLE_WORDS.expired : null;
  }

  status(): ApprovalsStatus {
    const c = this.credential;
    if (!c) return { state: "off", note: OFF_NOTE };
    const note = this.plainTrouble() ?? this.trouble;
    return { state: note ? "trouble" : "ready", note: note ?? "", expiresAt: c.expiresAt };
  }

  /** Turns approvals on. Without a code, T3's command line on this computer makes one. */
  connect(code?: string): Promise<ApprovalsStatus> {
    return this.once(() => this.pair(code));
  }

  private async once<T>(work: () => Promise<T>): Promise<T> {
    if (this.settingUp) throw new ApprovalRefusal(409, "Approvals are already being set up. Try again in a moment.", "busy");
    this.settingUp = true;
    try { return await work(); } finally { this.settingUp = false; }
  }

  private async pair(code?: string): Promise<ApprovalsStatus> {
    const origin = this.origin();
    if (!origin) throw new ApprovalRefusal(400, "Connect Zeus to T3 on this computer first.", "trouble");
    const before = await this.cli.sessions().catch(() => null);
    let one = code?.trim() ?? "";
    if (!one) {
      try { one = await this.cli.mint(); } catch {
        // What the command line printed may hold a code, so none of it is passed on.
        throw new ApprovalRefusal(502, "Zeus could not get a code from T3 by itself. Make a pairing code in T3 under Settings → Connections and paste it here.", "trouble");
      }
    }
    // T3 doesn't say which of its signed-in clients a token belongs to. It is the one that wasn't there before.
    const added = async () => {
      const now = before && await this.cli.sessions().then((all) => all.filter((id) => !before.includes(id)), () => null);
      return now?.length === 1 ? now[0] : undefined;
    };
    let token, issued = false;
    try {
      token = await exchangeForApprovals(origin, one, this.timeoutMs, () => { issued = true; });
      // Tried before it is kept, so "on" always means it worked once.
      await this.probe(origin, token.accessToken);
    } catch (err) {
      // Not kept here, so it shouldn't stay good in T3 either.
      const unwanted = issued ? await added() : undefined;
      if (unwanted) await this.cli.revoke(unwanted).catch(() => {});
      throw this.refusal(err);
    }
    const mine = await added();
    const old = this.credential?.sessionId, environmentId = this.host.connection()?.environmentId;
    this.keep({ version: 1, origin, ...token, ...(environmentId ? { environmentId } : {}), ...(mine ? { sessionId: mine } : {}) });
    this.trouble = null;
    this.checkedAt = Date.now();
    if (old) await this.cli.revoke(old).catch(() => {});
    this.host.changed();
    return this.status();
  }

  /** Opens the door and asks for a session that doesn't exist: a plain "no" shows T3 still speaks the same way. */
  private async probe(origin: string, token: string): Promise<void> {
    const c = await ApprovalConnection.open(origin, token, this.timeoutMs);
    try {
      await readProjection(c, `zeus-check-${crypto.randomUUID()}`);
    } catch (err) {
      if (err instanceof ApprovalClientError && err.code === "refused") return;
      throw err;
    } finally {
      c.close();
    }
    throw new ApprovalClientError("protocol", TROUBLE_WORDS.protocol);
  }

  async check(): Promise<ApprovalsStatus> {
    const origin = this.origin(), token = this.credential?.accessToken;
    if (origin && token && !this.plainTrouble()) {
      const trouble = await this.probe(origin, token).then(() => null, (err) => this.refusal(err).message);
      // Turned off or renewed meanwhile: this answer is about something else.
      if (this.credential?.accessToken === token) this.setTrouble(trouble);
    }
    return this.status();
  }

  /** Called while a card waits, so what it offers is true before it is tapped. Never signs in by itself. */
  look(): void {
    if (!this.credential || this.checking || Date.now() - this.checkedAt < RECHECK_MS) return;
    this.checking = true;
    this.checkedAt = Date.now();
    void this.check().catch(() => {}).finally(() => { this.checking = false; });
  }

  private setTrouble(trouble: string | null): void {
    this.checkedAt = Date.now();
    if (this.trouble === trouble) return;
    this.trouble = trouble;
    this.host.changed();
  }

  /** Forgets the credential here first, then has T3 revoke it. */
  disconnect(): Promise<ApprovalsStatus & { revoked: boolean }> {
    return this.once(async () => {
      const had = this.credential;
      fs.rmSync(this.file, { force: true });
      this.credential = null;
      this.trouble = null;
      this.host.changed();
      const revoked = !had || (had.sessionId ? await this.cli.revoke(had.sessionId).then(() => true, () => false) : false);
      return { ...this.status(), revoked };
    });
  }

  // ---- one request ----

  /** Everything that must be true before T3 is asked anything. */
  private take(cardId: string): OpenCard {
    const card = this.host.card(cardId);
    if (!card) throw new ApprovalRefusal(404, "This card is gone.", "gone");
    if (card.kind !== "t3_question" || card.wait !== "approval") throw new ApprovalRefusal(403, "Only an approval can be answered here. Answer this one in T3.");
    if (card.status !== "pending") throw new ApprovalRefusal(409, "This request is already closed.", "gone");
    if (!card.threadId || !card.requestId) throw new ApprovalRefusal(403, "Answer this one in T3.");
    if (whereIs(card.threadId).environmentId) throw new ApprovalRefusal(403, REMOTE_NOTE);
    return card as OpenCard;
  }

  private async open(): Promise<{ c: ApprovalConnection; token: string }> {
    const line = await this.dial();
    const left = Date.parse(this.credential?.expiresAt ?? "") - Date.now();
    if (!(left < RENEW_MS) || Date.now() - this.renewTriedAt < RENEW_AGAIN_MS) return line;
    // Near its end, and T3 has just taken it. One that ran out or was revoked never gets here: only the user turns
    // that on again.
    this.renewTriedAt = Date.now();
    const renewed = await this.connect().then(() => true, () => false);
    if (!renewed) return line;
    this.renewTriedAt = 0;
    line.c.close();
    return this.dial();
  }

  private async dial(): Promise<{ c: ApprovalConnection; token: string }> {
    const trouble = this.plainTrouble(), origin = this.origin(), token = this.credential?.accessToken;
    // Trouble from an earlier try may be over by now, so only what can be told without asking stops here.
    if (!token) throw new ApprovalRefusal(409, OFF_NOTE, "trouble");
    if (trouble || !origin) throw new ApprovalRefusal(409, trouble ?? OFF_NOTE, "trouble");
    try {
      const c = await ApprovalConnection.open(origin, token, this.timeoutMs);
      if (this.credential?.accessToken === token) this.setTrouble(null);
      return { c, token };
    } catch (err) {
      throw this.remember(err);
    }
  }

  private refusal(err: unknown): ApprovalRefusal {
    if (err instanceof ApprovalRefusal) return err;
    if (err instanceof ApprovalClientError) return err.code === "refused" ? new ApprovalRefusal(400, err.message) : new ApprovalRefusal(502, err.message, "trouble");
    return new ApprovalRefusal(500, "Something went wrong in Zeus. Answer this one in T3.", "trouble");
  }

  /** As `refusal`, and keeps trouble in mind so that the cards say it. */
  private remember(err: unknown): ApprovalRefusal {
    if (err instanceof ApprovalClientError && err.code !== "refused") this.setTrouble(err.message);
    return this.refusal(err);
  }

  private async read(c: ApprovalConnection, card: OpenCard): Promise<LiveApproval | null> {
    try {
      return await readLive(await readProjection(c, card.threadId), card.threadId, card.requestId, (id) => readTurnItem(c, card.threadId, id));
    } catch (err) {
      throw this.remember(err);
    }
  }

  private closeAsFound(card: OpenCard, live: LiveApproval): string {
    const note = live.status === "resolved" ? "Answered in T3." : "No longer open in T3.";
    this.host.close(card, "resolved", note);
    return note;
  }

  /** Reads the request, and refuses one that is over or is not what the card shows. */
  private async current(c: ApprovalConnection, card: OpenCard): Promise<LiveApproval> {
    const live = await this.read(c, card);
    if (!live) throw new ApprovalRefusal(409, "T3 no longer has this request. Look in the session.", "gone");
    if (live.status !== "pending") throw new ApprovalRefusal(409, this.closeAsFound(card, live), "gone");
    if (!live.waiting || !live.answerable) throw new ApprovalRefusal(409, "T3 can't pass an answer to this session any more. Look in the session.");
    if (!sameAsCard(live, card.metadata ?? {})) throw new ApprovalRefusal(409, "What T3 shows now is not what this card shows. Answer this one in T3.");
    return live;
  }

  async review(cardId: string): Promise<ApprovalReview> {
    const card = this.take(cardId);
    const { c } = await this.open();
    try {
      const live = await this.current(c, card);
      const plain = (t: string) => showHidden(t).text;
      const says = [live.prompt, live.reason].filter((t) => t.trim() && !live.parts.some((p) => p.text === t)).join("\n");
      return {
        title: plain(live.title), kind: live.kind, ...(live.app ? { app: plain(live.app) } : {}), ...(says ? { says: plain(says) } : {}),
        warnings: live.warnings.map(plain),
        parts: live.parts.map((p) => {
          const { text, hidden } = showHidden(p.text);
          return { label: p.label, text, hidden, lines: text.split("\n").length };
        }),
        canAllow: live.canAllow, canDeny: live.canDeny, ...(live.missing ? { missing: live.missing } : {}), seen: live.seen,
      };
    } finally {
      c.close();
    }
  }

  /** The user's tap. `seen` names exactly what was on the screen when it was made. */
  async answer(cardId: string, decision: ApprovalDecision, seen: string): Promise<ApprovalResult> {
    if (decision !== "allow_once" && decision !== "deny") throw new ApprovalRefusal(400, "Say allow_once or deny.");
    const card = this.take(cardId);
    const key = JSON.stringify([card.threadId, card.requestId]);
    if (this.busy.has(key)) throw new ApprovalRefusal(409, "Your answer is already on its way.", "busy");
    this.busy.add(key);
    try {
      return await this.send(card, decision, seen);
    } finally {
      this.busy.delete(key);
    }
  }

  private async send(card: OpenCard, decision: ApprovalDecision, seen: string): Promise<ApprovalResult> {
    const allow = decision === "allow_once", wire = allow ? "accept" as const : "decline" as const;
    const done = (confirmed = true): ApprovalResult => {
      // Without T3's receipt, its record says what was decided but not from where.
      const note = (allow ? "Allowed" : "Denied") + (confirmed ? " in Zeus." : ", as T3 recorded it.");
      this.host.close(card, allow ? "approved" : "denied", note);
      return { done: allow ? "allowed" : "denied", note };
    };
    const { c, token } = await this.open();
    try {
      const live = await this.current(c, card);
      if (live.seen !== seen) throw new ApprovalRefusal(409, "The request changed while you were reading it. Look at it again.", "changed");
      if (allow ? !live.canAllow : !live.canDeny) throw new ApprovalRefusal(403, (allow && live.missing) || "T3 doesn't offer this answer here. Answer this one in T3.");
      // While T3 was asked, the card can have closed, and approvals can have been turned off.
      this.take(card.id);
      if (this.credential?.accessToken !== token || this.plainTrouble()) throw new ApprovalRefusal(409, this.status().note || "Approvals were set up again meanwhile. Look at it again.", "trouble");
      try {
        await respond(c, { commandId: `zeus-approval-${crypto.randomUUID()}`, threadId: card.threadId, requestId: live.requestId, decision: wire });
      } catch (err) {
        return await this.whatHappened(card, live.requestId, wire, done, err);
      }
      return done();
    } finally {
      c.close();
    }
  }

  /** The answer was not confirmed. T3's own record says whether it counted. Nothing is sent again by itself. */
  private async whatHappened(card: OpenCard, requestId: string, wire: string, done: (confirmed: boolean) => ApprovalResult, err: unknown): Promise<ApprovalResult> {
    // T3 said no, or nothing was heard. Only in the second case can the answer have counted.
    const refused = err instanceof ApprovalClientError && (err.code === "refused" || err.code === "unauthorized");
    let now: LiveApproval | null = null;
    try {
      const { c } = await this.dial();
      try { now = await this.read(c, card); } finally { c.close(); }
    } catch { /* still not known */ }
    if (now?.requestId === requestId && now.status !== "pending") {
      if (!refused && now.status === "resolved" && now.decision === wire) return done(false);
      return { done: "closed", note: this.closeAsFound(card, now) };
    }
    if (refused) throw err.code === "unauthorized" ? this.remember(err) : new ApprovalRefusal(409, "T3 did not take the answer. Answer this one in T3.");
    throw new ApprovalRefusal(502, now
      ? "T3 had not taken your answer a moment ago. Check the session before you answer again."
      : "The connection to T3 dropped. Your answer may or may not have arrived, so check the session.", "unsure");
  }
}
