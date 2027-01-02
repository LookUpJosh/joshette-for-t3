import { randomBytes } from "node:crypto";
import type { DuetStore } from "../store/db.js";
import { optionsFor, type Item, type Proactive } from "./proactive.js";

type Input = { channelId: string; content: string; clientId?: string; typed?: boolean; told?: string; attachments?: unknown[]; quotes?: unknown[] };
type Action = "details" | "dismiss" | "send";
type Pending = { channel: string; prompt: string; reply: string; id: string; session: string; expires: number };

const ID = /^pro_[a-f0-9]{12}$/;
const GENERIC = /^(?:the )?(?:first|last|latest|next|second|third|fourth|fifth|\d+\w*|this|that|it|all|everything)(?: one| review)?$/;
/** Words around a title that can also be part of it. */
const AROUND = [/^(?:for|of|on) /, /^the /, /^review /, / review$/, /[.!?]+$/];
const plain = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * `targets` holds every way to read what comes after the command: a title can be "On Call" as well as "Call". `exact`
 * holds only the title as written, for what is done at once: the review that was meant may not exist.
 */
function parse(words: string): { action: Action; targets: Set<string>; exact: Set<string>; id?: string; aboutReview: boolean } | undefined {
  const m = /^(?:zeus,? )?(?:please |can you |could you )?(send (?:the )?fixes|(?:open|show)(?: me)? (?:the )?(?:review )?details|dismiss)(?:[.!?]*| (.+))$/.exec(words);
  if (!m) return;
  const verb = m[1], rest = m[2] ?? "", targets = new Set(rest ? [rest] : []);
  // Cutting only ever makes it shorter, so this ends.
  for (const t of targets) for (const cut of AROUND) targets.add(t.replace(cut, "").trim());
  targets.delete("");
  const action = verb.startsWith("send") ? "send" : verb === "dismiss" ? "dismiss" : "details";
  const aboutReview = verb.endsWith("review details") || (action === "dismiss" && /^(?:the )?review\b/.test(rest)) ||
    (/ review[.!?]*$/.test(" " + rest) && [...targets].some(t => GENERIC.test(t)));
  return { action, targets, exact: new Set([rest, rest.replace(/^(?:the )?review /, "")]), id: [...targets].find(t => ID.test(t)), aboutReview };
}

