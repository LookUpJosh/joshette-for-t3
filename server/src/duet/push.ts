import { createHash, randomUUID } from "node:crypto";
import * as webpush from "web-push";
import type { PushSubscription } from "web-push";
import type { DuetStore } from "../store/db.js";

// Apple rejects localhost contact identities with 403 BadJwtToken.
// Use a stable HTTPS project contact without exposing the private tailnet host.
const PUSH_CONTACT = process.env.ZEUS_PUSH_CONTACT?.trim() || "https://github.com/LookUpJosh/joshette-for-t3";

type AlertKind = "question" | "secret" | "approval" | "finished" | "failed" | "reply" | "notice" | "test";
/** What became of one alert on one device. Never holds its text, or anything that identifies the device. */
export interface AlertRecord {
  id: string;
  kind: AlertKind;
  test: boolean;
  queued: string;
  /** The provider took it. That does not mean the phone got it: Apple also accepts alerts for a removed app. */
  accepted?: string;
  /** The phone's worker ran, and iOS took the alert to show. */
  received?: string;
  displayed?: string;
  /** The phone could not reach Zeus at the time, and said so when the app was next opened. */
  late?: boolean;
  error?: string;
  skipped?: "answered" | "expired" | "turned off" | "seen";
}
type Device = PushSubscription & {
  /** Short random name. The phone gets it with each alert, so a receipt says which device it came from. */
  ref: string;
  /** Which iPhone, by screen size only. Two Home Screen icons on one phone have the same. */
  phone?: string;
  added?: string;
  /** The last time the app on that device said this registration is its own. */
  seen?: string;
  history: AlertRecord[];
};
type Notice = {
  questionId?: string; id: string; title: string; body: string; threadId: string; failed: boolean; kind?: AlertKind;
  /**
   * The message in a chat this alert is about, for "reply" and "notice". It is not sent once that message was read,
   * and it waits while a device shows that chat. Only the chat's id goes to the phone.
   */
  reply?: { channelId: string; messageId: string };
};
const HISTORY = 20;
/** Tests and benches never reach a real push provider: there the sender only says yes. */
const pretendSend = (async () => ({ statusCode: 201, body: "", headers: {} })) as unknown as typeof webpush.sendNotification;
const defaultSend = () => process.env.ZEUS_PUSH_FAKE === "1" || process.env.NODE_TEST_CONTEXT ? pretendSend : webpush.sendNotification;
const hashed = (endpoint: string) => createHash("sha256").update(endpoint).digest("base64url");
export interface PushState {
  keys: ReturnType<typeof webpush.generateVAPIDKeys>;
  devices: Device[];
  /** Icons whose alerts moved to another icon on the same phone. `id` is a hash of the endpoint. */
  moved?: Array<{ id: string; phone: string }>;
  /**
   * `held`: it has waited at least once for a device that showed the chat. `retryAt`: not before then, after a try
   * that did not get through. `queued`: when it was written.
   */
  queue: Array<{ notice: Notice; endpoint: string; expires: number; attempts: number; held?: boolean; retryAt?: number; queued?: string }>;
}

export class SessionPush {
  private sending = false;
  private wake: ReturnType<typeof setTimeout> | undefined;
  private born = Date.now();
  /**
   * Until when a device has this chat on screen, or 0. A phone that is put away without saying so counts as showing
   * it for a while yet, so an alert about that chat waits: read in the meantime, it is dropped, and otherwise it
   * goes out when nobody shows the chat any more.
   */
  watchedUntil: (channelId: string) => number = () => 0;
  /** After a restart nobody has said yet what they show. An alert that was waiting gives them this long to say so. */
  graceMs = 25_000;
  /** Until then nobody can be expected to have said what they show, because Zeus has only just started. */
  private settling = 0;
  /** The wait after a try that did not get through. It doubles each time, up to `retryMaxMs`. */
  retryMs = 5000;
  retryMaxMs = 5 * 60_000;
  /** Why the last try of a waiting alert did not get through. */
  private lastError = new WeakMap<object, string>();
  /** The queue as it was last written to disk, so a check that changes nothing writes nothing. */
  private written = "";
  constructor(private store: DuetStore, private send = defaultSend()) {}

