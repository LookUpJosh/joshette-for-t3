import crypto from "node:crypto";

/**
 * T3's own news that a session ended, needs the user, or was answered, from T3 versions that send it.
 *
 * An event is only a reason to look now. What to tell the user is still decided by Zeus's ordinary check
 * against its saved record, so an event that comes twice, late or in the wrong order can't make an alert
 * twice. Every new connection asks for a check too, which covers whatever happened while there was none.
 * The ordinary checks go on meanwhile: T3 sends no event for some things, such as a run that never started.
 */
const EVENTS_PROTOCOL = "2026-07-28";
const NAMES = ["thread.run_settled", "thread.needs_input", "thread.input_resolved"];
const HEARTBEAT_MS = 15_000;

export interface T3EventTimes {
  /** The first wait after a lost connection. It doubles up to `maxRetryMs`. */
  retryMs: number;
  maxRetryMs: number;
  /** How often to look whether a T3 without events has been updated. */
  recheckMs: number;
  /** How long T3 may be silent, in heartbeats. */
  silentBeats: number;
  connectMs: number;
}
const TIMES: T3EventTimes = { retryMs: 1000, maxRetryMs: 60_000, recheckMs: 5 * 60_000, silentBeats: 2.5, connectMs: 15_000 };

/** This T3 has no events, or not for this sign-in. Asking again soon is no use. */
class NoEvents extends Error {}

export class T3Events {
  private readonly closed = new AbortController();
  private readonly live = new Set<string>();
  private readonly times: T3EventTimes;

  constructor(
    private readonly origin: string,
    private readonly accessToken: string,
    /** Something may have changed in T3. */
    private readonly check: () => void,
    times: Partial<T3EventTimes> = {},
  ) {
    this.times = { ...TIMES, ...times };
  }

  start(): void {
    for (const name of NAMES) void this.follow(name);
  }

  close(): void {
    this.closed.abort();
  }

  /** Every kind of event is being heard. */
  get connected(): boolean {
    return this.live.size === NAMES.length;
  }

  private async follow(name: string): Promise<void> {
    let failures = 0;
    while (!this.closed.signal.aborted) {
      const began = Date.now();
      let wait: number;
      try {
        await this.listen(name);
        throw new Error("T3 ended the stream");
      } catch (err) {
        if (this.live.delete(name) && this.live.size === NAMES.length - 1 && !this.closed.signal.aborted) {
          console.warn("[Zeus] T3 events lost, the regular checks go on:", err instanceof Error ? err.message : err);
        }
        // A stream that lasted is a fresh start. One that keeps breaking at once is not.
        failures = Date.now() - began > this.times.maxRetryMs ? 1 : failures + 1;
        wait = err instanceof NoEvents ? this.times.recheckMs
          : Math.min(this.times.maxRetryMs, this.times.retryMs * 2 ** Math.min(failures - 1, 10));
      }
      await this.pause(wait);
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.closed.signal.aborted) return resolve();
      const done = () => { clearTimeout(timer); this.closed.signal.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, ms);
      this.closed.signal.addEventListener("abort", done);
    });
  }

  /** Hears one kind of event until the connection ends. Always throws or returns; never hangs on a silent T3. */
  private async listen(name: string): Promise<void> {
    const lost = new AbortController();
    let silence: NodeJS.Timeout | undefined;
    const expect = (ms: number) => {
      clearTimeout(silence);
      silence = setTimeout(() => lost.abort(new Error("T3 went silent")), ms);
    };
    try {
      expect(this.times.connectMs);
      const signal = AbortSignal.any([lost.signal, this.closed.signal]);
      const res = await fetch(`${this.origin.replace(/\/+$/, "").replace(/\/mcp$/i, "")}/mcp`, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream", "content-type": "application/json",
          authorization: `Bearer ${this.accessToken}`,
          "mcp-protocol-version": EVENTS_PROTOCOL, "mcp-method": "events/stream", "mcp-name": name,
        },
        body: JSON.stringify({
          jsonrpc: "2.0", id: `zeus-events-${crypto.randomUUID()}`, method: "events/stream",
          params: {
            // From now on. The check made on connecting covers everything before.
            name, cursor: null, arguments: { includeSubagentChildren: true }, heartbeatMs: HEARTBEAT_MS,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": EVENTS_PROTOCOL,
              "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
              "io.modelcontextprotocol/clientInfo": { name: "duet-for-t3", version: "0.1.0" },
            },
          },
        }),
        signal,
      });
      if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("text/event-stream")) {
        void res.body?.cancel().catch(() => {});
        // Busy or failing now is worth another try soon. Any other answer means it can't.
        if (res.status >= 500 || res.status === 408 || res.status === 429) throw new Error(`T3 answered ${res.status}`);
        throw new NoEvents(`T3 answered ${res.status}`);
      }

      let beat = HEARTBEAT_MS, text = "";
      const decoder = new TextDecoder();
      for await (const chunk of res.body) {
        if (this.live.has(name)) expect(beat * this.times.silentBeats);
        text += decoder.decode(chunk, { stream: true });
        const lines = text.split(/\r?\n/);
        text = lines.pop()!;
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          let note: { method?: string; params?: { heartbeatMs?: number; error?: { message?: string } }; error?: { code?: number; message?: string } };
          try { note = JSON.parse(line.slice(5)); } catch { continue; }
          if (note.error) throw new NoEvents(note.error.message);
          const kind = note.method?.replace("notifications/events/", "");
          if (kind === "terminated") throw new Error(note.params?.error?.message ?? "T3 ended the stream");
          if (kind === "active") {
            if (Number(note.params?.heartbeatMs) > 0) beat = Number(note.params!.heartbeatMs);
            expect(beat * this.times.silentBeats);
            const before = this.connected;
            this.live.add(name);
            if (this.connected && !before) console.log("[Zeus] T3 tells of changes as they happen.");
          }
          if (kind === "active" || kind === "event" || kind === "error") this.check();
        }
      }
    } finally {
      clearTimeout(silence);
      lost.abort();
    }
  }
}