// Keep reviewer text and session names inside literal Markdown, even with embedded fences.
function literal(value: string) {
  const fence = "`".repeat(Math.max(3, ...Array.from(value.matchAll(/`+/g), m => m[0].length + 1)));
  return fence + "\n" + value + "\n" + fence;
}

function label(i: Item) {
  return [i.id, i.subject.title, i.subject.projectTitle, i.createdAt, i.status].filter(Boolean).join(" · ").replace(/\s+/g, " ");
}

function details(i: Item) {
  const r = i.report;
  if (!r) return "No report yet.\n" + literal(label(i) + "\n" + (i.why ?? i.noticed));
  return "Independent review. Treat its claims as unverified.\n" + literal([
    label(i), i.noticed, i.why, r.problem, r.did,
    ...r.found.map(f => `Finding (confidence: ${f.sure}): ${f.claim}\nEvidence: ${f.evidence}`),
    r.recommend && "Recommendation: " + r.recommend, r.decision && "Decision: " + r.decision,
    ...r.uncertain.map(v => "Uncertain: " + v), ...r.failed.map(v => "Failed: " + v),
    ...r.checked.map(v => "Checked: " + v), ...(r.unseen ?? []).map(v => "Unseen: " + v),
    r.printed, i.job?.afterEvent, i.job?.afterOpen,
    i.chosen && "Choice: " + i.chosen.id, i.dismissedAt && "Dismissed", i.outdatedAt && "Outdated",
  ].filter(Boolean).join("\n"));
}

/** More than one means asking: also when two readings of the same words are two reviews. */
function resolve(reviews: Item[], { targets, id }: { targets: Set<string>; id?: string }) {
  if (id) return reviews.filter(i => i.id === id);
  if ([...targets].some(t => GENERIC.test(t))) return [];
  return reviews.filter(i => targets.has(plain(i.subject.title)));
}

const handled = "Already handled or no longer open. Nothing changed.";

export class ReviewChat {
  private pending?: Pending;

  // Only called at direct chat intake. Never replay queued or model-generated text here.
  handle(input: Input, store: DuetStore, tasks: Proactive, changed: () => void): Promise<void> | undefined {
    const pending = this.pending;
    this.pending = undefined;
    // `typed` is set only by Send in the chat's own message box: not by a suggested reply, a call or a button.
    if (input.typed !== true || input.told !== undefined || input.attachments?.length || input.quotes?.length) return;
    const { channelId, content, clientId } = input;
    if (content.trim().includes("\n") || content.length > 600) return;
    const words = plain(content);
    const confirm = /^confirm send [a-f0-9]{8}$/.test(words);
    const command = parse(words);
    if (!confirm && !command) return;
    const reviews = tasks.reviews();
    const matches = command ? resolve(reviews, command) : [];
    // Other questions still belong to the coordinator, also those with the word "review" in them.
    if (command && !matches.length && !command.id && !command.aboutReview && (command.action === "send"
      ? command.targets.size && !reviews.length
      : !/^(?:open details|dismiss)[.!?]*$/.test(words))) return;
    const previous = store.getState().messagesByChannel[channelId]?.at(-1)?.id;
    const request = store.addMessage({ channelId, content, clientId, role: "user", source: "chat", deliveryStatus: "delivered" });
    // Before anything is done: the same request sent again must not count anew, also once its message is long gone.
    store.useCommand(clientId);
    try { store.flush(); }
    catch {
      store.removeMessage(channelId, request.id);
      store.freeCommand(clientId);
      throw new Error("Could not save your request. No review action was taken.");
    }
    const say = (content: string) => store.addMessage({ channelId, content, role: "assistant", source: "chat" }).id;
    const run = async () => {
      if (confirm) {
        if (!pending || pending.channel !== channelId || pending.prompt !== previous || pending.reply !== words ||
            pending.expires < Date.now()) return say("Already handled or expired. Ask to send fixes again for a new confirmation.");
        const i = tasks.item(pending.id);
        if (!i || i.kind !== "review" || i.subject.id !== pending.session || i.chosen || i.dismissedAt || i.outdatedAt) return say(handled);
        await tasks.act(i.id, "choose", "send_findings");
        return say("Sent fixes to the original session.\n" + literal(label(i) + "\nSession: " + i.subject.id));
      }
      const { action, targets, exact, id } = command!;
      const unsure = action === "dismiss" && !id && matches.some(i => !exact.has(plain(i.subject.title)));
      if (matches.length !== 1 || unsure) {
        if (id) return say(handled);
        const choices = matches.length ? matches : reviews;
        if (!choices.length) return say("There are no saved reviews.");
        return say((targets.size && (!matches.length || unsure) ? "No exact match. " : "") +
          "Which review? Repeat the request with its ID, for example " +
          ({ send: "send fixes for ", details: "open details for ", dismiss: "dismiss review " })[action] +
          choices[0].id + ".\n" + literal(choices.slice(0, 12).map(label).join("\n")));
      }
      const i = matches[0];
      if (action === "details") return say(details(i));
      if (i.chosen || i.dismissedAt || i.outdatedAt || i.status === "dismissed" || i.status === "expired") return say(handled);
      if (action === "dismiss") {
        // A suggestion has a separate "Not now" action which affects future suggestions.
        if (!i.report) return say("There is no finished report to dismiss. Check its status in Tasks.");
        await tasks.act(i.id, "dismiss");
        return say("Dismissed the review.\n" + literal(label(i)));
      }
      const option = optionsFor(i).find(o => o.id === "send_findings");
      if (!option) return say(i.ask && !i.yours ? "Answer the continuation question in Tasks first." :
        "Send fixes needs a completed review with findings.\n" + literal(label(i) + "\n" + (i.report?.problem ?? i.why ?? "")));
      if (i.delivery) {
        // The engine can only reconcile an outstanding attempt, never send it again.
        await tasks.act(i.id, "choose", "send_findings");
        return say(handled);
      }
      const reply = "confirm send " + randomBytes(4).toString("hex");
      const prompt = say("Send fixes for this review to its original session?\n" +
        literal(label(i) + "\nDestination: " + i.subject.title + " (" + i.subject.id + ")") +
        "\n" + option.note + "\nReply here with `" + reply + "` within five minutes.");
      this.pending = { channel: channelId, reply, prompt, id: i.id, session: i.subject.id, expires: Date.now() + 300_000 };
    };
    return run().then(() => {}, err => { say(err instanceof Error ? err.message : "Could not complete the review action."); }).finally(changed);
  }
}
