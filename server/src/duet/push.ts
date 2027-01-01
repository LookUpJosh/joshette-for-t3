import { createHash, randomUUID } from "node:crypto";
import * as webpush from "web-push";
import type { PushSubscription } from "web-push";
import { constantTimeEqual } from "../security.js";
import type { DuetStore } from "../store/db.js";
import {
  buildBarkAddServerUrl,
  buildBarkApnsEnvelope,
  buildBarkPayload,
  defaultBarkSender,
  generateBarkAesKey,
  generateBarkDeviceKey,
  generateBarkPairToken,
  isProviderTokenAuthError,
  isValidBarkDeviceToken,
  maskBarkSecret,
  parseApnsReason,
  type BarkApnsError,
  type BarkSendFn,
  type BarkSenderHandle,
} from "./bark.js";

// Apple rejects localhost contact identities with 403 BadJwtToken.
// Use a stable HTTPS project contact without exposing the private tailnet host.
const PUSH_CONTACT = process.env.ZEUS_PUSH_CONTACT?.trim() || "https://github.com/LookUpJosh/joshette-for-t3";

/** Synthetic queue endpoint representing the paired Bark iOS device. */
export const BARK_ENDPOINT = "bark://device";

export type AlertKind = "question" | "secret" | "approval" | "finished" | "failed" | "reply" | "notice" | "test";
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
export interface BarkDevice {
  /** Random URL-safe token scoping `/api/bark/:pairToken/{ping,register}`. */
  pairToken: string;
  /** 32-char ASCII AES-256-CBC key shared with the Bark iOS app. */
  aesKey: string;
  /** APNs device token registered by Bark once paired. */
  deviceToken?: string;
  /** Bark device key returned to the Bark app on `/register`. */
  deviceKey?: string;
  /** Device platform reported by Bark (`ios` or `watchos`). */
  deviceType?: "ios" | "watchos";
  ref: string;
  /** Off until paired via `/api/bark/:pairToken/register`. */
  enabled: boolean;
  createdAt: string;
  pairedAt?: string;
  updatedAt?: string;
  history: AlertRecord[];
}

export interface BarkSetupInfo {
  configured: boolean;
  paired: boolean;
  enabled: boolean;
  /** Masked suffix hints (never full secrets) shown once keys are saved. */
  aesKeyHint?: string;
  deviceKeyHint?: string;
  /** One-time setup secrets — only populated in the response that creates or replaces keys. */
  pairToken?: string;
  aesKey?: string;
  serverUrl?: string;
  addServerUrl?: string;
  deviceType?: "ios" | "watchos";
  isHttps: boolean;
  webPushDeviceCount: number;
  pairedAt?: string;
  updatedAt?: string;
  last?: AlertRecord;
}

export interface PushState {
  keys: ReturnType<typeof webpush.generateVAPIDKeys>;
  devices: Device[];
  /** Icons whose alerts moved to another icon on the same phone. `id` is a hash of the endpoint. */
  moved?: Array<{ id: string; phone: string }>;
  /** Opt-in Bark iOS E2EE push registration (absent/off until paired). */
  bark?: BarkDevice;
  /**
   * `held`: it has waited at least once for a device that showed the chat. `retryAt`: not before then, after a try
   * that did not get through. `queued`: when it was written.
   */
  queue: Array<{ notice: Notice; endpoint: string; expires: number; attempts: number; held?: boolean; retryAt?: number; queued?: string }>;
}

const isStaleBarkTokenError = (code?: number, reason?: string): boolean =>
  code === 410 ||
  (code === 400 && (reason === "BadDeviceToken" || reason === "Unregistered" || reason === "DeviceTokenNotForTopic"));

