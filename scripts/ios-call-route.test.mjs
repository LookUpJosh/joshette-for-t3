// Source checks only: Swift cannot be built or run here, and only a phone can say where sound comes out.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const engine = fs.readFileSync("ios/Zeus/NativeVoiceEngine.swift", "utf8");
const api = fs.readFileSync("ios/Zeus/CallProtocol.swift", "utf8");

test("one place sets the call's audio session, so a tap and a rebuild cannot disagree", () => {
  const call = engine.slice(engine.indexOf("private func applyRoute"), engine.indexOf("private func stopEngine"));
  assert.match(call, /mode: \.default/);
  assert.match(call, /if preferSpeaker \{ options\.insert\(\.defaultToSpeaker\) \}/);
  assert.equal(engine.match(/setCategory\(\.playAndRecord/g).length, 1);
  assert.doesNotMatch(engine, /mode: \.voiceChat/);
});

test("the receiver tap clears the override, and headphones are only overridden by a tap", () => {
  assert.match(engine, /overrideOutputAudioPort\(\.none\)/);
  assert.match(engine, /else if forceSpeaker \{ try session\.overrideOutputAudioPort\(\.speaker\) \}/);
});

test("the route iOS reports is logged by port type, without device names", () => {
  assert.match(engine, /portType\.rawValue/);
  assert.match(engine, /transport\?\.noteRoute/);
  assert.match(api, /"native-route"/);
});

test("the call screen and the route log say which build is running", () => {
  const view = fs.readFileSync("ios/Zeus/NativeCallView.swift", "utf8");
  const workflow = fs.readFileSync(".github/workflows/ios-unsigned-ipa.yml", "utf8");
  assert.match(view, /CFBundleVersion/);
  assert.match(view, /Text\("Build \\\(appBuild\)"\)/);
  assert.match(engine, /build=\\\(appBuild\)/);
  assert.match(workflow, /CURRENT_PROJECT_VERSION="\$GITHUB_RUN_NUMBER"/);
});
