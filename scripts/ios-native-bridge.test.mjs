// Milestone 2 verification: web <-> native iOS WKWebView bridges (__zeusNativeOpen & zeusBadge)
// plus structural/safety checks for ios/ XcodeGen project, Info.plist, AppIcon, and GitHub Actions IPA workflow.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { showBadge } from "../web/src/badge.ts";
import { zeus as realZeus, phone as realPhone, browser } from "./lib/realZeus.mjs";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function fakeCaches() {
  const boxes = new Map();
  return {
    boxes,
    has: async (name) => boxes.has(name),
    open: async (name) => {
      const box = boxes.get(name) ?? boxes.set(name, new Map()).get(name);
      return {
        match: async (k) => box.get(k)?.clone(),
        put: async (k, v) => { box.set(k, v); },
        delete: async (k) => box.delete(k),
        keys: async () => [...box.keys()],
      };
    },
  };
}

test("showBadge forwards { count, rev } to WKWebView zeusBadge even when navigator.setAppBadge is absent", async () => {
  const posted = [];
  const nativeHandler = { postMessage: (msg) => posted.push(msg) };
  const store = fakeCaches();

  await showBadge({ count: 3, rev: 10 }, {}, store, 4000, nativeHandler);
  await showBadge({ count: 1, rev: 5 }, {}, store, 4000, nativeHandler); // stale rev must be ignored
  await showBadge({ count: 0, rev: 20 }, {}, store, 4000, nativeHandler);
  await showBadge({ count: -1, rev: 30 }, {}, store, 4000, nativeHandler); // invalid count ignored
  await showBadge({ count: 1.5, rev: 31 }, {}, store, 4000, nativeHandler); // non-integer ignored
  await showBadge(undefined, {}, store, 4000, nativeHandler);

  assert.deepEqual(posted, [
    { count: 3, rev: 10 },
    { count: 0, rev: 20 },
  ]);
});

test("showBadge preserves navigator.setAppBadge alongside zeusBadge and isolates bridge errors", async () => {
  const webCalls = [];
  const nativeCalls = [];
  const nav = {
    setAppBadge: async (n) => webCalls.push(n),
    clearAppBadge: async () => webCalls.push(0),
  };

  await showBadge({ count: 4, rev: 10 }, nav, fakeCaches(), 4000, {
    postMessage: (m) => nativeCalls.push(m),
  });
  assert.deepEqual(nativeCalls, [{ count: 4, rev: 10 }]);
  assert.deepEqual(webCalls, [4]);

  // Native bridge throwing must never break PWA setAppBadge.
  const webOnly = [];
  await showBadge(
    { count: 2, rev: 11 },
    { setAppBadge: async (n) => webOnly.push(n), clearAppBadge: async () => webOnly.push(0) },
    fakeCaches(),
    4000,
    { postMessage: () => { throw new Error("native bridge unavailable"); } },
  );
  assert.deepEqual(webOnly, [2]);

  // Web setAppBadge throwing must not stop native bridge from receiving the count.
  const nativeOnly = [];
  await showBadge(
    { count: 5, rev: 12 },
    { setAppBadge: async () => { throw new Error("NotAllowedError"); }, clearAppBadge: async () => {} },
    fakeCaches(),
    4000,
    { postMessage: (m) => nativeOnly.push(m) },
  );
  assert.deepEqual(nativeOnly, [{ count: 5, rev: 12 }]);
});

