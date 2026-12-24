import { EchoCancelledBargeInMonitor } from "./bargeIn";
import type { ZeusVoicePlayer } from "./voiceAudio";

/** The most the rehearsal's mic may take to open. The first one of a page took up to 0.8 s on the user's iPhone. */
export const REHEARSAL_LIMIT_MS = 1200;

/**
 * Opens and closes the talk-over mic once, unheard, before the first reply of a call.
 *
 * The first time a page opens this mic, iOS may send the reply to the earpiece. In the voice log every quiet reply
 * (echo of -31 to -38 dB) was such a first one, up to 18.8, and no later one was. Playing something before or after
 * the mic of speech recognition did not help. So the first one happens here, with an inaudible sound where the reply
 * would be, and the reply gets the second.
 *
 * Call it only while no other mic is open. `cancel` closes the mic at once.
 */
export function rehearseMic(player: ZeusVoicePlayer, softwareEcho: boolean): { done: Promise<string>; cancel: () => void } {
  const monitor = new EchoCancelledBargeInMonitor({ isIOS: true, softwareEcho });
  const began = performance.now();
  let finish: (how: string) => void = () => {};
  const opened = new Promise<string>((resolve) => { finish = resolve; });
  const timer = setTimeout(() => finish("timed out"), REHEARSAL_LIMIT_MS);
  void monitor.start({
    getAudioContext: () => player.getAudioContext(),
    ensureContextRunning: () => player.ensureRunning(),
    getTtsLevel: () => 0,
    getEchoReference: () => player.echoReference(),
    onFirstFrame: () => finish("ready"),
    onCaptureEnded: () => finish("lost"),
    onBargeIn: () => {},
  }).then((ok) => { if (!ok) finish(`refused ${monitor.failure}`.trim()); }, () => finish("failed"));
  const done = opened.then(async (how) => {
    if (how === "ready") await player.warmSpeaker(undefined, true, true);
    return `${how} in ${Math.round(performance.now() - began)} ms`;
  }).finally(() => { clearTimeout(timer); monitor.stop(); });
  return { done, cancel: () => { monitor.stop(); finish("stopped"); } };
}
