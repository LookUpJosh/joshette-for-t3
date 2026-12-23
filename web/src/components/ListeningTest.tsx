import React, { useEffect, useRef, useState } from "react";
import type { DuetWorkspaceSnapshot } from "../../../server/src/types";
import { api, type VoiceCompareView } from "../api";
import { sharedVoicePlayer } from "../voiceAudio";
import { DEFAULT_VOICE_ID } from "../voices";

/** Blind test of three ways Brian can speak. Clips take the same path as call replies. */
export const ListeningTest: React.FC<{
  disabled: boolean;
  onStart: () => void;
  onApplied: (snapshot: DuetWorkspaceSnapshot) => void;
}> = ({ disabled, onStart, onApplied }) => {
  const [view, setView] = useState<VoiceCompareView | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [heard, setHeard] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const run = useRef(0);
  /** A test clip, not a call reply, is playing. */
  const mine = useRef(false);

  useEffect(() => {
    api.voiceCompare().then(setView).catch(() => setNote("The listening test could not load."));
    return () => {
      run.current++;
      if (mine.current) sharedVoicePlayer.stop();
    };
  }, []);
  // A call reply took over the player.
  useEffect(() => {
    if (!disabled) return;
    run.current++;
    mine.current = false;
    setPlaying(null);
  }, [disabled]);

  const play = async (line: number, label: string) => {
    onStart();
    sharedVoicePlayer.unlock();
    const turn = ++run.current, key = `${line}${label}`, live = () => run.current === turn;
    if (playing === key) { sharedVoicePlayer.stop(); mine.current = false; setPlaying(null); return; }
    setNote("");
    setPlaying(key);
    try {
      const { chunks, rate } = await api.voiceCompareClip(line, label);
      if (!live()) return;
      const id = `listen-${turn}`;
      mine.current = true;
      sharedVoicePlayer.beginStream(id, {
        voiceId: DEFAULT_VOICE_ID, rate,
        onEnd: () => { if (live()) { mine.current = false; setPlaying(null); setHeard((h) => new Set(h).add(key)); } },
        onError: (message) => { if (live()) setNote(message); },
        onBlocked: () => { if (live()) { mine.current = false; setPlaying(null); setNote("Playback was blocked. Tap it again."); } },
      });
      chunks.forEach((text, i) => sharedVoicePlayer.pushStreamSentence(id, i, text, i === chunks.length - 1));
    } catch {
      if (live()) { setPlaying(null); setNote("That clip could not load. Tap it again."); }
    }
  };
  const act = (work: Promise<void>) => void work.catch(() => setNote("That could not be saved. Try again."));

  if (!view) return <p role="status" className="text-xs" style={{ color: "var(--text-secondary)" }}>{note || "Getting the listening test ready…"}</p>;
  const pill = "min-h-11 min-w-11 rounded-full border px-3 text-[13px] font-medium disabled:opacity-40";
  const at = view.pick ? view.labels.indexOf(view.pick) : -1;

  return (
    <section aria-label="Listening test" className="space-y-2.5 border-b pb-3 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
      <h3 className="text-[13px] font-semibold">Listening test</h3>
      {!view.revealed && <p style={{ color: "var(--text-secondary)" }}>Three ways Brian can speak. Play each line, then pick a favorite.</p>}
      {view.lines.map((title, line) => (
        <div key={title} className="flex items-center justify-between gap-2">
          <span>{title}</span>
          <span className="flex gap-1.5">
            {view.labels.map((label) => {
              const key = `${line}${label}`, on = playing === key;
              return (
                <button key={label} type="button" disabled={disabled} className={pill} onClick={() => void play(line, label)}
                  aria-label={`${on ? "Stop" : "Play"} ${title}, ${label}`}
                  style={{ background: on ? "var(--accent-soft)" : heard.has(key) ? "var(--bg-subtle)" : "transparent",
                    borderColor: on ? "var(--accent)" : "var(--border-subtle)" }}>
                  {on ? "Stop" : label}
                </button>
              );
            })}
          </span>
        </div>
      ))}
      {view.revealed ? (
        <div className="space-y-2">
          <p role="status">You picked <strong>{view.pick}</strong>.</p>
          <ul className="space-y-1">
            {view.labels.map((label, i) => <li key={label}><strong>{label}</strong>: {view.revealed![i]}</li>)}
          </ul>
          <div className="flex gap-2">
            <button type="button" className={pill} style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
              onClick={() => act(api.voiceCompareUse().then((r) => { onApplied(r.snapshot); setNote(`Calls now sound like ${view.pick}.`); }))}>
              Use {view.labels[at]} on calls</button>
            <button type="button" className={pill} style={{ borderColor: "var(--border-subtle)" }}
              onClick={() => act(api.voiceComparePick({ reset: true }).then((v) => { setHeard(new Set()); setNote(""); setView(v); }))}>
              Shuffle and retest</button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">My favorite is</span>
          <span className="flex gap-1.5">
            {view.labels.map((label) => (
              <button key={label} type="button" className={pill} style={{ borderColor: "var(--border-subtle)" }} aria-label={`Pick ${label}`}
                disabled={view.lines.some((_, line) => !heard.has(`${line}${label}`))}
                onClick={() => act(api.voiceComparePick({ pick: label }).then(setView))}>{label}</button>
            ))}
          </span>
        </div>
      )}
      {note && <p role="status">{note}</p>}
    </section>
  );
};
