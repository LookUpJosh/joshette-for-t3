export type OutputMode = "speaker" | "handset";
const preference = "zeus.voice.output";

export const isIOSDevice = () => typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

type VoiceToggle = "native" | "softwareEcho" | "earlyMic";
/**
 * Both are on by default on iPhone and iPad. Choices saved there before version 14 came from
 * diagnosing playback, so a new key leaves them behind. Elsewhere both stay off unless chosen.
 */
const toggleKey = (name: VoiceToggle) => "zeus.voice." + name + (isIOSDevice() ? ".v14" : "");
export function loadVoiceToggle(name: VoiceToggle): boolean {
  const ios = isIOSDevice();
  if (name === "softwareEcho" && !ios) return false;
  // Off until an iPhone confirms that opening the mic this soon keeps replies on the loudspeaker.
  if (name === "earlyMic") { try { return ios && localStorage.getItem(toggleKey(name)) === "yes"; } catch { return false; } }
  try { return (localStorage.getItem(toggleKey(name)) ?? (ios ? "yes" : "no")) === "yes"; }
  catch { return ios; }
}
export function saveVoiceToggle(name: VoiceToggle, on: boolean) {
  try { localStorage.setItem(toggleKey(name), on ? "yes" : "no"); } catch { /* session only */ }
}

export function loadOutputMode(): OutputMode {
  try { return localStorage.getItem(preference) === "handset" ? "handset" : "speaker"; }
  catch { return "speaker"; }
}

export function saveOutputMode(mode: OutputMode) {
  try { localStorage.setItem(preference, mode); } catch { /* session only */ }
}

// A session type is a hint about duplex use, never proof of a physical route.
export function hintDuplex(enabled: boolean, playbackOnly = false) {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (!session) return;
  const previous = session.type;
  // Do not pin loudspeaker playback to a communications session. iOS can
  // choose a different volume domain and keep it after mic release.
  const next = enabled ? "play-and-record" : playbackOnly ? "playback" : "auto";
  if (previous === next) return;
  try { session.type = next; } catch { return; }
  return () => {
    try { if (session.type === next) session.type = previous; } catch {}
  };
}

type Sink = { sinkId?: string; setSinkId?: (id: string) => Promise<void> };
type Device = Pick<MediaDeviceInfo, "kind" | "deviceId" | "label">;
const earpiece = /\b(earpiece|handset|receiver)\b/i;
const loudspeaker = /^speaker$|\b(built.in speaker|phone speaker|speakerphone|ip(hone|ad) speaker)\b/i;
const phoneMic = /^(iphone|ipad|built.in|internal|phone|default)\b|\bearpiece\b/i;

export const outputKind = (d: Device) => d.deviceId === "default" || d.deviceId === "communications" ? "default"
  : earpiece.test(d.label) ? "earpiece" : loudspeaker.test(d.label) ? "speaker" : d.label ? "external" : "unnamed";

// Naming the loudspeaker would override headphones, so leave the choice to the system when any are present.
const hasExternal = (devices: Device[]) => devices.some(d => d.kind === "audiooutput" ? outputKind(d) === "external"
  : d.kind === "audioinput" && !!d.label && !phoneMic.test(d.label));

/** The kind of device behind the "Default - ..." entry. */
function systemOutput(outputs: MediaDeviceInfo[]) {
  const system = outputs.find(d => d.deviceId === "default");
  return system ? outputKind({ kind: system.kind, deviceId: "", label: system.label.replace(/^default\s*-\s*/i, "") }) : "unknown";
}

/** Where the system is sending sound now, by kind only. iOS names its outputs while the mic is live. */
export async function currentOutput() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const outputs = devices.filter(d => d.kind === "audiooutput");
  const kind = systemOutput(outputs);
  return { kind, external: hasExternal(devices), speakerId: outputs.find(d => d.deviceId && outputKind(d) === "speaker")?.deviceId ?? null };
}

