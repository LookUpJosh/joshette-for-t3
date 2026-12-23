import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { groupSentences } from "./voice.js";

/** Blind listening test: the same lines in three deliveries. The labels are shuffled here and stay secret until a pick. */
const LINES = [
  { title: "Casual chat", sentences: ["Yeah, that works.", "I'll move it to tomorrow and let them know.", "Want me to add a reminder too?"] },
  { title: "Status update", sentences: ["The build's done.", "All the tests passed, and it's on your phone now.", "There's one thing left to check, and it's quick.", "I'd do it before lunch."] },
  { title: "Bad news", sentences: ["So, bad news on the import.", "It failed about halfway through, and forty rows didn't make it.", "Nothing's lost, though.", "I can rerun it whenever you're ready."] },
];
const DELIVERIES = {
  current: { name: "Brian as he was: each sentence on its own, speed 1.04", rate: 1.04, grouped: false },
  normal: { name: "Sentences grouped, normal speed (1.00)", rate: 1, grouped: true },
  slower: { name: "Sentences grouped, slightly slower (0.94)", rate: 0.94, grouped: true },
};
type Delivery = keyof typeof DELIVERIES;
export const COMPARE_LABELS = ["A", "B", "C"] as const;
export type CompareLabel = typeof COMPARE_LABELS[number];
interface Saved { order: Delivery[]; pick: CompareLabel | null }

export class VoiceCompare {
  private readonly file: string;
  constructor(dataDir: string) { this.file = path.join(dataDir, "voice-compare.json"); }

  private load(): Saved {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as Saved;
      if (saved.order.length === 3 && saved.order.every((d) => d in DELIVERIES)) return saved;
    } catch { /* first use */ }
    return this.reset();
  }

  private save(saved: Saved): Saved {
    fs.writeFileSync(this.file, JSON.stringify(saved), { mode: 0o600 });
    return saved;
  }

  reset(): Saved {
    const order = Object.keys(DELIVERIES) as Delivery[];
    for (let i = order.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    return this.save({ order, pick: null });
  }

  /** What the phone may know. The deliveries are named only after a pick. */
  view() {
    const { order, pick } = this.load();
    return {
      lines: LINES.map((l) => l.title),
      labels: [...COMPARE_LABELS],
      pick,
      revealed: pick ? order.map((d) => DELIVERIES[d].name) : null,
    };
  }

  clip(line: number, label: CompareLabel) {
    const { sentences } = LINES[line];
    const { rate, grouped } = DELIVERIES[this.load().order[COMPARE_LABELS.indexOf(label)]];
    return { chunks: grouped ? groupSentences(sentences) : sentences, rate };
  }

  /** Voice every clip ahead of time, so waiting on the network never colours the comparison. */
  async prepare(speak: (clip: { text: string; rate: number }) => Promise<unknown>) {
    const clips = LINES.flatMap((_, line) => COMPARE_LABELS.map((label) => this.clip(line, label)));
    for (const { chunks, rate } of clips) await Promise.all(chunks.map((text) => speak({ text, rate })));
  }

  pick(label: CompareLabel) {
    this.save({ ...this.load(), pick: label });
    return this.view();
  }

  /** Call settings for the picked delivery; null before a pick. */
  settings() {
    const { order, pick } = this.load();
    if (!pick) return null;
    const { rate, grouped } = DELIVERIES[order[COMPARE_LABELS.indexOf(pick)]];
    return { voiceRate: rate, voiceGrouping: grouped };
  }
}