test("showBadge auto-discovers window.webkit.messageHandlers.zeusBadge by default", async () => {
  const previousWindow = globalThis.window;
  const posted = [];
  globalThis.window = {
    webkit: {
      messageHandlers: {
        zeusBadge: { postMessage: (msg) => posted.push(msg) },
      },
    },
  };
  try {
    await showBadge({ count: 7, rev: 42 }, {}, fakeCaches());
    assert.deepEqual(posted, [{ count: 7, rev: 42 }]);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("real app: WKWebView zeusBadge bridge and window.__zeusNativeOpen route question, channel, and session cleanly", { skip: !browser && "no browser" }, async (t) => {
  let gardenId = "";
  const z = await realZeus(t, (store) => {
    store.badge();
    const garden = store.createChannel({ name: "garden" });
    gardenId = garden.id;
    store.addMessage({
      channelId: "everything",
      role: "assistant",
      source: "chat",
      content: "Main chat unread reply.",
      createdAt: new Date(Date.now() + 1000).toISOString(),
    });
    store.addMessage({
      channelId: garden.id,
      role: "assistant",
      source: "chat",
      content: "Garden roses are blooming nicely.",
      createdAt: new Date(Date.now() + 2000).toISOString(),
    });
    store.addMessage({
      channelId: "everything",
      role: "assistant",
      source: "proactive",
      content: "A session paused and needs your input.",
      createdAt: new Date(Date.now() + 3000).toISOString(),
      cards: [{
        id: "card_q_native_1",
        kind: "t3_question",
        status: "pending",
        title: "Native deep-link question check",
        summary: "Choose a color to continue.",
        threadId: "thread_native_1",
        createdAt: new Date(Date.now() + 3000).toISOString(),
      }],
    });
  });

  const p = await realPhone(z);
  const pageErrors = [];
  await p.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__nativeBadges = [];
      window.__hidden = true;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => window.__hidden });
      Object.defineProperty(navigator, "setAppBadge", { configurable: true, value: undefined });
      Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: undefined });
      window.webkit = {
        messageHandlers: {
          zeusBadge: { postMessage: (msg) => window.__nativeBadges.push(msg) }
        }
      };
      window.addEventListener("error", (e) => { (window.__errs ||= []).push(e.message); });
    `,
  });

  await p.go(null);

  // 1. Native zeusBadge receives unread count while hidden even without navigator.setAppBadge.
  assert.ok(
    await p.until(`window.__nativeBadges.some((b) => b.count === 3 && typeof b.rev === "number")`),
    "WKWebView zeusBadge bridge should receive initial unread count 3",
  );

  // 2. window.__zeusNativeOpen is registered and routes a question card cleanly.
  assert.equal(await p.js(`typeof window.__zeusNativeOpen`), "function");
  assert.equal(await p.js(`window.__zeusNativeOpen({ question: "card_q_native_1" })`), true);
  assert.ok(
    await p.until(`document.querySelector('section[role="dialog"][aria-label="A question from a session"]')?.textContent?.includes("Native deep-link question check")`),
    "question deep link should open the question dialog with the matching card",
  );

  // 3. Routing to a channel closes the question dialog and opens that channel.
  assert.equal(await p.js(`window.__zeusNativeOpen({ channel: ${JSON.stringify(gardenId)} })`), true);
  assert.ok(
    await p.until(`!document.querySelector('section[role="dialog"][aria-label="A question from a session"]') && document.body.textContent.includes("Garden roses are blooming nicely.")`),
    "channel deep link should dismiss the question modal and show the target channel",
  );

  // 4. Making the page visible marks that channel read and pushes a lower badge count to zeusBadge.
  await p.js(`window.__hidden = false; document.dispatchEvent(new Event("visibilitychange")); 1`);
  assert.ok(
    await p.until(`window.__nativeBadges.at(-1)?.count === 2`),
    "reading the garden channel should forward updated badge count 2 to zeusBadge",
  );

  // 5. Routing to a session switches out of the channel view cleanly.
  assert.equal(await p.js(`window.__zeusNativeOpen({ session: "thread_native_1" })`), true);
  assert.ok(
    await p.until(`!document.body.textContent.includes("Garden roses are blooming nicely.")`),
    "session deep link should switch to the session view",
  );

  // 6. Malformed or empty inputs never throw; bare {} returns true without crashing.
  assert.equal(await p.js(`window.__zeusNativeOpen(null)`), false);
  assert.equal(await p.js(`window.__zeusNativeOpen("not-an-object")`), false);
  assert.equal(await p.js(`window.__zeusNativeOpen({})`), true);

  // 7. Injection-style query payload serialized through JSON matches DeepLinkRouter.nativeOpenScript safety.
  const hostilePayload = JSON.stringify({ question: `"; window.__pwned = 1; //</script>` })
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
    .replace(/<\//g, "<\\/");
  const ran = await p.js(`(function(){if(typeof window.__zeusNativeOpen==='function'){return Boolean(window.__zeusNativeOpen(${hostilePayload}));}return false;})()`);
  assert.equal(ran, true);
  assert.equal(await p.js(`Boolean(window.__pwned)`), false, "hostile query param must never execute as JS");

  // 8. Non-image attachment download endpoint matches WebShellView's WKDownload contract.
  const uploadCheck = await p.js(`(async () => {
    const up = await fetch("/api/uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "notes.txt", mimeType: "text/plain", dataBase64: btoa("hello from zeus") }),
    });
    const att = await up.json();
    const dl = await fetch(att.url);
    const missing = await fetch("/api/uploads/nonexistent-id/missing.txt");
    return {
      upStatus: up.status,
      url: att?.url,
      dlStatus: dl.status,
      contentType: dl.headers.get("content-type"),
      disposition: dl.headers.get("content-disposition"),
      text: await dl.text(),
      missingStatus: missing.status,
    };
  })()`);
  assert.equal(uploadCheck.upStatus, 200);
  assert.match(uploadCheck.url, /^\/api\/uploads\/.+\/notes\.txt$/);
  assert.equal(uploadCheck.dlStatus, 200);
  assert.match(uploadCheck.contentType ?? "", /application\/octet-stream/i);
  assert.match(uploadCheck.disposition ?? "", /attachment/i);
  assert.equal(uploadCheck.text, "hello from zeus");
  assert.equal(uploadCheck.missingStatus, 404);

  const errs = await p.js(`window.__errs || []`);
  assert.deepEqual([...pageErrors, ...errs], []);
});