export class SessionPush {
  private sendingWeb = false;
  private sendingBark = false;
  private wakeWeb: ReturnType<typeof setTimeout> | undefined;
  private wakeBark: ReturnType<typeof setTimeout> | undefined;
  private born = Date.now();
  private barkSender: BarkSenderHandle;
  /**
   * Until when a device has this chat on screen, or 0. A phone that is put away without saying so counts as showing
   * it for a while yet, so an alert about that chat waits: read in the meantime, it is dropped, and otherwise it
   * goes out when nobody shows the chat any more.
   */
  watchedUntil: (channelId: string) => number = () => 0;
  /** Optional HTTPS icon URL included in encrypted Bark payloads (e.g. `<tailscale-origin>/icon-192.png`). */
  iconUrl: () => string | undefined = () => undefined;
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
  constructor(private store: DuetStore, private send = defaultSend(), barkSend?: BarkSendFn | BarkSenderHandle) {
    this.barkSender = typeof barkSend === "function"
      ? { send: barkSend, close: () => {} }
      : barkSend ?? defaultBarkSender();
  }

  /** Replaceable Bark APNs transport (used by unit tests with mocked APNs). */
  setBarkSend(fn: BarkSendFn) {
    this.barkSender.close();
    this.barkSender = { send: fn, close: () => {} };
  }

  /**
   * Zeus has started. The pages that are open say again within `graceMs` which chat they show. Until then a reply's
   * alert waits like one for a chat on screen, or it would go out to a user who is looking at that very reply.
   */
  started() { this.settling = Date.now() + this.graceMs; }

  stop() {
    clearTimeout(this.wakeWeb);
    clearTimeout(this.wakeBark);
    this.barkSender.close();
  }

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
    if (push.bark) {
      push.bark.ref ??= randomUUID().slice(0, 8);
      push.bark.history ??= [];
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
    if (!endpoint) {
      // Full revocation (e.g. workspace token rotation): clear all Web Push devices and Bark pairing.
      data.devices = [];
      delete data.bark;
      data.queue = [];
      this.store.flush();
      return;
    }
    if (endpoint === BARK_ENDPOINT) {
      this.removeBark();
      return;
    }
    data.devices = data.devices.filter(d => d.endpoint !== endpoint);
    data.queue = data.queue.filter(job => job.endpoint !== endpoint);
    this.store.flush();
  }

  /** True when at least one Web Push device OR a paired, enabled Bark device is active. */
  hasActiveDevices(): boolean {
    const push = this.store.getState().push;
    return Boolean(push?.devices.length || this.isBarkReady(push));
  }

  /**
   * Current Bark status without mutating state when Bark has not been configured.
   * Never exposes full `aesKey`, `pairToken`, `serverUrl`, `deviceKey`, or `deviceToken`
   * unless `revealSecrets` is explicitly passed during one-time key creation/rotation.
   */
  barkStatus(origin?: string, revealSecrets = false): BarkSetupInfo {
    const cleanOrigin = origin?.trim().replace(/\/+$/, "");
    const isHttps = Boolean(cleanOrigin?.startsWith("https://"));
    const push = this.store.getState().push;
    const webPushDeviceCount = push?.devices.length ?? 0;
    const bark = push?.bark;
    if (!bark) return { configured: false, paired: false, enabled: false, isHttps, webPushDeviceCount };
    const paired = Boolean(bark.deviceToken);
    const serverUrl = revealSecrets && cleanOrigin ? `${cleanOrigin}/api/bark/${bark.pairToken}` : undefined;
    return {
      configured: true,
      paired,
      enabled: Boolean(bark.enabled && paired),
      aesKeyHint: maskBarkSecret(bark.aesKey),
      deviceKeyHint: maskBarkSecret(bark.deviceKey),
      ...(revealSecrets
        ? {
            pairToken: bark.pairToken,
            aesKey: bark.aesKey,
            serverUrl,
            addServerUrl: serverUrl ? buildBarkAddServerUrl(serverUrl) : undefined,
          }
        : {}),
      deviceType: bark.deviceType,
      isHttps,
      webPushDeviceCount,
      pairedAt: bark.pairedAt,
      updatedAt: bark.updatedAt,
      last: bark.history?.at(-1),
    };
  }

