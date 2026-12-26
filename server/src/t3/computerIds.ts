/**
 * Two computers can use the same id for different things. So inside Zeus, a session or project on another computer has
 * an id that names its computer: pc~<environment id>~<T3's id>. This computer's ids stay as T3 gives them. The T3 client
 * takes the two apart again just before a call. Also used by the page, so no Node APIs here.
 */
const FORM = /^pc~([^~]+)~(?!pc~)([\s\S]+)$/;

/**
 * No T3 may use ids of this form itself: such an id would name another computer than the one that gave it, and what is
 * meant for one session would reach another.
 */
export const isTaken = (id: string): boolean => id.startsWith("pc~");

/** An id that already names another computer comes out as one that belongs to nothing, never as a session elsewhere. */
export function onComputer(environmentId: string | undefined, id: string): string {
  return !environmentId || !id || whereIs(id).environmentId === environmentId ? id : `pc~${environmentId.replace(/~/g, "%7E")}~${id}`;
}

/** T3's own id, and the computer it belongs to. No computer means this one. */
export function whereIs(id: string): { environmentId?: string; id: string } {
  const m = FORM.exec(id);
  return m ? { environmentId: m[1].replace(/%7E/g, "~"), id: m[2] } : { id };
}

/** What the model writes as environmentId in a duet block for the PC Zeus runs on. */
export const HERE = "here";

/** An id as T3's tools want it, for the model to read. */
export function idForModel(id: string): string {
  const at = whereIs(id);
  return at.environmentId ? `${at.id}, environmentId: ${at.environmentId}` : id;
}

/** A computer's name as Zeus shows it and tells it to the model: one short line without Markdown. It is typed on the other computer. */
export function plainName(name: unknown): string {
  const words = (typeof name === "string" ? name : "").replace(/:\/\//g, " ").replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[*`#~[\]<>|\\!]+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, " ")
    .replace(/ +/g, " ").replace(/^[^\p{L}\p{N}(]+/u, "").trim();
  const signs = [...words];
  return (signs.length > 40 ? signs.slice(0, 39).join("").trim() + "…" : words) || "Another computer";
}

/** T3 runs these for another session, so they are not listed as sessions of their own. */
export function isHelperThread(threadId: string): boolean {
  return /^thread:(?:delegated-task|provider):/.test(whereIs(threadId).id);
}