test("ios/project.yml is a valid single-target XcodeGen spec with zero restricted entitlements", () => {
  const yml = read("ios/project.yml");
  assert.match(yml, /^name:\s*Zeus\b/m);
  assert.match(yml, /^\s*iOS:\s*"?16\.0"?/m);
  assert.match(yml, /^\s*Zeus:\s*\n\s*type:\s*application\s*\n\s*platform:\s*iOS/m);
  assert.match(yml, /excludes:\s*\n\s*-\s*Info\.plist/m, "Info.plist must be excluded from Copy Bundle Resources");
  assert.match(yml, /INFOPLIST_FILE:\s*Zeus\/Info\.plist/);
  assert.match(yml, /GENERATE_INFOPLIST_FILE:\s*NO/);
  assert.match(yml, /ASSETCATALOG_COMPILER_APPICON_NAME:\s*AppIcon/);
  assert.match(yml, /SWIFT_VERSION:\s*"5\.0"/);
  assert.match(yml, /CODE_SIGN_STYLE:\s*Manual/);
  assert.match(yml, /DEVELOPMENT_TEAM:\s*""/);
  assert.match(yml, /^schemes:\s*\n\s*Zeus:/m);

  // Single target = 1 free Apple ID slot.
  const targetTypes = yml.match(/^\s+type:\s+\S+/gm) ?? [];
  assert.equal(targetTypes.length, 1, "must define exactly 1 target for free Apple ID budget");

  // Zero restricted entitlements anywhere in project.yml.
  for (const forbidden of ["CODE_SIGN_ENTITLEMENTS", "aps-environment", "associated-domains", "icloud", "app-groups", ".entitlements"]) {
    assert.ok(!yml.toLowerCase().includes(forbidden.toLowerCase()), `project.yml must not include ${forbidden}`);
  }
});

