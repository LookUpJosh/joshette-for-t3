/**
 * Why a Google Calendar read gave nothing, in plain words. `phrase` fits inside a sentence of the brief;
 * `fix` is what Settings tells the user to do. Neither ever holds event text.
 */
export type GoogleProblemCode =
  | "connector_missing" | "signin" | "timeout" | "waiting" | "incomplete" | "t3_offline" | "account" | "unchecked" | "unexpected_tools"
  | "empty" | "unreadable" | "error";

export const PROBLEMS: Record<GoogleProblemCode, { phrase: string; fix: string }> = {
  connector_missing: {
    phrase: "Google Calendar isn't connected on the account Zeus reads it with",
    fix: "Google Calendar is not connected on that account. Connect it in T3 Code or claude.ai, or pick another account here.",
  },
  signin: {
    phrase: "Google needs to be connected again",
    fix: "Google asked to sign in again. Reconnect Google Calendar for that account in claude.ai, then press Check now.",
  },
  timeout: { phrase: "Google didn't answer in time", fix: "Google did not answer in time. Press Check now to try again." },
  waiting: {
    phrase: "the calendar session was waiting for an approval",
    fix: "The calendar session stopped to ask for approval in T3 Code. Open it there, or pick an account that allows the Google tools.",
  },
  incomplete: { phrase: "the list from Google was cut off", fix: "The list from Google was cut off, so Zeus kept its last copy. Press Check now to try again." },
  t3_offline: { phrase: "Zeus couldn't reach T3 Code", fix: "Zeus is not connected to T3 Code right now." },
  account: { phrase: "the account chosen for Google Calendar isn't available", fix: "That account is not available in T3 Code. Pick another one." },
  unchecked: {
    phrase: "Zeus couldn't confirm the calendar was really read",
    fix: "Zeus could not confirm from the session's activity that Google was really read, so it kept its last copy.",
  },
  unexpected_tools: {
    phrase: "the calendar session did something other than read the calendar",
    fix: "The calendar session used a tool it should not have, so Zeus threw that read away and kept its last copy.",
  },
  empty: { phrase: "Google returned no events, which looks wrong", fix: "Google returned no events, which looks wrong, so Zeus kept its last copy." },
  unreadable: { phrase: "the dates from Google could not be read", fix: "The dates from Google could not be read, so Zeus kept its last copy." },
  error: { phrase: "reading Google Calendar failed", fix: "Reading Google Calendar failed. Press Check now to try again." },
};

export const problemPhrase = (code: string): string => (PROBLEMS as Record<string, { phrase: string }>)[code]?.phrase ?? PROBLEMS.error.phrase;
export const problemFix = (code: string): string => (PROBLEMS as Record<string, { fix: string }>)[code]?.fix ?? PROBLEMS.error.fix;
