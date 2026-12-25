/** The For you tab's own calls. Kept out of api.ts so the two can be merged without meeting. */
import type { ItemAction, ItemView, OptionId, ProactiveView } from "../../server/src/duet/proactive";
import type { Kind, ProactiveSettings } from "../../server/src/duet/proactiveRules";

export type { ItemView, OptionId, ProactiveView, ProactiveSettings, Kind, ItemAction };

async function call(url: string, method = "GET", body?: unknown): Promise<ProactiveView> {
  const res = await fetch(url, {
    method, credentials: "same-origin", headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => { throw new Error("Zeus isn't reachable. Check the connection and try again."); });
  const data = (await res.json().catch(() => ({}))) as ProactiveView & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const forYouApi = {
  get: () => call("/api/proactive"),
  /** `understood` goes with the switch from Off to Suggest: the screen has shown what saved allow rules mean inside a job. */
  set: (patch: Partial<ProactiveSettings> & { understood?: true }) => call("/api/proactive/settings", "POST", patch),
  act: (id: string, action: ItemAction, choice?: OptionId) => call(`/api/proactive/items/${encodeURIComponent(id)}`, "POST", { action, choice }),
  park: (words: string) => call("/api/proactive/parked", "POST", { words }),
  unpark: (id: string) => call(`/api/proactive/parked/${encodeURIComponent(id)}`, "DELETE"),
  /** Lets a kind that was left alone be suggested again. Nothing here makes a kind start by itself. */
  offerAgain: (kind: Kind) => call(`/api/proactive/trust/${kind}`, "POST", { what: "reset" }),
  look: () => call("/api/proactive/look", "POST"),
};
