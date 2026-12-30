import React, { useState } from "react";
import type { ApprovalsStatus } from "../approvals";
import { api } from "../api";

/** Settings > Connection: lets Zeus answer T3's approvals from the user's own tap. One tap turns it on. */
export const ApprovalsPanel: React.FC<{ status: ApprovalsStatus }> = ({ status }) => {
  const [busy, setBusy] = useState<"" | "on" | "check" | "off">("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [paste, setPaste] = useState(false);
  const [code, setCode] = useState("");
  const run = async (what: "on" | "check" | "off", work: () => Promise<string>) => {
    setBusy(what);
    setError("");
    setDone("");
    try { setDone(await work()); } catch (err) { setError(err instanceof Error ? err.message : String(err)); if (what === "on") setPaste(true); }
    setBusy("");
  };
  const turnOn = () => run("on", async () => {
    const typed = code.trim();
    setCode("");
    await api.approvalsConnect(typed || undefined);
    setPaste(false);
    return "On. Zeus tried it with T3 and it works.";
  });
  const on = status.state !== "off";
  const muted = { color: "var(--text-muted)" };
  return (
    <section className="space-y-3 rounded-xl border p-4" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }} aria-labelledby="approvals-title">
      <h3 id="approvals-title" className="text-sm font-semibold">Answer approvals in Zeus</h3>
      <p className="text-xs" style={muted}>
        When a session on this computer asks to run a command, its card can show the whole command with Allow once and Deny.
        Only your tap answers. Zeus's AI can't, and secrets are still entered only in T3.
      </p>
      <p className="text-sm font-medium" role="status" style={{ color: status.state === "ready" ? "var(--ok)" : status.state === "trouble" ? "var(--warn)" : "var(--text-muted)" }}>
        {status.state === "ready" ? "On." : status.state === "trouble" ? status.note : "Off."}
      </p>
      {status.state === "ready" && status.expiresAt && <p className="text-xs" style={muted}>
        T3's permission lasts until {new Date(status.expiresAt).toLocaleDateString()}. Zeus renews it when you answer a card in its last week.
      </p>}
      {paste && <label className="block space-y-1 text-xs" style={muted}>
        <span>Pairing code from T3 (Settings → Connections). It is used once and not kept.</span>
        <input type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)}
          className="w-full rounded-lg border px-3 py-2 text-base" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }} />
      </label>}
      <div className="flex flex-wrap gap-2">
        {status.state !== "ready" && <button type="button" disabled={Boolean(busy)} onClick={() => void turnOn()}
          className="min-h-[44px] rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-50" style={{ background: "var(--accent)" }}>
          {busy === "on" ? "Turning on…" : on ? "Turn on again" : "Turn on"}</button>}
        {on && <button type="button" disabled={Boolean(busy)} className="min-h-[44px] rounded-lg border px-4 py-2 text-xs font-medium disabled:opacity-50"
          onClick={() => void run("check", async () => ((await api.approvalsCheck()).state === "ready" ? "It works." : ""))}>{busy === "check" ? "Checking…" : "Check"}</button>}
        {on && <button type="button" disabled={Boolean(busy)} className="min-h-[44px] rounded-lg border px-4 py-2 text-xs font-medium disabled:opacity-50"
          onClick={() => void run("off", async () => ((await api.approvalsDisconnect()).revoked ? "Turned off, and T3 has revoked the permission."
            : "Turned off here. To end the permission in T3 too, remove “Zeus approvals”, or the name of the code you pasted, in T3 under Settings → Connections."))}>{busy === "off" ? "Turning off…" : "Turn off"}</button>}
      </div>
      {done && <p className="text-xs" role="status" style={muted}>{done}</p>}
      {error && <p className="text-xs" role="alert" style={{ color: "var(--err)" }}>{error}</p>}
    </section>
  );
};
