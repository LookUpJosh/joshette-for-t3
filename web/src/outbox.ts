/** What leaves for a chat goes one after another, so the order holds. Another chat has its own line. */
interface Job { work: () => Promise<void>; back: (err: Error) => void; settle: (err?: Error) => void }
const lines = new Map<string, Job[]>();

/** Was not tried, because the message before it did not get through. */
export class HeldBack extends Error {}

/**
 * Runs `work` when everything sent to this chat before it is through. When one fails, those behind it are not sent
 * either: they would arrive before it. `back` puts each one back in the message box, the last one first, so that
 * putting every message in front of what is there gives the order they were written in.
 */
export function inTurn(key: string, work: () => Promise<void>, back: (err: Error) => void = () => {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const job: Job = { work, back, settle: (err) => (err ? reject(err) : resolve()) };
    const line = lines.get(key);
    if (line) return void line.push(job);
    lines.set(key, [job]);
    void run(key);
  });
}

async function run(key: string): Promise<void> {
  const line = lines.get(key)!;
  while (line.length) {
    try {
      await line[0].work();
    } catch (err) {
      const why = err instanceof Error ? err : new Error(String(err)), [first, ...rest] = line;
      // Sent again from here on, it begins a new line.
      lines.delete(key);
      const failed = [{ job: first, err: why }, ...rest.map((job) => ({ job, err: new HeldBack(why.message) as Error }))];
      for (const f of [...failed].reverse()) f.job.back(f.err);
      for (const f of failed) f.job.settle(f.err);
      return;
    }
    line.shift()!.settle();
  }
  lines.delete(key);
}