  /**
   * Creates (or rotates) a Bark pairing token + 32-char encryption key and returns them ONCE.
   * If Bark is already saved and `rotate` is false, returns masked status without re-exposing keys.
   */
  getOrCreateBarkSetup(origin: string, rotate = false): BarkSetupInfo {
    const data = this.data;
    if (!data.bark || rotate) {
      data.bark = {
        pairToken: generateBarkPairToken(),
        aesKey: generateBarkAesKey(),
        ref: randomUUID().slice(0, 8),
        enabled: false,
        createdAt: new Date().toISOString(),
        history: [],
      };
      data.queue = data.queue.filter(job => job.endpoint !== BARK_ENDPOINT);
      this.store.flush();
      return this.barkStatus(origin, true);
    }
    return this.barkStatus(origin, false);
  }

  /** Enables or pauses Bark alerts independently of Web Push / browser notifications. */
  setBarkEnabled(enabled: boolean, origin?: string): BarkSetupInfo {
    const push = this.store.getState().push;
    const bark = push && this.upgrade(push).bark;
    if (!bark || !bark.deviceToken) {
      throw Error("Bark is not paired yet. Finish setup in the Bark app first.");
    }
    bark.enabled = enabled;
    bark.updatedAt = new Date().toISOString();
    if (!enabled && push) {
      for (const job of push.queue) {
        if (job.endpoint === BARK_ENDPOINT) this.skip(job, "turned off");
      }
      push.queue = push.queue.filter(job => job.endpoint !== BARK_ENDPOINT);
    }
    this.store.flush();
    return this.barkStatus(origin, false);
  }

  /** Constant-time validation of the random URL token scoping `/api/bark/:pairToken/*`. */
  verifyBarkPairToken(candidate: unknown): boolean {
    if (typeof candidate !== "string" || candidate.length < 16 || candidate.length > 128) return false;
    const expected = this.store.getState().push?.bark?.pairToken;
    if (!expected) return false;
    return constantTimeEqual(candidate, expected);
  }

  /** Constant-time check for `GET /api/bark/:pairToken/register/:deviceKey`. */
  verifyBarkDeviceKey(candidate: unknown): boolean {
    if (typeof candidate !== "string" || candidate.length < 4 || candidate.length > 128) return false;
    const bark = this.store.getState().push?.bark;
    if (!bark?.deviceToken || !bark.deviceKey) return false;
    return constantTimeEqual(candidate, bark.deviceKey);
  }

  /** Saves the APNs device token reported by Bark on `/register` and activates Bark delivery. */
  registerBarkDevice(input: { deviceToken: string; deviceKey?: string; deviceType?: string }): {
    deviceKey: string;
    deviceToken: string;
    deviceType: "ios" | "watchos";
  } {
    const bark = this.store.getState().push?.bark;
    if (!bark) throw Error("Bark pairing is not configured.");
    const token = input.deviceToken.trim();
    if (!isValidBarkDeviceToken(token)) throw Error("Invalid device token.");
    const rawType = (input.deviceType ?? "").trim().toLowerCase();
    if (rawType && rawType !== "ios" && rawType !== "watchos") throw Error("Invalid device type.");
    const deviceType: "ios" | "watchos" = rawType === "watchos" ? "watchos" : "ios";
    const incomingKey = typeof input.deviceKey === "string" ? input.deviceKey.trim() : "";
    const deviceKey =
      incomingKey && /^[A-Za-z0-9_-]{8,64}$/.test(incomingKey)
        ? incomingKey
        : bark.deviceKey || generateBarkDeviceKey();
    const now = new Date().toISOString();
    // Background token refresh must respect an explicit pause.
    if (!bark.deviceToken) bark.enabled = true;
    bark.deviceToken = token;
    bark.deviceKey = deviceKey;
    bark.deviceType = deviceType;
    bark.pairedAt ??= now;
    bark.updatedAt = now;
    bark.history ??= [];
    this.store.flush();
    return { deviceKey, deviceToken: token, deviceType };
  }