test("ios/Zeus/Info.plist is well-formed XML registering zeus://, audio background mode, and Mic Test quick action", () => {
  const plist = read("ios/Zeus/Info.plist");
  assert.match(plist, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(plist, /<plist version="1\.0">/);
  assert.match(plist, /<\/plist>\s*$/);

  // Basic balanced container tag check.
  for (const tag of ["dict", "array", "key", "string"]) {
    const opens = (plist.match(new RegExp(`<${tag}>`, "g")) ?? []).length;
    const closes = (plist.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
    assert.equal(opens, closes, `Info.plist <${tag}> tags must be balanced (${opens} vs ${closes})`);
  }

  assert.match(plist, /<key>CFBundleURLTypes<\/key>/);
  assert.match(plist, /<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>zeus<\/string>\s*<\/array>/);
  assert.match(plist, /<key>NSCameraUsageDescription<\/key>/);
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>/);
  assert.match(plist, /<key>UILaunchScreen<\/key>/);
  assert.match(plist, /<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);

  // Only "audio" is allowed under UIBackgroundModes (no voip/location/etc.), and no blanket ATS weakening.
  assert.match(plist, /<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>\s*<\/array>/);
  assert.match(plist, /<key>UIApplicationShortcutItems<\/key>/);
  assert.match(plist, /<string>com\.zeusfort3\.zeus\.micTest<\/string>/);
  assert.match(plist, /<string>Mic Test \(2 min\)<\/string>/);
  assert.ok(!plist.includes("NSAllowsArbitraryLoads"), "Info.plist must not disable ATS globally");
});

test("ios/Zeus/Assets.xcassets includes valid metadata and a crisp opaque 1024x1024 AppIcon PNG", () => {
  const rootJson = JSON.parse(read("ios/Zeus/Assets.xcassets/Contents.json"));
  assert.equal(rootJson.info.version, 1);

  const launchBg = JSON.parse(read("ios/Zeus/Assets.xcassets/LaunchBackground.colorset/Contents.json"));
  assert.equal(launchBg.colors.length, 2, "LaunchBackground should provide light and dark variants");

  const appIconJson = JSON.parse(read("ios/Zeus/Assets.xcassets/AppIcon.appiconset/Contents.json"));
  assert.equal(appIconJson.images.length, 1);
  assert.equal(appIconJson.images[0].size, "1024x1024");
  assert.equal(appIconJson.images[0].filename, "AppIcon-1024.png");

  const png = fs.readFileSync(path.join(ROOT, "ios/Zeus/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png"));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "AppIcon-1024.png must have valid PNG signature");
  assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const colorType = png[25];
  assert.equal(width, 1024, "AppIcon width must be 1024");
  assert.equal(height, 1024, "AppIcon height must be 1024");
  assert.equal(colorType, 2, "AppIcon must be opaque RGB (colorType 2, no alpha channel)");
});

