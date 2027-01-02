import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Airplay, Mic, MicOff, Phone, Play, Volume2, X } from "lucide-react";
import { CallIndicator, type CallStage } from "./CallIndicator";

/** What the iPhone app says about the call its own audio engine is running. */
export interface NativeCallState {
  active: boolean;
  stage: "listening" | "thinking" | "speaking" | "muted" | "paused" | "failed";
  status: string;
  heard: string;
  muted: boolean;
  speaker: boolean;
  output: string;
  error: string;
  build: string;
  /** Typed words waiting for the reply before them. */
  queued?: string[];
  /** Typed words the call could not send. The page sends them and says which it has. */
  unsent: Array<{ id: string; text: string }>;
}

type CallHandler = { postMessage: (message: { cmd: string; text?: string; ids?: string[] }) => void };
const handler = (): CallHandler | undefined =>
  (window as Window & { webkit?: { messageHandlers?: { zeusCall?: CallHandler } } }).webkit?.messageHandlers?.zeusCall;

export const tellNative = (cmd: "ready" | "mute" | "speaker" | "route" | "resume" | "end" | "say", text?: string) =>
  handler()?.postMessage({ cmd, text });

declare global {
  interface Window {
    __zeusNativeCall?: (state: NativeCallState) => boolean;
    __zeusNativeCallShown?: boolean;
  }
}

/** The app's call while there is one. Answering `true` tells the app this page shows it, so it opens no screen of its own. */
export function useNativeCall(onUnsent: (words: NativeCallState["unsent"]) => void): NativeCallState | null {
  const [call, setCall] = useState<NativeCallState | null>(null);
  const unsent = useRef(onUnsent);
  unsent.current = onUnsent;
  useEffect(() => {
    if (!handler()) return;
    const take = (state: NativeCallState) => {
      setCall(state.active ? state : null);
      if (state.unsent.length) {
        unsent.current(state.unsent);
        handler()?.postMessage({ cmd: "sent", ids: state.unsent.map((words) => words.id) });
      }
      return true;
    };
    window.__zeusNativeCall = take;
    tellNative("ready");
    return () => { if (window.__zeusNativeCall === take) delete window.__zeusNativeCall; };
  }, []);
  return call;
}

const STAGE: Record<NativeCallState["stage"], CallStage> =
  { listening: "listening", thinking: "thinking", speaking: "speaking", muted: "muted", paused: "tap", failed: "tap" };

/** The iPhone app's call, drawn in the same places as the web call. It plays and records nothing itself. */
export function NativeCall({ call, indicatorSlot, controlsSlot, miniSlot }: {
  call: NativeCallState;
  indicatorSlot: HTMLElement | null;
  controlsSlot: HTMLElement | null;
  miniSlot: HTMLElement | null;
}) {
  const stopped = call.stage === "failed";
  // The app watches for this and puts up its own call screen when the page is no longer showing the call.
  useEffect(() => {
    window.__zeusNativeCallShown = true;
    return () => { window.__zeusNativeCallShown = false; };
  }, []);
  const mark = (
    <button type="button" className="pointer-events-auto block rounded-full" aria-label={call.status}
      onClick={() => { if (call.stage === "paused") tellNative("resume"); }}>
      <CallIndicator stage={STAGE[call.stage]} level={call.heard || call.stage === "speaking" ? 0.5 : 0} />
    </button>
  );
  const button = (size: string, label: string, onClick: () => void, icon: React.ReactNode) => (
    <button type="button" onClick={onClick} title={label} aria-label={label}
      className={`duet-glass pointer-events-auto flex ${size} shrink-0 items-center justify-center rounded-full transition active:scale-95`}
      style={{ color: "var(--text-primary)" }}>
      {icon}
    </button>
  );
  const mic = (size: string) => call.stage === "paused"
    ? button(size, "Resume call", () => tellNative("resume"), <Play className="h-[22px] w-[22px]" />)
    : button(size, call.muted ? "Unmute" : "Mute", () => tellNative("mute"),
      call.muted ? <MicOff className="h-[22px] w-[22px]" style={{ color: "var(--alert)" }} /> : <Mic className="h-[22px] w-[22px]" />);
  const end = (size: string) => button(size, "End call", () => tellNative("end"), <X className="h-6 w-6" />);
  const note = call.error || (call.stage === "paused" ? "Paused" : "");

  return (
    <>
      {indicatorSlot && createPortal(
        <>
          {mark}
          <span role="status" className="sr-only">{call.status}</span>
          {call.heard && <div aria-hidden data-heard className="max-h-9 w-full max-w-[21rem] overflow-hidden px-3 text-center text-[14px] leading-[18px]"
            style={{ color: "var(--text-secondary)" }}>{call.heard}</div>}
          {call.queued?.map((text, i) => <div key={i} className="max-w-[20rem] truncate px-2 text-[12.5px]"
            style={{ color: "var(--text-muted)" }}>Next: {text}</div>)}
          {note && <div className="pointer-events-auto max-w-[20rem] px-2 text-center text-[12.5px] leading-tight"
            style={{ color: "var(--text-secondary)" }}>{note}</div>}
          <div className="pointer-events-auto mt-1 flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
            {!stopped && button("h-10 w-10", call.speaker ? "Receiver" : "Speaker", () => tellNative("speaker"),
              call.speaker ? <Phone className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />)}
            {!stopped && button("h-10 w-10", "Choose audio output", () => tellNative("route"), <Airplay className="h-4 w-4" />)}
            <span>{call.output} · Build {call.build}</span>
          </div>
        </>, indicatorSlot)}
      {controlsSlot && createPortal(<>{!stopped && mic("h-[54px] w-[54px]")}{end("h-[54px] w-[54px]")}</>, controlsSlot)}
      {miniSlot && createPortal(<>{mark}{!stopped && mic("h-10 w-10")}{end("h-10 w-10")}</>, miniSlot)}
    </>
  );
}