  /**
   * Zeus has started. The pages that are open say again within `graceMs` which chat they show. Until then a reply's
   * alert waits like one for a chat on screen, or it would go out to a user who is looking at that very reply.
   */
  started() { this.settling = Date.now() + this.graceMs; }

  stop() { clearTimeout(this.wake); }

  private get data(): PushState {
    const state = this.store.getState();
    if (!state.push) {
      state.push = { keys: webpush.generateVAPIDKeys(), devices: [], queue: [] };
      this.store.flush();
    }
    return this.upgrade(state.push);
  }

  /** Registrations saved before devices had names and histories. */
  private upgrade(push: PushState): PushState {
    for (const d of push.devices as Array<Device & { last?: Partial<AlertRecord> & { id: string } }>) {
      d.ref ??= randomUUID().slice(0, 8);
      d.history ??= [];
      if (d.last) {
        d.history.push({ kind: d.last.test ? "test" : "finished", test: false, queued: d.last.accepted ?? "", ...d.last });
        delete d.last;
      }
    }
    // A queue from the build that called it `next`.
    for (const job of (push.queue ?? []) as Array<PushState["queue"][number] & { next?: number }>) {
      if (job.next === undefined) continue;
      job.retryAt = Math.max(job.retryAt ?? 0, job.next);
      delete job.next;
    }
    return push;
  }

  get publicKey() { return this.data.keys.publicKey; }

  remove(endpoint?: string) {
    const data = this.data;
    data.devices = data.devices.filter(d => endpoint && d.endpoint !== endpoint);
    data.queue = data.queue.filter(job => endpoint && job.endpoint !== endpoint);
    this.store.flush();
  }

  /** `id`: the alert whose line is wanted, instead of the newest one. */
  status(endpoint: string, id?: string) {
    const device = this.store.getState().push && this.data.devices.find(d => d.endpoint === endpoint);
    return { registered: !!device, ref: device?.ref, last: id ? device?.history.find(a => a.id === id) : device?.history.at(-1) };
  }

  /** The app on a device is open and says which registration is its own. */
  seen(endpoint: unknown) {
    const device = this.store.getState().push && this.data.devices.find(d => d.endpoint === endpoint);
    if (!device) return;
    device.seen = new Date().toISOString();
    this.store.scheduleSave();
  }

  /** A device's worker reports on an alert, at once or when the app is next opened. */
  acknowledge(raw: unknown) {
    const { id, device: ref, received, displayed, error, late } = (raw ?? {}) as Record<string, unknown>;
    if (!this.store.getState().push || typeof id !== "string") return;
    // One that is still in the queue got there too: the provider's answer to that try was lost.
    const waiting = this.data.queue.filter(job => job.notice.id === id);
    const holders = this.data.devices.filter(d => d.history.some(a => a.id === id) || waiting.some(job => job.endpoint === d.endpoint));
    // A worker from before devices had names cannot say which one it is, so it counts only when there is no doubt.
    const device = typeof ref === "string" ? holders.find(d => d.ref === ref) : holders.length === 1 ? holders[0] : undefined;
    if (!device) return;
    const now = new Date(), job = waiting.find(j => j.endpoint === device.endpoint);
    let record = device.history.find(a => a.id === id);
    if (job) {
      record = this.record(device, job.notice, false, job.queued);
      record.accepted ??= now.toISOString();
      this.data.queue = this.data.queue.filter(j => j !== job);
    }
    if (!record) return;
    const time = (v: unknown) => {
      const t = typeof v === "number" ? new Date(v) : now;
      return (t.getTime() > 0 && t <= now ? t : now).toISOString();
    };
    record.received ??= time(received);
    if (typeof error === "string" && error) record.error = "display " + error.replace(/[^A-Za-z]/g, "").slice(0, 40);
    else record.displayed ??= time(displayed);
    if (late === true) record.late = true;
    this.store.scheduleSave();
  }

  /**
   * The alert's line in a device's history. There is one only once the alert was sent, or given up for good for a
   * reason other than having been read: the history is short, and what never concerned the phone has no place in it.
   */
  private record(device: Device, notice: Notice, test = false, queued = new Date().toISOString()): AlertRecord {
    let record = device.history.find(a => a.id === notice.id);
    if (!record) {
      record = { id: notice.id, kind: test ? "test" : notice.kind ?? (notice.questionId ? "question" : notice.failed ? "failed" : "finished"),
        test, queued };
      device.history = [...device.history, record].slice(-HISTORY);
    }
    return record;
  }

