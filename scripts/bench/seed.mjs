// Invented data for a bench Zeus (scripts/bench/zeus.mjs must be running on the same folder and ports).
//   node scripts/bench/seed.mjs <folder> <scene> [zeusPort] [fakeT3Port]
// Scenes: away (six hours gone: 5 finished, 1 stopped, 2 questions, 41 tasks, long names), quiet (hours gone, nothing waiting),
//         one (a single question with options), plain (questions asked in plain words), empty (nothing at all),
//         approval (a session stopped for an approval of a long command; "approval-plain" is the same with no model sentence).
// Everything here is made up. No name, project or sentence comes from a real chat.
import fs from "node:fs";
import path from "node:path";

const [folder, scene = "away"] = process.argv.slice(2);
// "again" is "away" with what the second round added: a session whose words take the work back, choices listed under a
// question, a session on another computer, and one that ended with a question in its project's channel.
const away = scene === "away" || scene === "again";
const dir = path.resolve(folder), zeusPort = Number(process.argv[4] ?? 4410), t3Port = Number(process.argv[5] ?? zeusPort + 1);
if (zeusPort === 4310 || dir.includes(".duet-data")) throw new Error("That is the live Zeus.");
const site = `http://127.0.0.1:${zeusPort}`, ctlUrl = `http://127.0.0.1:${t3Port}/ctl`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctl = async (body) => (await fetch(ctlUrl, { method: "POST", body: JSON.stringify(body) })).json();
const token = () => JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8")).accessToken;
const api = async (method, url, body) => {
  const res = await fetch(site + url, { method, headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json();
};
const snapshot = () => api("GET", "/api/snapshot");
const until = async (what, test, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { const s = await snapshot(); if (test(s)) return s; }
  throw new Error(`Timed out waiting for ${what}`);
};
const cards = (s) => (s.messagesByChannel.everything ?? []).flatMap((m) => m.cards ?? []);
const day = (offset) => { const d = new Date(Date.now() + offset * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

const PROJECTS = [
  { id: "proj-budget", title: "Household budget", workspaceRoot: "/work/budget" },
  { id: "proj-garden", title: "Garden planner", workspaceRoot: "/work/garden" },
  { id: "proj-site", title: "Recipe site", workspaceRoot: "/work/recipes" },
  { id: "proj-lab", title: "Lab data pipeline", workspaceRoot: "/work/lab-pipeline" },
  { id: "proj-trail", title: "Trail map app", workspaceRoot: "/work/trail" },
  { id: "proj-thesis", title: "Thesis", workspaceRoot: "/work/thesis" },
];

const FINISHED = [
  ["Budget import parser tests", "proj-budget", `Done. All changes are on the branch and the tests pass (212 passed, 0 failed, 3 skipped).

## What changed
- Replaced the hand-written date maths with one tested helper, so the calendar no longer drifts by a day near midnight.
- Added 14 unit tests that cover the month boundaries, leap years and both hemispheres.
- Removed two unused files and one dependency that was only there for a single function.

## What I checked
1. Ran the full suite three times to rule out a flaky pass.
2. Opened the import screen and loaded the three sample bank files by hand.

The 3 skipped tests need the bank's sandbox, which was down while I worked.`],
  ["Fix planting calendar", "proj-garden", `Frost dates now come from the nearest weather station. 3 files changed.

## What changed
- The calendar asks for the station closest to the garden instead of the regional average.
- Seedlings that need a late start are marked on the month view.

## What I checked
- Ran the full suite three times.`],
  ["Tidy recipe photo sizes", "proj-site", `All 184 recipe photos are now under 200 KB and the pages load about a second faster on a phone.

- Converted the photos to a smaller format and kept the originals in a folder next to them.
- Nothing else on the site changed.`],
  ["Trail elevation profile", "proj-trail", `The elevation chart is drawn, but it is not finished: the data for the northern loop is missing, so that part shows a flat line.

## What works
- The chart for the four southern trails, with climbs marked.

## What is left
- The northern loop needs the survey file, which I could not find in the project.`],
  ["Bibliography clean-up for chapter 4 with the long title that keeps going well past the edge of any phone", "proj-thesis", `I merged the 11 duplicate references in chapter 4 and fixed the two entries with the wrong year.

Every citation in the chapter still resolves.`],
];
const STOPPED = ["Flaky upload test", "proj-site", "I could not get the upload test to run: the test server refused the connection on every try. Nothing was changed."];
const PLAIN = ["New instrument file format", "proj-lab", `I kept the sample files on this computer only; nothing was uploaded anywhere. Notes are in /work/lab-pipeline/docs/format-v3-notes.md.

Before I go on I need your decision on a few things.

1. Should runs recorded before January 4 be converted to the new format, or stay as they are?
2. Also, the new files carry a temperature column: do you want it in the nightly report?
3. Is it fine to drop support for the 2023 format?`];
const TASKS = [
  ["Send chapter 4 draft to Dr. Okafor", "high", day(-2)], ["Renew the allotment lease", "normal", day(-1)], ["Book the dentist", "normal", day(0)],
  ["Reply to the committee about the defence date", "high", day(0)], ["Pay the water bill", "normal", day(0)], ["Order seed potatoes", "low", day(2)],
  ["Review the budget import branch", "normal", day(3)], ["Draft the cover note for chapter 4", "high", day(4)], ["Back up the lab laptop", "normal", day(9)],
  ["Plan the January planting", "low", day(11)], ["Submit the travel claim for the conference in the autumn, including the train tickets and both hotel nights", "normal", day(16)],
  ["Call the bank about the joint account", "normal", "after the holidays"],
  ...Array.from({ length: 29 }, (_, i) => [[
    "Sort the recipe photos", "Read the new format notes", "Check the frost dates for March", "Tidy the thesis folder", "Update the trail map legend", "Write up the instrument comparison",
    "Ask about the sandbox access", "Label the seed trays", "Archive last year's bank files", "Fix the broken link on the recipes page", "Compare two search services", "Clean the greenhouse",
    "Schedule the lab meeting", "Proofread the abstract", "Measure the raised beds", "Return the library books", "Try the new chart colours", "Collect the soil samples", "Email the survey office",
    "Set up the nightly report", "Check the tyre pressure", "Refill the bird feeder", "Rename the old data folders", "Look into the temperature column", "Find the northern loop survey file",
    "Print the chapter for a read-through", "Buy printer paper", "Water the seedlings", "Update the reference manager",
  ][i], i % 9 === 0 ? "high" : i % 4 === 0 ? "low" : "normal", i < 6 ? day(5 + i * 4) : undefined]),
];

const finish = (title, projectId, text) => ctl({ session: { title, projectId, status: "completed", texts: [text] } });

/** Zeus stopped, its saved state changed, Zeus started. */
async function rewrite(change) {
  await sleep(1500);
  await ctl({ stop: true });
  const file = path.join(dir, "data", "state.json"), state = JSON.parse(fs.readFileSync(file, "utf8"));
  change(state);
  fs.writeFileSync(file, JSON.stringify(state));
  await ctl({ start: true });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${site}/api/health`)).ok) break; } catch { /* starting */ } await sleep(200); }
  await until("T3", (s) => s.connected);
}

await ctl({ projects: PROJECTS, delayMs: 400 });
await until("T3", (s) => s.connected);
await api("PATCH", "/api/settings", { userInitials: "RK", onboarded: true });
if (scene === "empty") { console.log("empty: nothing added"); process.exit(0); }

if (scene.startsWith("approval")) {
  // A long command with lines, quotes and a very long word, and the reason Claude Code gives when it cannot read a command.
  const command = `cd /work/bench/r4-app; . ./lib.sh
for i in $(seq 1 11); do
  ./ctl "{\\"session\\":{\\"title\\":\\"Session number $i $( [ $i = 5 ] && echo 'with a really long title Donaudampfschifffahrtsgesellschaftskapitaensmuetzenabzeichenverordnung that goes on' )\\",\\"status\\":\\"completed\\"}}" > /dev/null
done
./shot.sh tasks-eleven-light; ./dark.sh; ./shot.sh tasks-eleven-dark`;
  const why = "Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal.";
  const made = await ctl({ session: { title: "Five build, test and fix rounds", status: "running", projectId: "proj-trail" } });
  // The next reply goes to the hidden session that writes the sentence.
  if (scene === "approval") await ctl({ replies: [{ text: "This session wants to add 11 made-up sessions to a test copy and take screenshots." }] });
  await ctl({ approval: { threadId: made.threadId ?? made.made?.threadId, text: command + "\n" + why } });
  await until("the approval card", (x) => cards(x).some((c) => c.wait === "approval" && (scene !== "approval" || c.metadata?.saysBy === "model")));
  console.log(scene + ": one approval waiting");
  process.exit(0);
}

// Earlier in the day: a short exchange, and work that was already seen.
await ctl({ replies: [{ text: "Morning. Two sessions ran overnight and both finished cleanly. Nothing needs you right now." }] });
await api("POST", "/api/chat", { channelId: "everything", content: "Morning. Anything I should know?" });
await until("the first reply", (s) => (s.messagesByChannel.everything ?? []).some((m) => m.role === "assistant" && /Two sessions/.test(m.content) && !m.streaming));
await finish("Seed order spreadsheet", "proj-garden", "The seed order sheet adds up now. I fixed the two rows that counted the onion sets twice.");
let s = await until("the earlier notice", (x) => cards(x).some((c) => /Seed order/.test(c.title)));
const seen = s.messagesByChannel.everything.at(-1).id;
await api("POST", "/api/channels/everything/read", { messageId: seen });

if (away || scene === "quiet") {
  for (const [title, project, text] of FINISHED.slice(0, scene === "quiet" ? 4 : 5)) { await finish(title, project, text); await sleep(300); }
  await until("the finished notices", (x) => cards(x).filter((c) => c.kind === "session_event").length >= (scene === "quiet" ? 5 : 6));
}
if (away) {
  await ctl({ session: { title: STOPPED[0], projectId: STOPPED[1], status: "failed", texts: [STOPPED[2]] } });
  await until("the stopped notice", (x) => cards(x).some((c) => c.status === "failed"));
}
if (away || scene === "one") {
  const made = await ctl({ session: { title: "Search migration plan", projectId: "proj-site", status: "running", texts: ["Comparing the two search options."] } });
  await ctl({ question: { threadId: made.threadId, question: "Which search should the recipe site use from January?", options: ["Search inside the site (free)", "Stay on hosted search ($348 a year)"] } });
  await until("the question", (x) => x.pendingCards.some((c) => c.kind === "t3_question" && !c.wait));
}
if (scene === "again") {
  await api("POST", "/api/channels", { name: "recipe-site", description: "The recipe site's sessions.", groupId: "grp_projects", linkedProjectId: "proj-site" });
  await finish("Auth module refactor", "proj-budget", "I refactored the auth module and all its callers. The migration didn\u2019t run, so production is unchanged.");
  await finish("Export button", "proj-trail", "The export no longer works.");
  await until("the doubtful notices", (x) => cards(x).filter((c) => /Auth module|Export button/.test(c.title)).length === 2);
  await finish("Recipe page layout", "proj-site", "The layout is ready either way.\n\nWhich of these do you want?\n\n1. Keep the old layout\n2. Use the new layout\n3. Something else");
  await until("the question with choices", (x) => x.pendingCards.some((c) => c.wait === "reply" && /Recipe page/.test(c.subtitle ?? "")));
}
if (away || scene === "plain") {
  await finish(...PLAIN);
  await until("the plain question", (x) => x.pendingCards.some((c) => c.wait === "reply"));
}
if (away) {
  for (const [title, priority, dueAt] of TASKS) await api("POST", "/api/loops", { title, priority, ...(dueAt ? { dueAt } : {}) });
  await finish("Nightly report layout", "proj-lab", "The nightly report has its new layout. The totals row is pinned to the top.");
  await until("the last notice", (x) => cards(x).some((c) => /Nightly report/.test(c.title)));
}

// Six hours pass: everything after the last message that was read is spread over them.
const hours = 6;
await rewrite((state) => {
  const list = state.messagesByChannel.everything, from = list.findIndex((m) => m.id === seen), now = Date.now(), after = list.length - from - 1;
  list.forEach((m, i) => {
    const at = i <= from ? now - (hours + 3) * 3_600_000 + i * 240_000 : now - hours * 3_600_000 + ((i - from) / (after + 1)) * (hours * 3_600_000 - 600_000);
    m.createdAt = m.updatedAt = new Date(at).toISOString();
    for (const c of m.cards ?? []) c.createdAt = m.createdAt;
  });
  if (scene === "again") {
    // T3 linked to a second computer: two of the sessions ran there. The cards say so the way the server writes it.
    for (const m of list) for (const c of m.cards ?? []) {
      if (/Search migration|Flaky upload|Fix planting/.test(`${c.title} ${c.subtitle}`)) { c.metadata = { ...c.metadata, computer: "Studio laptop" }; c.subtitle = `Studio laptop \u00b7 ${c.subtitle}`;
        if (typeof c.metadata.standing === "string") { const parts = c.metadata.standing.split(" \u00b7 "); parts.splice(1, 0, "Studio laptop"); c.metadata.standing = parts.join(" \u00b7 "); } }
    }
    // The project's channel: its notices came in the same hours, and nothing in it was read.
    const site = state.channels.find((c) => c.linkedProjectId === "proj-site"), own = site ? state.messagesByChannel[site.id] ?? [] : [];
    own.forEach((m, i) => { m.createdAt = m.updatedAt = new Date(now - (own.length - i) * 2_400_000).toISOString(); for (const c of m.cards ?? []) c.createdAt = m.createdAt; });
    if (site) { site.lastReadMessageId = "msg_long_gone"; site.lastReadAt = new Date(now - hours * 3_600_000).toISOString(); }
  }
  const ch = state.channels.find((c) => c.id === "everything");
  ch.lastReadMessageId = seen;
  ch.lastReadAt = new Date(now - hours * 3_600_000 - 120_000).toISOString();
});
console.log(`${scene}: ready at ${site}`);
