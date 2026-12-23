import React, { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { requestPlaybackMic } from "../bargeIn";
import { sharedVoicePlayer } from "../voiceAudio";
import { outputKind } from "../voiceOutput";

const OPTIONS = ["Web Audio", "Native", "Native, speaker selected", "Native, play-and-record session",
  "Web Audio through a media stream", "Native, playback session", "Native, mic released"];
const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven"];
type Session = { type: string };
type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
const db = (v: number) => Math.round(20 * Math.log10(Math.max(v, 1e-5)));
const errorName = (e: unknown) => e instanceof Error ? e.name : "error";

/** Tries every way a web page can reach the iPhone loudspeaker while the software-filtered mic is live. */
export const SpeakerTest: React.FC<{ disabled: boolean; voiceId: string; onStart: () => void }> = ({ disabled, voiceId, onStart }) => {
  const [state, setState] = useState<"idle" | "loading" | "ready" | "playing">("idle");
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState<number | null>(null);
  const alive = useRef(true);
  const generation = useRef(0);
  const mic = useRef<{ stream: MediaStream; close: () => void; level: () => number } | null>(null);
  const clips = useRef<{ raw: ArrayBuffer; url: string }[]>([]);
  const speaker = useRef<string | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const session = (navigator as Navigator & { audioSession?: Session }).audioSession;

  const openMic = async () => {
    const stream = await requestPlaybackMic(true);
    const ctx = sharedVoicePlayer.getAudioContext();
    if (!ctx || !alive.current) {
      stream.getTracks().forEach(t => t.stop());
      throw new Error("Audio is unavailable.");
    }
    await ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream), analyser = ctx.createAnalyser(), silent = ctx.createGain();
    analyser.fftSize = 2048;
    silent.gain.value = 0;
    source.connect(analyser).connect(silent).connect(ctx.destination);
    const data = new Float32Array(analyser.fftSize);
    mic.current = { stream,
      level: () => { analyser.getFloatTimeDomainData(data); return Math.sqrt(data.reduce((a, v) => a + v * v, 0) / data.length); },
      close: () => { [source, analyser, silent].forEach(n => n.disconnect()); stream.getTracks().forEach(t => t.stop()); } };
  };
  const stop = () => {
    generation.current++;
    cancel.current?.();
    mic.current?.close();
    mic.current = null;
    clips.current.forEach(c => URL.revokeObjectURL(c.url));
    clips.current = [];
  };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; stop(); };
  }, []);

  const start = async () => {
    onStart();
    sharedVoicePlayer.unlock();
    setState("loading");
    setAsked(null);
    setNote("Opening the mic...");
    const run = ++generation.current;
    try {
      await openMic();
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter(d => d.kind === "audiooutput");
      speaker.current = outputs.find(d => d.deviceId && outputKind(d) === "speaker")?.deviceId ?? null;
      // Accessory names can identify people, so only the phone's own devices are named.
      const label = (d: MediaDeviceInfo) => ["speaker", "earpiece", "default"].includes(outputKind(d)) ||
        /^(iphone|ipad|built)/i.test(d.label) ? d.label : outputKind(d);
      const version = /Version\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? "hidden";
      api.voiceEvent("speaker-test", `mic live / outputs [${outputs.map(label).join(", ")}] / inputs ` +
        `[${devices.filter(d => d.kind === "audioinput").map(label).join(", ")}] / setSinkId audio ` +
        `${"setSinkId" in HTMLMediaElement.prototype} context ${"setSinkId" in AudioContext.prototype} / session ` +
        `${session?.type ?? "unsupported"} / Safari ${version}`);
      setNote("Loading the clips...");
      const loaded = await Promise.all(NUMBERS.map(n => api.voiceSpeak(`Option ${n}. Is this voice coming from the loudspeaker?`, { voiceId })));
      if (run !== generation.current) return;
      clips.current = loaded.map(raw => ({ raw, url: URL.createObjectURL(new Blob([raw], { type: "audio/mpeg" })) }));
      setNote("Tap each number without headphones, then say where you heard it.");
      setState("ready");
    } catch (e) {
      if (run !== generation.current && !alive.current) return;
      stop();
      setState("idle");
      setNote(e instanceof Error ? e.message : "The test could not start.");
    }
  };

  // Each option starts inside its own tap: WebKit refuses an output choice without one.
  const play = async (index: number) => {
    const clip = clips.current[index], ctx = sharedVoicePlayer.getAudioContext();
    if (!clip || !ctx) return;
    const run = generation.current;
    const audio = new Audio() as SinkAudio;
    const before = session?.type;
    const facts: string[] = [];
    let chosen: Promise<void> | undefined;
    if (index === 2) {
      if (!audio.setSinkId) facts.push("setSinkId missing");
      else if (!speaker.current) facts.push("no speaker offered");
      else chosen = audio.setSinkId(speaker.current).then(() => { facts.push("setSinkId ok"); }, e => { facts.push("setSinkId " + errorName(e)); });
    }
    if (session && (index === 3 || index === 5)) {
      try { session.type = index === 3 ? "play-and-record" : "playback"; } catch (e) { facts.push("session " + errorName(e)); }
    }
    const track = mic.current?.stream.getAudioTracks()[0];
    const levels: number[] = [];
    let node: AudioBufferSourceNode | null = null;
    setState("playing");
    setAsked(null);
    setNote(`Playing option ${index + 1}: ${OPTIONS[index]}`);
    const quiet = mic.current?.level() ?? 0;
    try {
      if (index === 6) { mic.current?.close(); mic.current = null; }
      await chosen;
      const timer = window.setInterval(() => { if (mic.current) levels.push(mic.current.level()); }, 60);
      try {
        await new Promise<void>((resolve, reject) => {
          const limit = window.setTimeout(() => { facts.push("timed out"); resolve(); }, 9000);
          const done = () => { window.clearTimeout(limit); resolve(); };
          cancel.current = done;
          audio.onended = done;
          audio.onerror = () => { window.clearTimeout(limit); reject(new Error("Playback failed")); };
          const fail = (e: unknown) => { window.clearTimeout(limit); reject(e); };
          if (index === 0 || index === 4) {
            void ctx.decodeAudioData(clip.raw.slice(0)).then(async buffer => {
              node = ctx.createBufferSource();
              node.buffer = buffer;
              node.onended = done;
              if (index === 4) {
                const out = ctx.createMediaStreamDestination();
                node.connect(out);
                audio.srcObject = out.stream;
                await audio.play();
              } else node.connect(ctx.destination);
              node.start();
            }).catch(fail);
          } else {
            audio.src = clip.url;
            void audio.play().catch(fail);
          }
        });
      } finally { window.clearInterval(timer); }
    } catch (e) {
      facts.push("play " + errorName(e));
    } finally {
      cancel.current = null;
      audio.pause();
      audio.srcObject = null;
      try { (node as AudioBufferSourceNode | null)?.stop(); } catch { /* already ended */ }
      node = null;
    }
    // A loudspeaker reaches the mic far more strongly than the earpiece.
    const heard = levels.length ? [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.8)] : null;
    api.voiceEvent("speaker-test", `option ${index + 1} ${OPTIONS[index]} / ${facts.join(", ") || "played"} / mic heard ` +
      `${heard === null ? "n/a" : db(heard)} dB, quiet ${db(quiet)} dB / track ${track?.readyState ?? "none"}${track?.muted ? " muted" : ""} / session ${session?.type ?? "unsupported"}`);
    if (session && before !== undefined && session.type !== before) { try { session.type = before; } catch { /* keep going */ } }
    if (run !== generation.current || !alive.current) return;
    if (!mic.current || track?.readyState === "ended") {
      mic.current?.close();
      mic.current = null;
      await openMic().catch(() => { facts.push("mic did not reopen"); });
    }
    if (run !== generation.current || !alive.current) { stop(); return; }
    setState("ready");
    setAsked(index);
    setNote(`Option ${index + 1}: ${facts.join(", ") || "played"}. Where did you hear it?`);
  };

  const answer = (where: string) => {
    if (asked === null) return;
    api.voiceEvent("speaker-test", `option ${asked + 1} heard from ${where}`);
    setAsked(null);
    setNote(`Saved option ${asked + 1}: ${where}. Try the next number.`);
  };
  const pill = "rounded-full border px-3 py-2 disabled:opacity-40";

  return (
    <div className="space-y-2">
      {state === "idle" ? (
        <button type="button" className={pill} disabled={disabled} onClick={() => void start()}>Find the loudspeaker</button>
      ) : (
        <div className="flex flex-wrap gap-2">
          {OPTIONS.map((name, i) => (
            <button key={name} type="button" className={pill} aria-label={`Option ${i + 1}: ${name}`} disabled={state !== "ready"}
              onClick={() => void play(i)}>{i + 1}</button>
          ))}
          <button type="button" className={pill} onClick={() => { stop(); setState("idle"); setAsked(null); setNote("Test ended. Results saved."); }}>End test</button>
        </div>
      )}
      {asked !== null && <div className="flex flex-wrap gap-2">
        {["loudspeaker", "earpiece", "nowhere"].map(w => <button key={w} type="button" className={pill} onClick={() => answer(w)}>{w[0].toUpperCase() + w.slice(1)}</button>)}
      </div>}
      {note && <p role="status">{note}</p>}
    </div>
  );
};