  /** Unlinks Bark completely, revoking its `pairToken`, `aesKey`, `deviceToken`, and queued jobs. */
  removeBark() {
    const push = this.store.getState().push;
    if (!push) return;
    delete push.bark;
    push.queue = push.queue.filter(job => job.endpoint !== BARK_ENDPOINT);
    this.store.flush();
  }

  private isBarkReady(push?: PushState): push is PushState & { bark: BarkDevice & { deviceToken: string } } {
    return Boolean(push?.bark?.enabled && push.bark.deviceToken && push.bark.aesKey);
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
  private record(holder: { history: AlertRecord[] }, notice: Notice, test = false, queued = new Date().toISOString()): AlertRecord {
    holder.history ??= [];
    let record = holder.history.find(a => a.id === notice.id);
    if (!record) {
      record = {
        id: notice.id,
        kind: test ? "test" : notice.kind ?? (notice.questionId ? "question" : notice.reply ? "reply" : notice.failed ? "failed" : notice.threadId ? "finished" : "notice"),
        test,
        queued,
      };
      holder.history = [...holder.history, record].slice(-HISTORY);
    }
    return record;
  }

  /** What went wrong with a try, in a few safe words. */
  private reason(e: unknown): string {
    const failure = e as BarkApnsError;
    const apnsReason = failure.reason || (failure.body ? parseApnsReason(failure.body) : undefined);
    if (failure.statusCode && apnsReason && /^[A-Za-z0-9]{2,48}$/.test(apnsReason)) {
      return `${failure.statusCode} ${apnsReason}`;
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

  /** One encrypted Bark APNs delivery attempt (retries once with a fresh JWT on 403 provider token errors). */
  private async deliverBark(bark: BarkDevice, notice: Notice, ttl: number, test = false, queued?: string) {
    if (!bark.deviceToken) throw Error("Bark device not paired.");
    const inner = buildBarkPayload(notice, { test, iconUrl: this.iconUrl() });
    const envelope = buildBarkApnsEnvelope(inner, bark.aesKey);
    const req = {
      deviceToken: bark.deviceToken,
      deviceType: bark.deviceType ?? "ios",
      envelope,
      ttlSec: ttl,
      collapseId: hashed(notice.id),
    };
    try {
      await this.barkSender.send(req);
    } catch (e) {
      const err = e as BarkApnsError;
      const reason = err.reason || (err.body ? parseApnsReason(err.body) : undefined);
      if (isProviderTokenAuthError(err.statusCode, reason) && this.store.getState().push?.bark === bark &&
          bark.enabled && bark.deviceToken === req.deviceToken &&
          (test || this.store.getState().push?.queue.some(job => job.endpoint === BARK_ENDPOINT && job.notice === notice))) {
        this.barkSender.invalidateToken?.();
        await this.barkSender.send(req);
      } else {
        throw e;
      }
    }
    const last = this.record(bark, notice, test, queued);
    delete last.error;
    delete last.skipped;
    last.accepted = new Date().toISOString();
    this.store.scheduleSave();
  }

  /** Marks a stale Bark APNs token unregistered while preserving setup keys so user can re-register cleanly. */
  private invalidateBarkToken(bark: BarkDevice, notice: Notice, error: string, test = false, queued?: string) {
    this.givenUp(bark, notice, { error }, test, queued);
    delete bark.deviceToken;
    bark.enabled = false;
    bark.updatedAt = new Date().toISOString();
    const push = this.store.getState().push;
    if (push) push.queue = push.queue.filter(job => job.endpoint !== BARK_ENDPOINT);
    this.store.flush();
  }

  /** The alert is given up for good on this device, and why. */
  private givenUp(holder: { history: AlertRecord[] }, notice: Notice, patch: Partial<AlertRecord>, test = false, queued?: string) {
    const last = this.record(holder, notice, test, queued);
    if (!last.accepted) Object.assign(last, patch);
    this.store.scheduleSave();
  }

  async testBark() {
    const push = this.store.getState().push;
    const bark = push && this.upgrade(push).bark;
    if (!bark?.deviceToken || !bark.enabled) {
      throw Error("Bark device is not paired. Add this server in the Bark app first.");
    }
    const notice: Notice = {
      id: randomUUID(),
      title: "Test alert",
      body: "Zeus can reach your iPhone via Bark.",
      threadId: "",
      failed: false,
      kind: "test",
    };
    const token = bark.deviceToken;
    try {
      await this.deliverBark(bark, notice, 120, true);
    } catch (e) {
      const err = e as BarkApnsError;
      const code = err.statusCode;
      const reason = err.reason || (err.body ? parseApnsReason(err.body) : undefined);
      if (push?.bark !== bark || bark.deviceToken !== token || !bark.enabled) throw Error("Bark setup changed. Check status and try again.");
      if ((err as { permanent?: boolean }).permanent) throw Error("Invalid encryption key. Replace the key and set up Bark again.");
      const label = this.reason(e);
      if (isStaleBarkTokenError(code, reason)) {
        this.invalidateBarkToken(bark, notice, label, true);
        throw Error("Bark device token expired or invalid (" + label + "). Open Bark and re-register this server.");
      }
      this.givenUp(bark, notice, { error: label }, true);
      if (code === 403) {
        throw Error("Apple APNs rejected Bark sender authentication (" + label + "). Check the server clock and retry.");
      }
      throw Error("Bark push failed (" + label + "). Check server connectivity and retry.");
    }
    return {
      ok: true as const,
      paired: true,
      enabled: true,
      last: bark.history.find(a => a.id === notice.id) ?? bark.history.at(-1),
    };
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
    if (!push) return;
    const data = this.upgrade(push);
    const now = Date.now();
    const queued = new Date(now).toISOString();
    if (settings.browserNotifications) {
      for (const { endpoint } of data.devices) {
        data.queue.push({ notice, endpoint, expires: now + 3600000, attempts: 0, queued });
      }
    }
    if (this.isBarkReady(data)) {
      data.queue.push({ notice, endpoint: BARK_ENDPOINT, expires: now + 3600000, attempts: 0, queued });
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
    const holder = job.endpoint === BARK_ENDPOINT
      ? this.data.bark
      : this.data.devices.find(d => d.endpoint === job.endpoint);
    // Read before it went out: the phone was never to hear of it, so its history says nothing.
    if (holder && why !== "seen") this.givenUp(holder, job.notice, { skipped: why, ...(error ? { error } : {}) }, false, job.queued);
  }

  /** Two alerts nobody could tell apart, which open the same chat. A question has its own card to open, so it never counts. */
  private sameWords(a: Notice, b: Notice): boolean {
    return Boolean(a.reply && b.reply && a.reply.channelId === b.reply.channelId && a.title === b.title && a.body === b.body);
  }

  /** What of the queue is worth a write: which alerts wait, for whom, and what is known of each. */
  private queueMark(queue: PushState["queue"]): string {
    return queue.map(j => `${j.notice.id}/${j.endpoint.length}${j.endpoint.slice(-12)}/${j.held ? 1 : 0}/${j.attempts}`).join("|");
  }

  /** Drains Web Push and Bark in independent concurrent lanes so a slow or failing Bark send never delays Web Push. */
  async drain() {
    await Promise.all([this.drainLane(false), this.drainLane(true)]);
  }

  private async drainLane(barkLane: boolean) {
    const state = this.store.getState();
    const data = state.push && this.upgrade(state.push);
    const laneJobs = data?.queue.filter(job => (job.endpoint === BARK_ENDPOINT) === barkLane) ?? [];
    if (!data || !laneJobs.length) return;
    if (barkLane ? this.sendingBark : this.sendingWeb) return;
    if (barkLane) {
      this.sendingBark = true;
      clearTimeout(this.wakeBark);
    } else {
      this.sendingWeb = true;
      clearTimeout(this.wakeWeb);
    }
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
      for (const job of laneJobs) {
        // Confirmed by the phone while this went over the others.
        if (!data.queue.includes(job)) continue;
        const { endpoint, notice, expires } = job;
        const isBark = endpoint === BARK_ENDPOINT;
        const bark = isBark && this.isBarkReady(data) ? data.bark : undefined;
        const device = isBark ? undefined : data.devices.find(d => d.endpoint === endpoint);
        const token = bark?.deviceToken;
        const target = isBark ? bark : device;
        const settings = state.settings;
        const transportAllowed = isBark ? Boolean(bark) : Boolean(settings.browserNotifications);
        // The answer to an earlier try can get lost after the alert went out. The phone says when it has it.
        if (device?.history.find(a => a.id === notice.id)?.received) {
          data.queue = data.queue.filter(q => q !== job);
          this.store.scheduleSave();
          continue;
        }
        // Read in the meantime, on any device: nothing is left to tell.
        const seen = notice.reply && !this.store.isUnseen(notice.reply.channelId, notice.reply.messageId);
        if (target && expires > Date.now() && transportAllowed && !seen &&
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
            const ttl = Math.max(1, Math.ceil((expires - Date.now()) / 1000));
            if (bark) {
              await this.deliverBark(bark, notice, ttl, false, job.queued);
              console.info("[Zeus] Bark APNs accepted", notice.id);
            } else {
              await this.deliver(device!, notice, ttl, false, job.queued);
              console.info("[Zeus] Push provider accepted", notice.id);
            }
            data.queue = data.queue.filter(q => !same.includes(q));
          } catch (e) {
            const err = e as BarkApnsError & { permanent?: boolean };
            const code = err.statusCode;
            const apnsReason = err.reason || (err.body ? parseApnsReason(err.body) : undefined);
            console.warn(bark ? "[Zeus] Bark APNs rejected" : "[Zeus] Push rejected", notice.id, code ?? (err.permanent ? "config" : "network"));
            if (bark) {
              if (!data.queue.includes(job)) continue;
              if (data.bark !== bark || bark.deviceToken !== token) {
                next = Date.now();
                continue;
              }
              if (err.permanent) {
                this.givenUp(bark, notice, { error: "invalid key" }, false, job.queued);
              } else if (isStaleBarkTokenError(code, apnsReason)) {
                this.invalidateBarkToken(bark, notice, this.reason(e), false, job.queued);
              } else if (!code || code >= 500 || code === 429) {
                job.attempts++;
                const asked = (Number(err.headers?.["retry-after"]) || 0) * 1000;
                job.retryAt = Math.min(expires, Date.now() + Math.max(asked, Math.min(this.retryMaxMs, this.retryMs * 2 ** Math.min(job.attempts - 1, 20))));
                this.lastError.set(job, this.reason(e));
                next = Math.min(next, job.retryAt);
                this.store.scheduleSave();
                continue;
              } else {
                this.givenUp(bark, notice, { error: this.reason(e) }, false, job.queued);
              }
            } else {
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
              } else this.givenUp(device!, notice, { error: this.reason(e) }, false, job.queued);
            }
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
      if (barkLane) this.sendingBark = false;
      else this.sendingWeb = false;
      // A save that fails here must neither end the drain in an error nor lose the next try.
      try { atEnd(); } catch (err) { console.warn("[Zeus] Could not save the alert queue:", err instanceof Error ? err.message : err); }
      // A drain requested during a send may have added work after the snapshot.
      if (data.queue.some(job => (job.endpoint === BARK_ENDPOINT) === barkLane && !laneJobs.includes(job))) next = Date.now();
      if (next < Infinity) {
        const timer = setTimeout(() => void this.drainLane(barkLane).catch(() => {}), Math.max(20, next - Date.now() + 20));
        timer.unref?.();
        if (barkLane) this.wakeBark = timer;
        else this.wakeWeb = timer;
      }
    }
  }
}