  /** What went wrong with a try, in a few safe words. */
  private reason(e: unknown): string {
    const failure = e as { statusCode?: number; body?: string };
    if (failure.statusCode === 403) {
      try {
        if (JSON.parse(failure.body ?? "{}").reason === "BadJwtToken") return "403 BadJwtToken";
      } catch { /* Never expose raw provider responses or subscription URLs. */ }
    }
    return String(failure.statusCode ?? "network");
  }

  /** One try. It throws when the provider did not take it, and writes nothing down then: the caller knows whether that is final. */
  private async deliver(device: Device, notice: Notice, ttl: number, test = false, queued?: string) {
    const { kind: _kind, reply: _reply, ...shown } = notice;
    // The icon's number as it is now, not as it was when the alert was written. The phone shows it as it is.
    const { count: badge, rev: badgeRev } = this.store.badge();
    // Which chat to open on a tap: its id, never its name, and it is not among the words shown.
    const channelId = notice.reply?.channelId;
    await this.send({ endpoint: device.endpoint, keys: device.keys }, JSON.stringify({ ...shown, device: device.ref, badge, badgeRev, channelId }), {
      vapidDetails: { subject: PUSH_CONTACT, ...this.data.keys },
      TTL: ttl, timeout: 10000, urgency: "high",
    });
    const last = this.record(device, notice, test, queued);
    delete last.error;
    delete last.skipped;
    last.accepted = new Date().toISOString();
    this.store.scheduleSave();
  }

  /** The alert is given up for good on this device, and why. */
  private givenUp(device: Device, notice: Notice, patch: Partial<AlertRecord>, test = false, queued?: string) {
    const last = this.record(device, notice, test, queued);
    if (!last.accepted) Object.assign(last, patch);
    this.store.scheduleSave();
  }

  async test(endpoint: string) {
    const device = this.store.getState().push && this.data.devices.find(d => d.endpoint === endpoint);
    if (!device) throw Error("Device not registered. Enable session alerts again.");
    if (!this.store.getState().settings.browserNotifications) throw Error("Enable browser notifications first.");
    const notice = { id: randomUUID(), title: "Test alert", body: "Zeus can reach this device.", threadId: "", failed: false };
    try {
      await this.deliver(device, notice, 120, true);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      this.givenUp(device, notice, { error: this.reason(e) }, true);
      if (code === 410 || code === 404) {
        this.remove(endpoint);
        throw Error("Subscription expired. Turn alerts off and back on.");
      }
      if (code === 403) {
        throw Error("Push provider rejected Zeus sender authentication (" + this.reason(e) +
          "). Check the server contact URL and clock. Leave device alerts enabled.");
      }
      throw Error("Push provider failed (" + (code ?? "network") + "). Check server connectivity and retry.");
    }
    // Its own line: another alert may have gone out to this device meanwhile.
    return this.status(endpoint, notice.id);
  }

  /**
   * `phone` says which iPhone this is, `auto` that the app did this by itself on opening. One phone gets each alert
   * once: the icon where alerts were turned on last has them. Apple goes on accepting alerts for a deleted icon, so
   * waiting for an error would leave it here for good. An icon that lost them never takes them back by itself.
   * Returns whether this one was refused for that reason.
   */
  subscribe(sub: PushSubscription, { phone, auto }: { phone?: unknown; auto?: unknown } = {}): boolean {
    const model = typeof phone === "string" && /^iPhone [\dx@.]{1,24}$/.test(phone) ? phone : undefined;
    const data = this.data, id = hashed(String(sub.endpoint));
    // Without a phone it is an app that has not loaded this version yet, and that only registers by itself.
    if ((auto === true || !model) && data.moved?.some(m => m.id === id && (!model || m.phone === model))) return true;
    this.register(sub);
    data.moved = (data.moved ?? []).filter(m => m.id !== id);
    const mine = data.devices.find(d => d.endpoint === sub.endpoint)!;
    if (model) {
      mine.phone = model;
      const apple = (d: Device) => new URL(d.endpoint).hostname === "web.push.apple.com";
      // Registrations from before 19.0 do not say which phone they are on. If that was another one, it signs up again.
      const old = apple(mine) ? data.devices.filter(d => d !== mine && apple(d) && (!d.phone || d.phone === model)) : [];
      for (const { endpoint } of old) {
        // What was on its way goes to the new icon, unless that already has it.
        data.queue = data.queue.filter(job => job.endpoint !== endpoint ||
          !data.queue.some(other => other.endpoint === mine.endpoint && other.notice.id === job.notice.id));
        for (const job of data.queue) if (job.endpoint === endpoint) job.endpoint = mine.endpoint;
        data.moved = [...data.moved, { id: hashed(endpoint), phone: model }].slice(-32);
      }
      data.devices = data.devices.filter(d => !old.includes(d));
    }
    this.store.flush();
    return false;
  }

