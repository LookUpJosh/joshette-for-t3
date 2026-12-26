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

/** Zeus could not be reached, or the way to it broke. */
const isLost = (err: unknown): boolean => err instanceof TypeError || [502, 503, 504].includes((err as { status?: number })?.status ?? 0);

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
    private pauses = [1000, 3000],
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
        const { note } = await this.saveOnce(messageId, emoji, on, current);
        if (note && current()) this.say(messageId, note);
      } catch (err) {
        if (current()) {
          // Without an answer nobody knows: Zeus may have it, and act on it.
          this.say(messageId, isLost(err) ? "Zeus did not answer, so your reaction may not have been saved. It shows here once Zeus is back if it was." : on ? "Couldn't save your reaction, so it was taken off."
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

  /** Saving the same reaction twice is one reaction, so a lost answer is simply asked for again. */
  private async saveOnce(messageId: string, emoji: string, on: boolean, current: () => boolean): Promise<{ note?: string }> {
    for (const pause of this.pauses) {
      try {
        return await this.save(messageId, emoji, on);
      } catch (err) {
        if (!isLost(err) || !current()) throw err;
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
    return this.save(messageId, emoji, on);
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
