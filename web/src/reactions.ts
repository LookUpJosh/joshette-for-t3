import type { DuetMessage, DuetReaction } from "../../server/src/types";
import { withReaction } from "../../server/src/duet/reactions";

export const QUICK = ["❤️", "👍", "👎", "😂", "‼️", "🙏"];
export const MORE = [
  "🔥", "🎉", "👏", "🙌", "💯", "✅", "🚀",
  "💪", "😀", "😁", "😅", "🤣", "😊", "😍",
  "🥰", "😘", "😎", "🤩", "🥳", "😉", "🤔",
  "🤨", "😐", "🙄", "😮", "😱", "🤯", "😬",
  "😢", "😭", "😞", "😴", "😡", "🤦", "🤷",
  "🫡", "👀", "🤝", "👌", "✌️", "👋", "🤞",
  "💜", "💔", "⭐", "☕", "🧠", "🌱", "❓",
];

const NAMES: Record<string, string> = {
  "❤️": "a heart", "👍": "a thumbs up", "👎": "a thumbs down", "😂": "tears of joy", "‼️": "an exclamation", "🙏": "folded hands",
  "🔥": "fire", "🎉": "a party popper", "👏": "clapping hands", "🙌": "raised hands", "💯": "a hundred points", "✅": "a check mark",
  "🚀": "a rocket", "💪": "a flexed arm", "😀": "a grin", "😁": "a beaming smile", "😅": "a nervous laugh", "🤣": "rolling with laughter",
  "😊": "a smile", "😍": "heart eyes", "🥰": "a smile with hearts", "😘": "a kiss", "😎": "sunglasses", "🤩": "starry eyes",
  "🥳": "a party face", "😉": "a wink", "🤔": "a thinking face", "🤨": "a raised eyebrow", "😐": "a neutral face", "🙄": "rolling eyes",
  "😮": "surprise", "😱": "a scream", "🤯": "a blown mind", "😬": "a grimace", "😢": "a tear", "😭": "loud crying",
  "😞": "disappointment", "😴": "a sleeping face", "😡": "an angry face", "🤦": "a facepalm", "🤷": "a shrug", "🫡": "a salute",
  "👀": "eyes", "🤝": "a handshake", "👌": "an OK hand", "✌️": "a victory hand", "👋": "a wave", "🤞": "crossed fingers",
  "💜": "a purple heart", "💔": "a broken heart", "⭐": "a star", "☕": "a coffee", "🧠": "a brain", "🌱": "a seedling", "❓": "a question mark",
};
export const emojiName = (emoji: string) => NAMES[emoji] ?? emoji;

export interface Badge { emoji: string; count: number; mine: boolean; label: string }

/** One badge per emoji, in the order they were first used. */
export function badges(list: DuetReaction[] | undefined): Badge[] {
  return [...new Set((list ?? []).map((r) => r.emoji))].map((emoji) => {
    const who = list!.filter((r) => r.emoji === emoji).map((r) => r.by);
    const mine = who.includes("user");
    const names = [mine && "You", who.includes("zeus") && "Zeus"].filter(Boolean).join(" and ");
    return { emoji, count: who.length, mine, label: `${names} reacted with ${emojiName(emoji)}` };
  });
}

interface Wish { messageId: string; emoji: string; on: boolean }

/**
 * Shows a reaction at once and saves it behind the scenes. A save that fails takes it back off. Saves
 * for one message go out in order, and one that was changed again before its turn is skipped.
 */
export class ReactionSaver {
  private wishes = new Map<string, Wish>();
  private queues = new Map<string, Promise<void>>();

  constructor(
    private save: (messageId: string, emoji: string, on: boolean) => Promise<{ note?: string }>,
    private changed: () => void,
    private say: (messageId: string, text: string) => void,
  ) {}

  set(messageId: string, emoji: string, on: boolean): Promise<void> {
    const key = `${messageId} ${emoji}`;
    const wish: Wish = { messageId, emoji, on };
    this.wishes.delete(key);
    this.wishes.set(key, wish);
    this.changed();
    const current = () => this.wishes.get(key) === wish;
    const run = (this.queues.get(messageId) ?? Promise.resolve()).then(async () => {
      if (!current()) return;
      try {
        const { note } = await this.save(messageId, emoji, on);
        if (note && current()) this.say(messageId, note);
      } catch {
        if (current()) {
          this.say(messageId, on ? "Couldn't save your reaction, so it was taken off."
            : "Couldn't remove your reaction. It is still there.");
        }
      }
      if (current()) this.wishes.delete(key);
      this.changed();
    });
    this.queues.set(messageId, run);
    void run.then(() => { if (this.queues.get(messageId) === run) this.queues.delete(messageId); });
    return run;
  }

  /** A message's reactions with the unsaved changes on top. */
  view(msg: DuetMessage): DuetReaction[] {
    let list = msg.reactions ?? [];
    for (const w of this.wishes.values()) {
      if (w.messageId === msg.id) list = withReaction(list, "user", w.emoji, w.on, "");
    }
    return list;
  }
}

export interface Room { top: number; bottom: number; width: number }

/** Above the bubble if there is room, and always between the controls at the top and the bottom. */
export function pickerPlace(
  anchor: { top: number; left: number; right: number }, size: { width: number; height: number }, room: Room, mine: boolean,
) {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
  return {
    // Too tall for the room: keep the end on screen above the keyboard, over the top controls.
    top: Math.max(8, Math.min(clamp(anchor.top - size.height - 8, room.top, Infinity), room.bottom - size.height)),
    left: clamp(mine ? anchor.right - size.width : anchor.left, 8, Math.max(8, room.width - size.width - 8)),
  };
}

const HOLD_MS = 400;
const SLOP = 10;

interface Press { pointerType: string; isPrimary: boolean; clientX: number; clientY: number }

/**
 * Tells a press and hold from a tap, a scroll and a swipe. Only touch and pen count: a mouse selects
 * text by holding, and has the React button.
 */
export class HoldDetector {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private at = { x: 0, y: 0 };

  down(p: Press, held: () => void): void {
    this.cancel();
    if (p.pointerType === "mouse" || !p.isPrimary) return;
    this.at = { x: p.clientX, y: p.clientY };
    this.timer = setTimeout(() => { this.timer = undefined; held(); }, HOLD_MS);
  }
  move(p: Press): void {
    if (Math.hypot(p.clientX - this.at.x, p.clientY - this.at.y) > SLOP) this.cancel();
  }
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