const carPlay = /car\s?play/i;
const carName = /\b(car|auto|hands.?free\w*|honda|acura|toyota|lexus|ford|sync|chevy|chevrolet|gmc|nissan|hyundai|kia|mazda|subaru|bmw|audi|volkswagen|vw|volvo|mercedes|jeep|ram|uconnect|tesla)\b/i;

/**
 * True when a connected accessory is not getting the sound. With the mic open, iOS can play on the phone itself
 * instead of the car, over Bluetooth or USB: the car is listed, but the system output is the phone (seen on an
 * iPhone). A Bluetooth car can also show only by its name or 16 kHz hands-free rate.
 * Only kinds are reported: device names can identify people.
 */
export async function accessoryBypassed(rate: number) {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  const outputs = devices.filter(d => d.kind === "audiooutput");
  const system = systemOutput(outputs), listed = outputs.some(d => outputKind(d) === "external");
  const play = devices.some(d => carPlay.test(d.label)), named = devices.some(d => !carPlay.test(d.label) && carName.test(d.label));
  const onPhone = listed && (system === "speaker" || system === "earpiece");
  // The hands-free link is fine as long as the system plays through it.
  const bypassed = onPhone || (system !== "external" && !play && (named || (rate > 0 && rate <= 16000)));
  const mics = devices.filter(d => d.kind === "audioinput");
  const carMic = mics.find(d => d.deviceId && d.deviceId !== "default" && !!d.label && !phoneMic.test(d.label))?.deviceId ?? null;
  const kinds = outputs.map(d => carPlay.test(d.label) ? "carplay" : carName.test(d.label) ? "car" : outputKind(d));
  const heard = mics.map(d => !d.label ? "unnamed" : phoneMic.test(d.label) ? "phone" : "external");
  return { bypassed, listed, playing: system === "external", carMic,
    detail: `outputs ${kinds.join(",") || "none"} / mics ${heard.join(",") || "none"} / system ${system} / hardware ${rate} Hz` };
}

/** A fresh context inherits the rate the hardware is running at now. */
export function hardwareRate() {
  try {
    const ctx = new AudioContext();
    const rate = ctx.sampleRate;
    void ctx.close();
    return rate;
  } catch { return 0; }
}

const fallback = "Earpiece unavailable. Audio may play aloud. Use headphones for privacy.";
/**
 * iOS moves playback to the earpiece when the mic opens without its echo cancellation, and only
 * names its outputs once the mic is live. Call again after the mic starts.
 */
export async function selectVoiceOutput(mode: OutputMode, target: Sink | null, onOutputs?: (summary: string) => void) {
  const system = "Using system output. Headphones and Bluetooth may take priority.";
  if (!target?.setSinkId) {
    onOutputs?.("no output selection");
    return mode === "handset" ? fallback : system;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter(d => d.kind === "audiooutput");
    const external = hasExternal(devices);
    const wanted = mode === "handset" ? "earpiece" : "speaker";
    const sink = mode === "speaker" && external ? undefined
      : outputs.find(d => d.deviceId && outputKind(d) === wanted);
    const id = sink?.deviceId ?? "";
    // Kinds only: Bluetooth names can identify people.
    const summary = `outputs ${outputs.map(outputKind).join(",") || "none"}${external ? " / headphones" : ""} / chose ${sink ? wanted : "system"}`;
    try {
      if ((target.sinkId ?? "") !== id || target.sinkId === undefined) await target.setSinkId(id);
      onOutputs?.(summary);
    } catch (error) {
      onOutputs?.(summary + " / refused " + (error instanceof Error ? error.name : ""));
      throw error;
    }
    if (sink) return "Selected output: " + sink.label;
  } catch {
    try { await target.setSinkId(""); } catch {}
    if (mode === "speaker") return "Speaker selection failed. Check the system output.";
  }
  return mode === "handset" ? fallback : system;
}
