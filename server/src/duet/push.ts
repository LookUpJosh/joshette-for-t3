import { randomUUID } from "node:crypto";
import * as webpush from "web-push";
import type { PushSubscription } from "web-push";
import type { DuetStore } from "../store/db.js";

// Apple rejects localhost contact identities with 403 BadJwtToken.
// Use a stable HTTPS project contact without exposing the private tailnet host.
const PUSH_CONTACT = process.env.ZEUS_PUSH_CONTACT?.trim() || "https://github.com/LookUpJosh/joshette-for-t3";

type Device = PushSubscription & {
  last?: { id: string; accepted?: string; displayed?: string; error?: string; test: boolean };
};
type Notice = { questionId?: string; id: string; title: string; body: string; threadId: string; failed: boolean };
export interface PushState {
  keys: ReturnType<typeof webpush.generateVAPIDKeys>;
  devices: Device[];
  queue: Array<{ notice: Notice; endpoint: string; expires: number; attempts: number }>;
}

export class SessionPush {
  private sending = false;
  constructor(private store: DuetStore, private send = webpush.sendNotification) {}

  private get data(): PushState {
    const state = this.store.getState();
    if (!state.push) {
      state.push = { keys: webpush.generateVAPIDKeys(), devices: [], queue: [] };
      this.store.flush();
    }
    return state.push;
  }

  get publicKey() { return this.data.keys.publicKey; }

  remove(endpoint?: string) {
    const data = this.data;
    data.devices = data.devices.filter(d => endpoint && d.endpoint !== endpoint);
    data.queue = data.queue.filter(job => endpoint && job.endpoint !== endpoint);
    this.store.flush();
  }

  status(endpoint: string) {
    const device = this.store.getState().push?.devices.find(d => d.endpoint === endpoint);
    return { registered: !!device, last: device?.last };
  }

  acknowledge(id: string) {
    const last = this.store.getState().push?.devices.find(d => d.last?.id === id)?.last;
    if (last) {
      last.displayed = new Date().toISOString();
      this.store.scheduleSave();
    }
  }

  private async deliver(device: Device, notice: Notice, ttl: number, test = false) {
    const last: NonNullable<Device["last"]> = { id: notice.id, test };
    device.last = last;
    try {
      await this.send({ endpoint: device.endpoint, keys: device.keys }, JSON.stringify(notice), {
        vapidDetails: { subject: PUSH_CONTACT, ...this.data.keys },
        TTL: ttl, timeout: 10000, urgency: "high",
      });
      last.accepted = new Date().toISOString();
    } catch (e) {
      const failure = e as { statusCode?: number; body?: string };
      last.error = String(failure.statusCode ?? "network");
      if (failure.statusCode === 403) {
        try {
          if (JSON.parse(failure.body ?? "{}").reason === "BadJwtToken") last.error = "403 BadJwtToken";
        } catch { /* Never expose raw provider responses or subscription URLs. */ }
      }
      throw e;
    } finally {
      this.store.scheduleSave();
    }
  }

  async test(endpoint: string) {
    const device = this.store.getState().push?.devices.find(d => d.endpoint === endpoint);
    if (!device) throw Error("Device not registered. Enable session alerts again.");
    if (!this.store.getState().settings.browserNotifications) throw Error("Enable browser notifications first.");
    try {
      await this.deliver(device, { id: randomUUID(), title: "Test alert", body: "Zeus can reach this device.", threadId: "", failed: false }, 120, true);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 410 || code === 404) {
        this.remove(endpoint);
        throw Error("Subscription expired. Turn alerts off and back on.");
      }
      if (code === 403) {
        throw Error("Push provider rejected Zeus sender authentication (" + device.last?.error +
          "). Check the server contact URL and clock. Leave device alerts enabled.");
      }
      throw Error("Push provider failed (" + (code ?? "network") + "). Check server connectivity and retry.");
    }
    return this.status(endpoint);
  }

  subscribe(sub: PushSubscription) {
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
    devices[slot] = { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } };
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
    for (const { endpoint } of push.devices) {
      push.queue.push({ notice, endpoint, expires: Date.now() + 3600000, attempts: 0 });
    }
  }

  cancelQuestion(cardId: string) {
    const data = this.store.getState().push;
    if (data) data.queue = data.queue.filter(job => job.notice.questionId !== cardId);
  }

  async drain() {
    const state = this.store.getState();
    const data = state.push;
    if (!data?.queue.length || this.sending) return;
    this.sending = true;
    try {
      this.store.flush();
      for (const job of [...data.queue]) {
        const { endpoint, notice, expires } = job;
        const device = data.devices.find(d => d.endpoint === endpoint);
        const settings = state.settings;
        if (device && expires > Date.now() && settings.browserNotifications &&
            (notice.questionId
              ? settings.notifyOnNeedsInput && this.store.findCard(notice.questionId)?.card.status === "pending"
              : notice.failed ? settings.notifyOnSessionError : settings.notifyOnSessionComplete)) {
          try {
            await this.deliver(device, notice, Math.max(1, Math.ceil((expires - Date.now()) / 1000)));
            console.info("[Zeus] Push provider accepted", notice.id);
          } catch (e) {
            const code = (e as { statusCode?: number }).statusCode;
            console.warn("[Zeus] Push rejected", notice.id, code ?? "network");
            if (code === 410 || code === 404) this.remove(endpoint);
            else if ((!code || code >= 500 || code === 429) && ++job.attempts < 5) continue;
          }
        }
        data.queue = data.queue.filter(q => q !== job);
        this.store.scheduleSave();
      }
    } finally {
      this.sending = false;
    }
  }
}
