/**
 * Two computers can use the same id for different things. So inside Zeus, a session or project on another computer has
 * an id that names its computer: pc~<environment id>~<T3's id>. This computer's ids stay as T3 gives them. The T3 client
 * takes the two apart again just before a call. Also used by the page, so no Node APIs here.
 */
const FORM = /^pc~([^~]+)~([\s\S]+)$/;

export function onComputer(environmentId: string | undefined, id: string): string {
  return !environmentId || !id || FORM.test(id) ? id : `pc~${environmentId.replace(/~/g, "%7E")}~${id}`;
}

/** T3's own id, and the computer it belongs to. No computer means this one. */
export function whereIs(id: string): { environmentId?: string; id: string } {
  const m = FORM.exec(id);
  return m ? { environmentId: m[1].replace(/%7E/g, "~"), id: m[2] } : { id };
}

/** An id as T3's tools want it, for the model to read. */
export function idForModel(id: string): string {
  const at = whereIs(id);
  return at.environmentId ? `${at.id}, environmentId: ${at.environmentId}` : id;
}

/** T3 runs these for another session, so they are not listed as sessions of their own. */
export function isHelperThread(threadId: string): boolean {
  return /^thread:(?:delegated-task|provider):/.test(whereIs(threadId).id);
}