  private register(sub: PushSubscription) {
    const { endpoint, keys } = sub;
    const url = new URL(endpoint);
    const hosts = ["web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com"];
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !(hosts.includes(url.hostname) || url.hostname.endsWith(".notify.windows.com")) ||
        endpoint.length > 2048 || Buffer.from(keys.p256dh, "base64url").length !== 65 ||
        Buffer.from(keys.auth, "base64url").length !== 16) throw Error("Invalid subscription");
    const devices = this.data.devices;
    const index = devices.findIndex(d => d.endpoint === endpoint);
    if (index < 0 && devices.length >= 32) throw Error("Device limit reached");
    const previous = devices[index];
    if (previous?.keys.auth === keys.auth && previous.keys.p256dh === keys.p256dh) return;
    const slot = index < 0 ? devices.length : index;
    const now = new Date().toISOString();
    devices[slot] = { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh }, ref: previous?.ref ?? randomUUID().slice(0, 8),
      added: previous?.added ?? now, seen: now, history: previous?.history ?? [] };
    try {
      this.store.flush();
    } catch (error) {
      if (previous) devices[slot] = previous;
      else devices.pop();
      throw error;
    }
  }

  enqueue(notice: Notice) {
    const { settings, push } = this.store.getState();
    if (!settings.browserNotifications || !push) return;
    for (const { endpoint } of this.data.devices) {
      push.queue.push({ notice, endpoint, expires: Date.now() + 3600000, attempts: 0, queued: new Date().toISOString() });
    }
  }

  /** Whether an alert about this card has not gone out yet. */
  isQueued(cardId: string): boolean {
    return Boolean(this.store.getState().push?.queue.some(job => job.notice.questionId === cardId));
  }

  cancelQuestion(cardId: string) {
    const data = this.store.getState().push;
    if (!data) return;
    for (const job of data.queue) if (job.notice.questionId === cardId) this.skip(job, "answered");
    data.queue = data.queue.filter(job => job.notice.questionId !== cardId);
  }

  private skip(job: PushState["queue"][number], why: AlertRecord["skipped"], error?: string) {
    const device = this.data.devices.find(d => d.endpoint === job.endpoint);
    // Read before it went out: the phone was never to hear of it, so its history says nothing.
    if (device && why !== "seen") this.givenUp(device, job.notice, { skipped: why, ...(error ? { error } : {}) }, false, job.queued);
  }

  /** Two alerts nobody could tell apart, which open the same chat. A question has its own card to open, so it never counts. */
  private sameWords(a: Notice, b: Notice): boolean {
    return Boolean(a.reply && b.reply && a.reply.channelId === b.reply.channelId && a.title === b.title && a.body === b.body);
  }

  /** What of the queue is worth a write: which alerts wait, for whom, and what is known of each. */
  private queueMark(queue: PushState["queue"]): string {
    return queue.map(j => `${j.notice.id}/${j.endpoint.length}${j.endpoint.slice(-12)}/${j.held ? 1 : 0}/${j.attempts}`).join("|");
  }

  async drain() {
    const state = this.store.getState();
    const data = state.push && this.upgrade(state.push);
    if (!data?.queue.length || this.sending) return;
    this.sending = true;
    clearTimeout(this.wake);
    let next = Infinity, atEnd = () => {};
    try {
      // On disk before anything is sent, so a restart finds what was waiting, and after what a check changed
      // itself (an alert now waits, a try failed). Not while nothing changed.
      const save = () => {
        const mark = this.queueMark(data.queue);
        if (mark === this.written) return;
        this.store.flush();
        this.written = mark;
      };
      atEnd = save;
      for (const job of [...data.queue]) {
        // Confirmed by the phone while this went over the others.
        if (!data.queue.includes(job)) continue;
        const { endpoint, notice, expires } = job;
        const device = data.devices.find(d => d.endpoint === endpoint);
        const settings = state.settings;
        // The answer to an earlier try can get lost after the alert went out. The phone says when it has it.
        if (device?.history.find(a => a.id === notice.id)?.received) {
          data.queue = data.queue.filter(q => q !== job);
          this.store.scheduleSave();
          continue;
        }
        // Read in the meantime, on any device: nothing is left to tell.
        const seen = notice.reply && !this.store.isUnseen(notice.reply.channelId, notice.reply.messageId);
        if (device && expires > Date.now() && settings.browserNotifications && !seen &&
            (notice.questionId
              ? settings.notifyOnNeedsInput && this.store.findCard(notice.questionId)?.card.status === "pending"
              : notice.kind === "notice" ? true
              : notice.reply ? settings.notifyOnReply !== false
              : notice.failed ? settings.notifyOnSessionError : settings.notifyOnSessionComplete)) {
          if (notice.reply) {
            const until = Math.min(expires, Math.max(this.watchedUntil(notice.reply.channelId), job.held ? this.born + this.graceMs : 0, this.settling));
            if (until > Date.now()) {
              if (!job.held) { job.held = true; this.store.scheduleSave(); }
              next = Math.min(next, until);
              continue;
            }
          }
          // After a try that did not get through, not before its time.
          if ((job.retryAt ?? 0) > Date.now()) {
            next = Math.min(next, job.retryAt!);
            continue;
          }
          try {
            save();
            // After an outage several replies in one chat wait with the same words. The one that gets through says it for all.
            const same = data.queue.filter(other => other !== job && other.endpoint === endpoint && (job.attempts || other.attempts) && this.sameWords(notice, other.notice));
            await this.deliver(device, notice, Math.max(1, Math.ceil((expires - Date.now()) / 1000)), false, job.queued);
            console.info("[Zeus] Push provider accepted", notice.id);
            data.queue = data.queue.filter(q => !same.includes(q));
          } catch (e) {
            const code = (e as { statusCode?: number }).statusCode;
            console.warn("[Zeus] Push rejected", notice.id, code ?? "network");
            // The provider says this device is gone: nothing more goes to it, now or later.
            if (code === 410 || code === 404) this.remove(endpoint);
            else if (!code || code >= 500 || code === 429) {
              // No internet, or the provider is out or busy. It is tried again, ever more slowly, until the alert is too old.
              job.attempts++;
              const asked = (Number((e as { headers?: Record<string, string> }).headers?.["retry-after"]) || 0) * 1000;
              job.retryAt = Math.min(expires, Date.now() + Math.max(asked, Math.min(this.retryMaxMs, this.retryMs * 2 ** Math.min(job.attempts - 1, 20))));
              this.lastError.set(job, this.reason(e));
              next = Math.min(next, job.retryAt);
              this.store.scheduleSave();
              continue;
            } else this.givenUp(device, notice, { error: this.reason(e) }, false, job.queued);
          }
        } else {
          this.skip(job, expires <= Date.now() ? "expired" : seen ? "seen"
            : notice.questionId && this.store.findCard(notice.questionId)?.card.status !== "pending" ? "answered" : "turned off",
            expires <= Date.now() ? this.lastError.get(job) : undefined);
        }
        data.queue = data.queue.filter(q => q !== job);
        this.store.scheduleSave();
      }
    } finally {
      this.sending = false;
      // A save that fails here must neither end the drain in an error nor lose the next try.
      try { atEnd(); } catch (err) { console.warn("[Zeus] Could not save the alert queue:", err instanceof Error ? err.message : err); }
      if (next < Infinity) {
        this.wake = setTimeout(() => void this.drain().catch(() => {}), Math.max(20, next - Date.now() + 20));
        this.wake.unref?.();
      }
    }
  }
}
