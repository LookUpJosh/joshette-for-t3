import test from "node:test";
import assert from "node:assert/strict";
import { sharedVoicePlayer as player, EARPIECE_ECHO_DB } from "../web/src/voiceAudio.ts";
import { SpectralTalkDetector, EchoPath } from "../web/src/echoModel.ts";

let devices = [];
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  mediaDevices: { enumerateDevices: async () => devices },
} });
const out = (deviceId, label) => ({ kind: "audiooutput", deviceId, label });
const phone = [out("default", "Default - Speaker"), out("s", "Speaker"), out("e", "Earpiece")];

let offered = false, logged = [], moves = [];
function call(outputs = phone) {
  devices = outputs;
  const audio = { sinkId: "", paused: false, pause() {}, async setSinkId(id) { moves.push(id); this.sinkId = id; } };
  Object.assign(player, { streamToSpeaker: true, speakerOn: true, speakerOut: { audio }, route: "Stream", ctx: { sampleRate: 48000 } });
  player.forgetMove();
  offered = false; logged = []; moves = [];
  player.onEarpiece = (needs) => { offered = needs; };
  player.onEvent = (event, detail) => logged.push(`${event} ${detail}`);
}

test("a weak echo offers the tap although iOS says speaker, and the tap moves the reply", async () => {
  call();
  await player.checkRoute();
  assert.equal(offered, false);
  player.noteEcho(-32);
  assert.equal(offered, true);
  assert.deepEqual(moves, [], "nothing moves without a tap");
  assert.ok(logged.some((l) => /echo -32 dB sounds like the earpiece/.test(l)));
  await player.checkRoute();
  assert.equal(offered, true, "the next route check keeps it");
  assert.equal(await player.moveToSpeaker(), true);
  assert.deepEqual(moves, ["s"]);
  assert.equal(offered, false);
  player.noteEcho(-32);
  assert.equal(offered, false, "speaker already chosen");
});

test("a loud reply offers nothing and withdraws an offer", async () => {
  call();
  await player.checkRoute();
  player.noteEcho(EARPIECE_ECHO_DB + 1);
  assert.equal(offered, false);
  player.noteEcho(-27);
  player.noteEcho(3);
  assert.equal(offered, false);
  assert.equal(player.moveToSpeaker(), null);
});

test("never with headphones or a car, without a reading, or for native voice", async () => {
  for (const extra of [out("h", "AirPods Pro"), out("c", "CarPlay")]) {
    call([...phone, extra]);
    await player.checkRoute();
    player.noteEcho(-35);
    assert.equal(offered, false);
  }
  call();
  await player.checkRoute();
  player.noteEcho(null);
  player.route = "Native";
  player.noteEcho(-35);
  assert.equal(offered, false);
});

test("headphones connected after the offer withdraw it", async () => {
  call();
  await player.checkRoute();
  player.noteEcho(-30);
  devices = [...phone, out("h", "AirPods")];
  await player.checkRoute();
  assert.equal(offered, false);
});

test("no echo is reported until it was measured", () => {
  const path = new EchoPath(), detector = new SpectralTalkDetector(path);
  assert.equal(detector.echo(), null);
  path.lag = 11;
  assert.equal(detector.echo(), null);
});
