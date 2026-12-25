import { whereIs } from "../../server/src/t3/computerIds";
import type { DuetWorkspaceSnapshot, T3LinkedEnvironment } from "../../server/src/types";

/** The other computer a session or project is on. Undefined for the PC Zeus runs on. */
export function otherComputer(snapshot: DuetWorkspaceSnapshot, id: string | null | undefined): T3LinkedEnvironment | undefined {
  const at = id ? whereIs(id).environmentId : undefined;
  return at ? snapshot.t3.linkedEnvironments.find((c) => c.environmentId === at) : undefined;
}

export const isHere = (id: string) => !whereIs(id).environmentId;

/** The accounts and models on the computer a session or project is on. */
export const capabilitiesFor = (snapshot: DuetWorkspaceSnapshot, id: string | null | undefined) =>
  id && !isHere(id) ? otherComputer(snapshot, id)?.capabilities ?? [] : snapshot.t3.capabilities;

/** "Garden planner · Laptop". Without other computers there is no computer to name. */
export const placeOf = (t: { projectTitle?: string; computer?: string; outOfDate?: boolean } | null | undefined, none: string) =>
  [t?.projectTitle || none, t?.computer, t?.outOfDate && "last known"].filter(Boolean).join(" · ");

/** When its projects were last seen, or that they are being checked. */
export function howOld(c: T3LinkedEnvironment): string {
  if (!c.lastSeenAt) return c.problem === "Checking" ? "Checking now" : "Not seen yet";
  const at = new Date(c.lastSeenAt), time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = at.toDateString() === new Date().toDateString() ? "" : `${at.toLocaleDateString([], { month: "short", day: "numeric" })}, `;
  return `As of ${day}${time}`;
}