test("Swift shell files preserve idle audio isolation, 401/403 pairing retention, and standalone 2-min mic spike", () => {
  const coreShellSwiftFiles = [
    "ios/Zeus/ZeusApp.swift",
    "ios/Zeus/WebShellView.swift",
    "ios/Zeus/DeepLinkRouter.swift",
    "ios/Zeus/BadgeBridge.swift",
  ];
  const spikeFile = "ios/Zeus/BackgroundAudioSpike.swift";
  for (const file of [...coreShellSwiftFiles, spikeFile]) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} must exist`);
  }
  const voice = read("ios/Zeus/NativeVoiceEngine.swift");
  assert.match(voice, /request\.requiresOnDeviceRecognition = true/);
  assert.match(voice, /setActive\(false, options: \[\.notifyOthersOnDeactivation\]\)/);

  // Normal app shell files must never touch AVAudioSession so idle audio remains undisturbed.
  const coreShellSwift = coreShellSwiftFiles.map(read).join("\n");
  assert.ok(!coreShellSwift.includes("AVAudioSession"), "Core shell Swift files must leave AVAudioSession untouched");

  const zeusApp = read("ios/Zeus/ZeusApp.swift");
  assert.match(zeusApp, /@main\s+struct ZeusApp: App/);
  assert.match(zeusApp, /@UIApplicationDelegateAdaptor\(ZeusAppDelegate\.self\)/);
  assert.match(zeusApp, /class ZeusSceneDelegate: NSObject, UIWindowSceneDelegate/);
  assert.match(zeusApp, /static let micTestType = "com\.zeusfort3\.zeus\.micTest"/);
  assert.match(zeusApp, /BackgroundAudioSpikeView/);
  assert.match(zeusApp, /Locked-Screen Mic Test \(2 min\)/);
  assert.match(zeusApp, /pendingSheetAfterDismiss/);
  assert.match(zeusApp, /\.onOpenURL/);
  assert.match(zeusApp, /SecItemCopyMatching/);
  assert.match(zeusApp, /SecItemAdd/);
  assert.match(zeusApp, /AVCaptureMetadataOutput/);
  assert.match(zeusApp, /saveNonce\s*\+=\s*1/);
  assert.match(zeusApp, /if config\.baseOrigin != nil \{\s*presentSheet\(\.serverEditor\)/s);
  assert.match(zeusApp, /captureSession\.automaticallyConfiguresApplicationAudioSession\s*=\s*false/);
  assert.match(zeusApp, /availableMetadataObjectTypes\.contains\(\.qr\)/);

  const deepLink = read("ios/Zeus/DeepLinkRouter.swift");
  assert.match(deepLink, /case micTest/);
  assert.match(deepLink, /host == "mic-test"/);
  assert.match(deepLink, /shouldOpenMicTest = true/);
  assert.match(deepLink, /JSONSerialization\.data/);
  assert.match(deepLink, /\\u\{2028\}/);
  assert.match(deepLink, /window\.__zeusNativeOpen/);
  assert.match(deepLink, /func consumePendingTarget\(id: UUID\)/);

  const badge = read("ios/Zeus/BadgeBridge.swift");
  assert.match(badge, /enum OriginKey/);
  assert.match(badge, /securityOrigin\.`protocol`/);
  assert.match(badge, /securityOrigin\.port/);
  assert.match(badge, /static let handlerName = "zeusBadge"/);
  assert.match(badge, /message\.frameInfo\.isMainFrame/);
  assert.match(badge, /OriginKey\.make\(for:\s*message\.frameInfo\.securityOrigin\)\s*==\s*allowedOriginKey/);
  assert.match(badge, /setBadgeCount/);
  assert.match(badge, /requestAuthorization\(options:\s*\[\.badge\]\)/);
  assert.match(badge, /private func drainBadgeUpdates\(\) async/);
  assert.match(badge, /Int\(exactly:\s*doubleValue\)/);

  const webShell = read("ios/Zeus/WebShellView.swift");
  assert.match(webShell, /WKWebsiteDataStore\.default\(\)|\.websiteDataStore\s*=\s*\.default\(\)/);
  assert.match(webShell, /SFSafariViewController/);
  assert.match(webShell, /UIActivityViewController/);
  const policy = webShell.split("async -> WKNavigationActionPolicy")[1]?.split("func webView(")[0];
  assert.match(policy, /UIApplication\.shared\.open\(url, options: \[:\], completionHandler: nil\)/);
  assert.match(webShell, /\.id\("\\\(OriginKey\.make\(for: baseOrigin\)\)#\\\(saveNonce\)"\)/);
  assert.match(webShell, /\.onChange\(of: saveNonce\)/);
  assert.match(webShell, /uiView\.stopLoading\(\)/);
  assert.match(webShell, /badgeBridge\.allowedOriginKey\s*=/);
  assert.match(webShell, /decidePolicyFor navigationAction: WKNavigationAction\s*\)\s*async -> WKNavigationActionPolicy/s);
  assert.match(webShell, /decidePolicyFor navigationResponse: WKNavigationResponse\s*\)\s*async -> WKNavigationResponsePolicy/s);
  assert.match(webShell, /statusCode == 401 \|\| statusCode == 403/);
  assert.match(webShell, /static func shouldCommitFirstLoad\(statusCode: Int\?\) -> Bool/);
  assert.match(webShell, /\(200\.\.\.399\)\.contains\(statusCode\)/);
  assert.match(webShell, /if Self\.shouldCommitFirstLoad\(statusCode: lastMainFrameStatusCode\),/);
  assert.match(webShell, /if let statusCode = lastMainFrameErrorStatus/);
  assert.match(webShell, /WKDownloadDelegate/);
  assert.match(webShell, /decideDestinationUsing response: URLResponse,\s*suggestedFilename: String\s*\)\s*async -> URL\?/s);
  assert.match(webShell, /func downloadDidFinish\(_ download: WKDownload\)/);
  assert.match(webShell, /didFailWithError error: Error/);
  assert.match(webShell, /startDownload\(using:/);
  assert.match(webShell, /Download Failed/);
  assert.match(webShell, /decideMediaCapturePermissionsFor origin: WKSecurityOrigin,\s*initiatedBy frame: WKFrameInfo,\s*type: WKMediaCaptureType\s*\)\s*async -> WKPermissionDecision/s);
  assert.match(webShell, /frame\.isMainFrame && isSameOrigin\(origin\)/);
  assert.match(webShell, /isSameOriginMainFrame\(navigationAction\.sourceFrame\)/);
  assert.match(webShell, /coordinator\.lastSaveNonce != saveNonce/);
  assert.match(webShell, /if let pending = coordinator\.pendingStartURL/);
  assert.match(webShell, /guard !coordinator\.hasUncommittedFirstLoad else \{ return \}\s*if let target = router\.pendingTarget,/);
  assert.match(webShell, /self\.lastHandledDeepLinkID == targetID/);
  assert.match(webShell, /self\.currentOriginKey == expectedOriginKey/);
  assert.match(webShell, /self\.lastSaveNonce == expectedSaveNonce/);
  assert.match(webShell, /self\.lastReloadNonce == expectedReloadNonce/);
  assert.match(webShell, /consumePendingTarget\(id:/);
  assert.match(webShell, /Change Server URL/);
  assert.match(webShell, /Retry/);
});

test("T3 thread links preserve %3A on taps, downloads and JS window.open, with Safari fallback", () => {
  const webShell = read("ios/Zeus/WebShellView.swift");
  assert.match(webShell, /onOpenExternalHTTP:\s*\{\s*url in\s*openExternalHTTP\(url\)\s*\}/s);
  assert.match(webShell, /static func isT3ThreadUniversalLink\(_ url: URL\) -> Bool/);
  assert.match(webShell, /components\.scheme\?\.lowercased\(\) == "https"/);
  assert.match(webShell, /components\.host\?\.lowercased\(\) == "app\.t3\.codes"/);
  assert.match(webShell, /let encodedPath = components\.percentEncodedPath/);
  assert.match(webShell, /encodedPath\.hasPrefix\("\/threads\/"\)/);
  assert.match(webShell, /encodedPath\.dropFirst\("\/threads\/"\.count\)\.first, first != "\/"/);
  assert.match(webShell, /value != "\." && value != "\.\."/);
  assert.match(webShell, /UIApplication\.shared\.open\(url, options: \[\.universalLinksOnly: true\]\)/);
  const openExternalBlock = webShell.split("private func openExternalHTTP(_ url: URL)")[1]?.split("private func cleanupSharedFileIfNeeded")[0] ?? "";
  assert.match(openExternalBlock, /isT3ThreadUniversalLink\(url\)/);
  assert.match(openExternalBlock, /if !opened \{\s*activeSheet = \.safari\(IdentifiableURL\(url: url\)\)\s*\}/s);
  assert.ok(!openExternalBlock.includes("URLComponents"), "openExternalHTTP must pass original url untouched to preserve %3A");
  const policy = webShell.split("async -> WKNavigationActionPolicy")[1]?.split("func webView(")[0];
  assert.match(policy, /if navigationAction\.shouldPerformDownload[^]*?if !isSameOrigin\(url\) \{\s*parent\.onOpenExternalHTTP\(url\)/);
  assert.match(policy, /if isSameOrigin\(url\) \{\s*return \.allow\s*\} else \{\s*parent\.onOpenExternalHTTP\(url\)\s*return \.cancel/);
  const popup = webShell.split("createWebViewWith configuration:")[1]?.split("func webView(")[0];
  assert.match(popup, /webView\.load\(URLRequest\(url: url\)\)\s*\}\s*\} else \{\s*parent\.onOpenExternalHTTP\(url\)/);
  const safariPresentSites = (webShell.match(/activeSheet = \.safari\(/g) ?? []).length;
  assert.equal(safariPresentSites, 2, "SafariSheet should only be presented inside openExternalHTTP (fallback + non-T3 links)");
});

test("Mic test uses the global AVAudioSession keys and releases audio after the test", () => {
  const spike = read("ios/Zeus/BackgroundAudioSpike.swift");
  assert.match(spike, /static let targetDurationSeconds: TimeInterval = 120\.0/);
  assert.match(spike, /private enum AudioTapHelper/);
  assert.match(spike, /private enum AudioPlaybackHelper/);
  assert.match(spike, /\.playAndRecord/);
  assert.match(spike, /mode:\s*\.voiceChat/);
  assert.match(spike, /\.defaultToSpeaker/);
  assert.match(spike, /\.allowBluetooth/);
  assert.match(spike, /completionCallbackType:\s*\.dataPlayedBack/);
  assert.match(spike, /setActive\(false, options:\s*\[\.notifyOthersOnDeactivation\]\)/);
  assert.match(spike, /AVAudioSession\.interruptionNotification/);
  assert.match(spike, /AVAudioSession\.routeChangeNotification/);
  assert.match(spike, /AVAudioSessionInterruptionTypeKey/);
  assert.match(spike, /AVAudioSessionInterruptionOptionKey/);
  assert.match(spike, /AVAudioSessionRouteChangeReasonKey/);
  assert.ok(!spike.includes("AVAudioSession.interruptionTypeKey"), "must use global AVAudioSessionInterruptionTypeKey");
  assert.ok(!spike.includes("AVAudioSession.interruptionOptionKey"), "must use global AVAudioSessionInterruptionOptionKey");
  assert.ok(!spike.includes("AVAudioSession.routeChangeReasonKey"), "must use global AVAudioSessionRouteChangeReasonKey");
  assert.match(spike, /AVAudioEngineConfigurationChange/);
  assert.match(spike, /didEnterBackgroundNotification/);
  assert.match(spike, /protectedDataWillBecomeUnavailableNotification/);
  assert.match(spike, /TEST ONLY — NOT CONNECTED TO LIVE CALLS/);
  assert.match(spike, /Stop Test/);
  assert.match(spike, /Start 2-Minute Mic Test/);
  assert.match(spike, /guard engine\.isRunning else/);
  assert.match(spike, /if isInterrupted \{/);
  assert.match(spike, /lockedNonZeroCoverage < 0\.90/);
  assert.match(spike, /startTask\?\.cancel\(\)/);
  assert.match(spike, /\.interactiveDismissDisabled\(controller\.isRunning \|\| controller\.isStarting\)/);

  // Local-only guarantee: spike must never write audio files, upload over network, or touch WKWebView.
  for (const forbidden of ["AVAudioFile", "AVAudioRecorder", "FileHandle", "URLSession", "WKWebView", "write(to:", "createFile"]) {
    assert.ok(!spike.includes(forbidden), `BackgroundAudioSpike.swift must not use ${forbidden}`);
  }
});

test(".github/workflows/ios-unsigned-ipa.yml defines the free macos-latest unsigned IPA pipeline", () => {
  const wf = read(".github/workflows/ios-unsigned-ipa.yml");
  assert.match(wf, /^name:\s*Build Unsigned iOS IPA/m);
  assert.match(wf, /workflow_dispatch:/);
  assert.match(wf, /"ios\/\*\*"/);
  assert.match(wf, /runs-on:\s*macos-latest/);
  assert.match(wf, /brew install xcodegen/);
  assert.match(wf, /xcodegen generate/);
  assert.match(wf, /xcodebuild archive/);
  assert.match(wf, /CODE_SIGN_STYLE=Manual/);
  assert.match(wf, /DEVELOPMENT_TEAM=""/);
  assert.match(wf, /CODE_SIGNING_ALLOWED=NO/);
  assert.match(wf, /codesign --force --deep --sign -/);
  assert.match(wf, /Zeus-unsigned\.ipa/);
  assert.match(wf, /uses:\s*actions\/upload-artifact@v4/);
  assert.match(wf, /if-no-files-found:\s*error/);
});

test("ios/README.md documents Definition of Done (Milestone 2 & Step 1 mic spike), badge runtime limit, Sideloadly Wi-Fi Auto-Refresh, Bark cleanup, and SideStore fallback", () => {
  const readme = read("ios/README.md");
  assert.match(readme, /Definition of Done/i);
  assert.match(readme, /2-Minute Locked-Screen Mic Spike/i);
  assert.match(readme, /zeus:\/\/mic-test/);
  assert.match(readme, /Known Limits/i);
  assert.match(readme, /only updates while.*running/i);
  assert.match(readme, /blob:/i);
  assert.match(readme, /Zeus-unsigned\.ipa/);
  assert.match(readme, /Sideloadly/i);
  assert.match(readme, /Wi-Fi Auto-Refresh/i);
  assert.match(readme, /App Library/i);
  assert.match(readme, /SideStore/i);
  assert.match(readme, /Tailscale/i);
});

test("public-repo safety: ios/ and workflow contain zero personal hostnames, IPs, paths, tokens, or Apple IDs", () => {
  const textFiles = [
    "ios/project.yml",
    "ios/README.md",
    "ios/Zeus/Info.plist",
    "ios/Zeus/ZeusApp.swift",
    "ios/Zeus/WebShellView.swift",
    "ios/Zeus/DeepLinkRouter.swift",
    "ios/Zeus/BadgeBridge.swift",
    "ios/Zeus/BackgroundAudioSpike.swift",
    "ios/Zeus/NativeVoiceEngine.swift",
    "ios/Zeus/NativeCallView.swift",
    "ios/Zeus/CallProtocol.swift",
    ".github/workflows/ios-unsigned-ipa.yml",
  ];

  const allowedPlaceholders = new Set([
    "your-host.your-tailnet.ts.net",
    "your-pc.tailnet.ts.net",
  ]);

  for (const rel of textFiles) {
    const content = read(rel);
    // Check for any real *.ts.net hostnames outside generic placeholders.
    const tsHosts = content.match(/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net/gi) ?? [];
    for (const host of tsHosts) {
      assert.ok(allowedPlaceholders.has(host.toLowerCase()), `${rel} contains non-placeholder tailnet host: ${host}`);
    }
    // No Tailscale CGNAT IPs (100.64.0.0/10) or LAN IPs.
    assert.doesNotMatch(content, /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/, `${rel} must not contain a Tailscale IP`);
    assert.doesNotMatch(content, /\b192\.168\.\d{1,3}\.\d{1,3}\b/, `${rel} must not contain a LAN IP`);
    // No personal Windows/macOS user paths or email/Apple IDs.
    assert.doesNotMatch(content, /[A-Z]:\\Users\\/i, `${rel} must not contain a Windows user path`);
    assert.doesNotMatch(content, /\/Users\/[a-z0-9._-]+/i, `${rel} must not contain a macOS user path`);
    assert.doesNotMatch(content, /[a-z0-9._%+-]+@(?:gmail|icloud|me|mac|outlook|hotmail|yahoo|proton)\.[a-z]{2,}/i, `${rel} must not contain a personal email/Apple ID`);
  }
});
