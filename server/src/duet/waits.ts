import type { T3Thread, T3TimelineItem, T3Wait } from "../types.js";
import { readApproval, redactSecrets } from "./commandSentence.js";

export { looksLikeSecret, redactSecrets } from "./commandSentence.js";

/** A message sent to the session now would cancel these, and lose what the user is entering. */
const WAIT_TYPES: Record<string, T3Wait["kind"]> = { secret_request: "secret", approval_request: "approval" };

export function openWaits(items: T3TimelineItem[]): T3Wait[] {
  const out: T3Wait[] = [];
  for (const it of items) {
    const kind = WAIT_TYPES[it.type ?? ""];
    if (!kind || it.status !== "waiting" || !it.itemId) continue;
    const label = kind === "secret"
      ? it.title || "a secret value"
      : redactSecrets((it.text ?? "").replace(/\n?This command requires approval\s*$/i, "").trim()) || it.title || "an action";
    out.push({ kind, id: it.itemId, position: it.position ?? 0, label: label.replace(/\s+/g, " ").slice(0, 300),
      // The whole request, for the card: the command with its line breaks, and why T3 asked.
      ...(kind === "approval" ? readApproval(it.text ?? "", it.textTruncated === true) : {}) });
  }
  return out;
}

type Run = Record<string, unknown>;

/**
 * The run whose result the user should hear about. A message sent while a session works is queued
 * as a new run, then cancelled and delivered into the current one. That run never started, so its
 * "cancelled" says nothing about the work. Null when no run ever started.
 */
export function runThatWorked(t: T3Thread, runs: Run[]): { runId: string; status: string } | null {
  const latest = runs.find(r => r.runId === t.latestRunId);
  if (!latest || latest.startedAt || latest.status !== "cancelled") {
    return { runId: t.latestRunId ?? "", status: t.status };
  }
  const worked = runs.filter(r => r.startedAt && Number(r.ordinal) < Number(latest.ordinal))
    .sort((a, b) => Number(b.ordinal) - Number(a.ordinal))[0];
  return worked ? { runId: String(worked.runId), status: String(worked.status) } : null;
}

/*
 * How a final reply asks the user something. A missed question holds the work up unseen, a card too many costs a tap:
 * so a question counts unless one of the few rules below says plainly that it is not for the user.
 */
const ASIDE = "(?:(?:and|or|so|also|first|second|finally|then|but|now|if [^,?]*|once [^,?]*|when [^,?]*|for [^,?]*),? )?";
/** "Want me to ...?" */
const WANT = "(?:(?:(?:do|would) you (?:want|like|prefer) (?:me|us) to|(?:do you )?want (?:me|us) to|shall (?:i|we)|should i|can i|may i) )";
/** Courtesy at the end of a reply. */
const COURTESY = /^(?:can i help|(?:is there )?anything else|need (?:anything|help)|any (?:other |more )?questions|sound good|make sense|does (?:that|this) (?:help|make sense|sound)|(?:would you like|do you want|want) (?:a|an|some|more|help|to (?:see|know|hear))\b)/i;
/** More of the same on top of finished work: another one, or something written or explained. */
const EXTRA = new RegExp(`^${ASIDE}${WANT.replace("|should i|can i|may i", "")}(?:.*\\b(?:too|also|as well|another|extra)\\b|(?:write|summari[sz]e|explain|document|draft|describe|walk|show|list|sketch|look into|add (?:a|an|some|more|tests?))\\b)`, "i");
/** Steps with a consequence are never an extra, whatever stands around them. */
const STEP = new RegExp(`^${ASIDE}${WANT}(?:(?:also|now|then|just|go ahead and) )*(?:go ahead|proceed|start|begin|continue|push|merge|send|deploy|publish|release|submit|delete|remove|drop|cancel|restart|roll|switch|overwrite|move|install|uninstall|migrate|run|book|order|buy|pay|post)\\b`, "i");
const BLOCKED = /\b(?:i(?:'m| am) (?:waiting|blocked|holding)|waiting (?:for|on) you|before i (?:can|do|push|start|go|continue|proceed|deploy|commit|delete)|i need (?:your|you to|to know)|need(?:s)? your (?:approval|decision|answer|ok|go-ahead|input|call)|(?:won't|will not|can't|cannot|haven't|not going to) .{0,60}\b(?:until|without your)|questions? for you|(?:one|my|open) question\s*:|decision (?:needed|for you)|your (?:call|decision)\s*:|needs? your approval)/i;
// Asks about the user, their setup or their choice.
const DIRECT = /\b(?:you|your|yours)\b/i;
/** Asks leave, or asks the user something: for the user wherever it stands. */
const LEAVE = new RegExp(`^${ASIDE}(?:(?:should|shall|may|can|do) (?:i|we)\\b|(?:is|are) (?:it|this|that|you) (?:ok|okay|fine|all right|happy)\\b|ok(?:ay)? (?:to|if)\\b|(?:which|what|where|when|who|how)\\b.*\\b(?:should|shall|do you want|would you like|do you prefer)\\b|(?:do|would|could|can|are|have|did) you\\b)`, "i");
/** What a sentence explains by asking it first. */
const EXPLAINER = /^(?:(?:so|but|and),? )?(?:why|how (?:do|does|did|is|are|it|to|can you|would (?:you|one|i) (?!like|want|prefer))|what (?:is|are|does|do|did|happens|happened|changed|if|about|this|that|it|you (?:get|need|can|will|see))|what's|when (?:do|does|will|would) you|so what)\b/i;
const LOOKS = /^(?:(?:does|do) (?:this|that|these|it|they) (?:look|read) (?:right|ok|okay|good|well|correct|fine)|any preference|what \w+ (?:should|do you|would)|what do you think|thoughts)\b/i;
const OPENS = /^(?:which|what|who|whose|where|when|how|why)\b/i;
/** The next words settle it. Yes and no settle only what can be answered with them. "I kept a backup" settles nothing. */
const DECIDED = /^(?:i|we) (?:went (?:with|for)|chose|picked|decided)\b/i;
const NOT_YET = /\b(?:you|for (?:now|the (?:preview|draft|test|time being))|wait|until|ask|nothing)\b/i;
const YES_NO = /^(?:(?:yes|no|yep|nope|already done|not yet)(?=[,.!;:]|$)|done(?=[,.!;]|$))/i;
const settles = (question: string, next: string | undefined) =>
  next !== undefined && ((DECIDED.test(next) && !DIRECT.test(question) && !NOT_YET.test(next)) || (YES_NO.test(next) && !OPENS.test(question)));

const ANSWER = "(?:ok(?:ay)?|yes|go-ahead|green light|word|approval|permission|decision|answer|choice|input|call|confirmation|reply|view|opinion|feedback|thumbs[- ]up|sign-off)";
/** "I still need the bucket's name" at the end of a reply asks for it. "I need to clean up" does not. */
const NEEDS = new RegExp([
  "(?:^|[,;:] |\\b(?:and|but|so|to \\w[^,.]*|that|all|what) )(?:i|we)(?:'ll| will)? (?:(?:still|only|just|also|now|do|first|really) )*need(?! to (?!know\\b|hear\\b)| no\\b| (?:about |another |some )?(?:a few |\\d+ )?(?:more )?(?:time|minutes|hours))",
  "\\bi(?:'d| would) (?:still )?(?:like|love|want) (?:to know|to hear|to check|your|you to)\\b", "\\bi want (?:your|you to)\\b", "\\bi (?:don't|do not) (?:know|have) your\\b",
  `\\b(?:i|we)(?: am|'m)? (?:still )?(?:miss(?:ing)?|lack) (?:your|the|an?)\\b`,
  "\\b(?:needs?|needed|requires?|depends? on|hangs on|awaits?|awaiting|wait(?:s|ing)? (?:for|on)|hold(?:s|ing)?|stand(?:ing|s)? by for)\\b[^.]{0,80}\\b(?:from you|for you|you to|on you|hear from you|your " + ANSWER + ")\\b",
  `^(?:(?:awaiting|waiting for|pending) (?:an? |the )?${ANSWER}|(?:still )?need (?!to\\b|no\\b))`,
  "\\b(?:waiting|awaiting|stand(?:ing)? by|hold(?:ing)?) (?:for |on |off )?(?:on |until |for )?(?:you\\b|your\\b)",
].join("|"), "i");
/** Work stands still, and says so. A build that is waited for is not the user's. */
const STILL = /(?:^|[,;:] |\b(?:and|but|so|now) )(?:(?:i|we)(?:'m| am|'re| are)|(?:the )?(?:work|rest)(?: here| on [^,.;]{1,40})? is|everything(?: else)? is) (?:(?:now|still|currently|completely) )?(?:blocked|stuck|on hold|paused)\b/i;
const CANNOT = /\b(?:i|we) (?:can't|cannot|can not|couldn't|could not|won't|will not|am unable to|am not able to|don't want to) .*\b(?:without|until|unless)\b|^(?:(?:so|but|and) )?(?:(?:i|we) )?(?:can't|cannot|can not) (?:continue|proceed|go (?:on|ahead|further)|move on|finish|start)\b|\b(?:i can't|i cannot|i can not|i'm unable to|i am unable to|i'm not able to|i am not able to) (?:push|merge|deploy|publish|send|submit|log in|sign in|access|open|connect|reach|install|download|upload)\b/i;
/** The work hangs on a word from the user. */
const ON_YOU = new RegExp([
  "\\b(?:until|unless|once|as soon as|before|after|when|if) you(?:'ve| have)? (?:(?:both|first|don't) )?(?:say|said|tell|told|decided?|choose|chosen|picked|pick|confirm(?:ed)?|approved?|answer(?:ed)?|reply|replied|object|agreed?|give|given|respond|let me know|grant(?:ed)?|stop me)\\b",
  "\\bif you(?:'re| are) (?:ok|okay|fine|happy|good)\\b.*\\bi(?:'ll| will| can)\\b",
  "\\b(?:once|as soon as|after) you(?:'ve| have)? .*\\bi(?:'ll| will| can)\\b", "\\bi(?:'ll| will| can) .*\\b(?:once|as soon as|after) you(?:'ve| have)\\b",
  `\\b(?:until|once|unless|as soon as|before) i (?:have |get |hear |got )+(?:an? |the )${ANSWER}\\b`,
  "\\b(?:until|once|unless|as soon as|before|if) i (?:don't |have |get |do not )?(?:heard?|hear|know|get|have|got) (?:back |an answer |a reply |a word )?(?:from you|your)\\b",
].join("|"), "i");
const GO_ON = "(?:can|continue|proceed|go|start|begin|send|push|merge|deploy|publish|delete|run|move|book|order|pay)\\b";
const YOURS = new RegExp([
  "\\bup to you\\b", "^(?:it's |it is |that's |this is )?your (?:call|choice|decision|pick|turn)\\b", "\\b(?:is|are|remains|be|stays) (?:is )?(?:yours|your (?:call|choice|decision|pick|turn))\\b",
  "\\bfor you to (?:decide|choose|pick|say|answer|approve|confirm)\\b", "\\byou (?:decide|choose|pick)(?=$|[.:,])",
  `\\bwithout your ${ANSWER}\\b`,
  "\\byou(?:'ll)? (?:need|have) to (?:approve|sign in|log in|confirm|allow|choose|accept|enter|unlock|decide)\\b.*\\b(?:before|so that|until|to continue)\\b",
  "\\b(?:has|have|needs?) to be \\w+ by you\\b", "\\b(?:someone|somebody)\\b(?: \\w+){0,4} (?:has|needs) to\\b", "\\bonly you\\b(?! (?:see|get|have))", "\\bwhen you are[.!]*$",
  "\\bi (?:can|will|could) (?:only )?(?:go (?:on|ahead)|continue|proceed|start|begin|finish) (?:only )?(?:once|when|as soon as|after)\\b", "\\bi (?:won't|will not|don't want to|can't|cannot) \\w+ (?:that|this|it) (?:on my own|by myself|for you)\\b",
  "\\byour?(?:'ll|'d)?\\b.*\\bbefore i " + GO_ON, "\\bbefore i " + GO_ON + ".*\\byour?(?:'ll|'d)?\\b",
  "\\byou(?:'ll|'d)? (?:need|have) to\\b.*\\b(?:before i|so (?:that )?i|then i|for me)\\b",
  "\\b(?:not sure|unclear|don't know|can't tell|cannot tell|couldn't (?:settle|decide)|could not (?:settle|decide))\\b.*\\b(?:whether|which|if|what|who|how)\\b.*\\bshould\\b",
].join("|"), "i");
/** "You'll have to plug it in. After that I can read it." */
const YOUR_PART = /\byou(?:'ll|'d)? (?:need|have) to\b/i, THEN_ME = /^(?:after(?: that|wards)|then|once (?:that|it)(?:'s| is) \w+,?|as soon as (?:that|it)(?:'s| is) \w+,?) i(?:'ll| will| can)\b/i;
/** Tells the user to answer or to do something. "Let me know if you need anything" is courtesy. */
const COURTEOUS_IF = "(?! (?:how (?:it|the|that|this)\\b(?! should)|about|what you think|in case|whenever|any ?time|if (?:you|anything|something|there|it (?:breaks|fails|happens)|any)\\b))";
const INSTRUCTION = new RegExp([
  "(?:^|[,;:] |\\b(?:and|then|or|so|just|please) )(?:(?:tell me|let me know|give me|send me|show me|correct me|(?:give|send) (?:it|them) to me)\\b" + COURTEOUS_IF + "|(?:reply|answer|respond) with\\b)",
  "^(?:approve|accept|keep|delete|yes|go) or \\w+(?: \\w+)?:",
  "^(?:please |then |just |so |and )*(?:confirm (?:you|your|whether|which|that you)\\b|(?:pick|choose) (?:(?:between|from)\\b|(?:one|which|either)(?=$|[.:,]| (?:of|and i|or)\\b))|(?:decide|say) (?:which|whether|when)\\b)",
  "\\b(?:reply|say|answer)(?: with)? [\"'\u201c\u2018]?(?:go|yes|ok|okay|start|approved?|so (?:and i|before|by|until)|the word)\\b",
  "(?:^|[,;:] )please (?!enjoy|note|notice|see|find|feel|keep|remember|let me know|don't|do not|be |refer|reach|bear|ignore|excuse|contact)\\w",
].join("|"), "i");
/** "Send me the model and I'll check it": help on offer, unless it hangs on a choice or a step. */
const TRADE = /^(?:please |just )*(?:send|show) me\b.*,? and (?:i'll|i will|i can|we can)\b/i;
/** "Nothing is waiting for you", "You no longer need to ..." */
const NOTHING = /^(?:(?:there(?:'s| is| are)|and|so|but) )?(?:no|nothing|none|neither)\b|\b(?:don't|do not|doesn't|does not|didn't|no longer|never) (?:need|have to|require|depend|waiting|blocked)\b|\bnothing (?:else |more )?(?:is |that )?(?:needed|need|for you|left|open)/i;
// A gap or an extra belongs in the finished message, and nothing waits for the user. Each rule
// names the few shapes that are safe to leave out. Anything else is a question: a missed one is worse than one too many.
/** More ways to say that something stands still, for the remarks only. */
const STANDS = /\b(?:(?:can't|cannot|can not|couldn't|won't|will not|nothing|no|not|never|nobody|impossible|hard|stops?|ends?|stands?)\b[^.;]*\bwithout|without\b[^.;]*\b(?:can't|cannot|can not|couldn't|won't|will not|nothing|no|not|never|impossible|hard|stops?|ends?|stands?)|without (?:you|your|this|that|it|them|these|those|one|(?:an? |the |any |more )?(?:\w+ )?(?:answers?|yes|ok|okay|word|go-ahead|decision|choice|approval|reply|confirmation|input|sample|details?|information|facts?))\b|unless|until (?!(?:it|this|that|the fix|the change)(?:'s| is) (?:released|live|out|shipped|merged)\b)|your answers?|hear (?:back )?from you|over to you|nothing moves)\b/i;
/**
 * How a sentence starts that only reports. "Have a go with the new build", "Pair the headset once more" and "You can try it"
 * start otherwise, so next to one of those a remark still shows. So does any other start not named here.
 */
const REPORTS = /^\W*(?:(?:and|but|so|then|now|also|here|still|from|at|you(?= (?:\w+ed|made|had|did|said|were|saw|got|sent|gave|wrote|ran)\b)|until|if|when|since|because|for|in|on|with|after|as|both|all|each|every|everything|nothing|neither|none|no|not|only|one|two|three|four|five|\d+|the|an?|it|its|it's|this|that|that's|these|those|there|there's|they|he|she|i|i'm|i've|i'd|i'll|we|we've|my|our|good|great|sounds good|thanks|thank you|ok|okay|done|whether)\b|[\w-]+ed\b|(?:shipped|built|found|made|written|sent|kept)\b|[\w-]+(?: [\w-]+){0,3}:)/i;
/** Asks for something now, anywhere in the reply. */
const DO = "(?:restart|reload|refresh|reinstall|install|update|try|test|open|close|click|tap|press|run|check|look|watch|unplug|plug|pair|turn|switch|start|stop|call|make|give|paste|sign|log (?:in|out|on)|enter|scan|download|wait|place|send|use|put|remove|delete|hold|keep|play|go|have|take|bring|leave|charge)\\b";
const TRY_NOW = new RegExp(`^(?:\\d+[.)] )?(?:(?:please|now|then|so|first|next|also|just|go|can you|could you),? )*(?:(?:once|when|after|as soon as) [^,]+, (?:please )?)?${DO}`, "i");
/** ... or after a few words that lead into it: "In Settings, turn off Battery Saver." */
const LED_IN = new RegExp(`^\\W*[^,]+, (?:(?:please|so|then|just|and|now) )*(?:${DO}|set\\b|cut\\b)`, "i");
/** Wants something from the user. "From your log: you made a call at noon" only tells what was. */
const TO_YOU = /\b(?:please|yours|you'll|you'd|(?:from|for|to|by|on|with|unless|until|if|once|when|whether|only) you|(?<!-)you (?!\w+ed\b|made\b|had\b|did\b|said\b|were\b|saw\b|got\b|sent\b|gave\b|wrote\b|ran\b)\w+|(?:needs?|on|for|by|without|wants?|requires?|awaits?) your)\b/i;
const DEVICE = "(?:phones?|iphones?|ipads?|ios|android|safari|chrome|firefox|browsers?|tablets?|boards?|screens?|pi|lock(?: screen)?)";
/** "Whether the guard loads on the board at all is unconfirmed": the whole sentence, about a part of the work and a device. */
const WHETHER_GAP = new RegExp(`^(?:(?:and|also) )?whether (?:it|this|that|(?:the )?(?:[\\w-]+ ){0,3}(?:hooks?|guard|script|page|app|widget|fix|sound|alarm|timer|button|fade|link|build|picture|image|animation|test|extension|plugin))(?: still)? (?:loads?|renders?|syncs?|fires?|reconnects?|keeps playing|works?|holds?(?: up)?|runs?) (?:on|in|inside|under|from|behind) (?:(?:an?|the|real|old|new|small) )*${DEVICE}(?: at all)? (?:is|was|has) (?:still )?(?:untested|unproven|unconfirmed|unverified|not (?:yet |been )*(?:tested|tried|checked|confirmed|verified))(?: yet)?$`, "i");
/** "Not tested on Android or on a tablet" lists where. "The old one or the new one (not tested)" is a choice. */
/** "Whether the small boards load the guard at all is unconfirmed." */
const LOADS_GAP = /^whether (?!.*\b(?:should|may|must|can|contractors?|customers?|users?|people|clients?|guests?|teams?|members?|staff|crews?|tenants?)\b)(?:[\w.-]+ ){1,5}(?<!\bstill )(?<!\b(?:anybody|anyone|everybody|everyone|somebody|someone) )loads? the (?:hooks?|guard)(?: at all)? is (?:still )?(?:untested|unproven|unconfirmed|unverified|not (?:yet )?(?:tested|confirmed))(?: yet)?$/i;
const OR_GAP = new RegExp(`^(?:(?:the (?:new )?\\w+|it) (?:was|is|has been) )?not (?:yet )?(?:tested|tried|checked) (?:on|in|with|behind) (?:(?:an?|the) )?${DEVICE}(?:,? or (?:(?:on|in|with|behind) )?(?:(?:an?|the) )?${DEVICE})+$|^an? (?:script|command|call|process|request) (?!.*\\bwhether\\b)[^,;:()]*\\bstill gets? (?:past|through) it$`, "i");
/** "Pi:", "Gaps in the guard:": a part or a device. Any other label, like "Blocking", can say what hangs on it. */
const PLAIN_LABEL = /^(?:(?:known )?gaps?(?: in the (?:guard|hooks?|script|tests?|app|page))?|(?:the )?(?:codex|claude(?: code)?|t3|zeus|cursor|grok|windows|mac(?:os)?|linux|pi|iphones?|ipads?|ios|android|safari|chrome|firefox|edge|phones?|tablets?|browsers?|mobile|desktop|boards?|guard|hooks?|page|app|widget|sound|real tests?|tests?|testing)): /i;
/** Titles that only name a part of a report. */
const PLAIN_TITLE = /^(?:(?:still )?open(?: points?| items?)?|(?:known )?gaps?|what (?:changed|i (?:did|checked|found))|changes?|checks?|checked|tests?|testing|results?|findings?|summary|done|fixed|notes?|details?|sources?|limits?|known limits?)(?: \(.*\))?:?$/i;
/** The gap is the whole item. What else stands there can be what hangs on it: "untested, so I have not merged". */
const onlyGaps = (s: string) => !/\byours?\b|\byou\b/i.test(s) && s.replace(PLAIN_LABEL, "").split(/[.!](?:\s+|$)/).filter(Boolean).every((p, _, all) => WHETHER_GAP.test(p.trim()) || LOADS_GAP.test(p.trim()) || (all.length === 1 && OR_GAP.test(p.trim())));
const GAPS_ABOVE = /^(?:still )?open(?: points?| items?)?:?$/i;
/** "Say the word if you want me to write a short version": an extra on top of finished work. */
const OFFER = /^(?:(?:just|simply|please) )*(?:say (?:the word|so)|tell me) if you(?:'d| would)? (?:want|like|prefer) me to (.+)$/i;
const SMALL_OFFER = /^(?:(?:also|just) )?(?:(?:write|draft|sketch|add) (?:(?:an?|some|another|more) )(?:(?:short|shorter|longer|quick|small) )?(?:summary|version|overview|guide|tests?|docs|comparison|checklist|examples?)|(?:summari[sz]e|explain|describe) (?:it|this|that|them|how \w+ works?))(?: (?:too|as well))?[.!]*$/i;
/** "... do either": only when the reply itself says that nothing more is needed. */
const DO_THAT = /^do (?:that|this|it|either|both|any of (?:these|those|them))(?: too| as well)?[.!]*$/i, NOTHING_NEEDED = /(?:^|[.!?]\s+|\n)nothing (?:more|else) is needed(?: from (?:me|you))?(?: for (?:that|this|it))?[.!]/i;
/** Steps that need a yes, anywhere in a reply that offers to "do that". */
const HEAVY = /\b(?:delet|remov|push|merg|deploy|publish|releas|cancel|revok|rotat|book|buy|bought|pay|paid|send|sent|e-?mail|post|production|live site|migrat|overwrit|wip|format|reset|customers?|clients?|guests?|landlord)\w*\b/i;
/** ... and why it was left: "I haven't put anything in place, since this was research only." Without that it can be any step. */
const ONLY_RESEARCH = /^(?:i|we) (?:haven't|have not|didn't|did not) (?:put|set) anything (?:in place|up)\b.*,? (?:since|because|as) (?:this|that|it)(?: \w+)? (?:was|is) (?:only |just )?(?:an? )?research(?: only)?[.!]*$/i;
/** All the rest of the reply: finished work, named in a few words. Anything more can be what the extra is needed for. */
const FINISHED = /^(?:(?:it(?:'s| is)|everything(?: is)?|(?:all|all the|the) (?:\w+ )?tests|(?:the|both|all) (?!(?:half|rest|first|most|draft|start|next)\b)[a-z]+(?: (?:is|are))?) )?(?:now )?(?:done|finished|fixed|merged|shipped|written|complete|ready|live|in place|pass(?:es)?)(?: and (?:tested|merged|live))?[.!]*$/i;
/** Steps with a consequence. With one of these near it, an offer asks for a yes. */
const WEIGHTY = /\b(?:push|merg|send|sent|deploy|publish|releas|submit|delet|remov|drop|cancel|restart|overwrit|replac|install|uninstall|migrat|pay|paid|buy|book|order|post|approv|permission|sign|go ahead|proceed|reset|revok|wip|eras|e-?mail|mail|upgrad|rotat|transfer|charg|spend|refund|mov|stop|start|begin|continu|switch|ship|go live|live|revert|roll|appl|commit|turn|enabl|disabl|clos|archiv|chang|fix|account|guests?|customers?|clients?|landlord)\w*\b/i;

// Facts that only sound like a wait, and what is asked of Zeus. Each rule names whole sentences that are safe
// to leave out, as above: whatever else such a sentence says keeps the card. See docs/false-question-cards.md.
const SAID = "(?:said|told|decided|picked|confirmed|approved|answered|replied|agreed|gave|responded|granted)";
/** "When you chose blue, the earlier choice still applied." Any other outcome can be news: "the bank declined it". */
const YOU_SAID = new RegExp(`^(?:if|when|after|once) you ${SAID}\\b[^;:?]*, (?:the|it|a|an|that|this)\\b[^,;:?]*$`, "i");
const STILL_COUNTED = /\b(?:yes|no|answer|word|tap|choice|approval) still (?:counted|applied|stood)[.!]*$/i;
/** What may stand right before such a sentence. A card shows that sentence too, so anything else there keeps it. */
const SAFE_BEFORE = /^(?:[^,;:?]*\b(?:fault|bug|gap)\b, (?:it is |it's )?now (?:closed|fixed)|(?:the (?:code|change|work|fix)|everything) is (?:ready|done|written|committed)|the full suite takes about \d+ minutes)[.!]*$/i;
/** A turn to run tests is given by Zeus alone. */
const TEST_RUN = "(?:(?:a|an|the|one|another|my|that|those|these|this) )?(?:(?:full|whole|second|two|three|test|new|browser|server|unit|focused) ){0,2}(?:suite|run|files?|(?<=(?:browser|server|unit|focused) )tests)(?: (?:(?:on|of|for) (?:atlas|(?=[a-f]*\\d)[\\da-f]{6,40})|to compare with [\\w.-]+|along with my own)){0,2}";
const A_TURN = "(?:a|the|my|another|one) (?:turn|slot)(?: on atlas)?";
const FOR_ZEUS = new RegExp(`^(?:${[
  `(?:i need from you: |i (?:still |just |only )?need |i'm blocked until i get )${A_TURN} for ${TEST_RUN}`,
  `(?:when|once|as soon as) you give me ${A_TURN}[,:] i'll (?:run|rerun) ${TEST_RUN}`,
  "(?:zeus[:,] )?please put me in the queue for a turn(?: on atlas)?", `i(?:'ll| will)? need it for ${TEST_RUN}`,
].join("|")})[.!]*$`, "i");
/** How else a sentence of a report starts, when the whole reply is looked at. */
const TELLS = /^\W*(?:yes|zeus(?:'s)?|where zeus)\b/i;
/** In a reply that speaks to Zeus by name: any sentence that has a verb of its own and does not start like an order, "Renew the ...". */
const TO_ZEUS = /^zeus[:,] /i, AN_ORDER = /^\W*\w+ (?:the|a|an|this|that|these|those|it|them|in|to|on|out|up|off|both|all|any|for|with)\b/i, PAY_ANNA = /^\W*[A-Z][a-z]+ [A-Z][a-z]+\b/, A_VERB = /\b(?:is|are|was|were|has|had|passes|\w+(?:s|ed) (?:it|them|that))\b/i;
/** Something may be wanted, or went wrong, though it is not said to whom. */
const LOOSE = /\b(?:missing|expire[sd]?|expiring|open|pending|overdue|(?:is|are|still) unsigned|due|(?<!that )needs?|has to|have to|must|waits?|waiting|options?|recommend\w*|decisions?|choices?|decide\w*|declined|refused|rejected|token|password|sign(?:ed|ature)?|un(?:decided|sure|clear)|(?<!\bi )left(?! out\b)|remains?|should|questions?|the user|required|asking|asks|wants?|approval|awaits?|unknown|ready (?:to|for)|don't know|can't|cannot|could not|couldn't|no access|not tested|untested|two ways|runs out|leaked|if it is)\b/i;
const THEN_STEP = /\bi(?:'ll| will)?(?: \w+)? (?:push|merge|release|deploy|publish|delete|send|restart|install|switch)\b/i;

/** Says only that an answer is waited for. Worth showing when no question is there to show. */
const ONLY_WAITS = /\b(?:wait(?:ing)?|hold(?:ing)?|until|once)\b/i;

/** "Question: ..." is for the user, wherever it stands. The one exception is a report's own questions, see `reportQuestions`. */
const LABEL = /question|decision|need/i;
/** The only labels a report has for its own: not "Question 2", "Question for you" or "Question needed", and never a decision or a need. */
const OWN_LABEL = /^(?!.*(?:\d|\b(?:you|your|my|needed|needs?|decisions?)\b)).*\bquestion\b/i;
/** What a report writes under its question, and what somebody who wants an answer writes there. */
const OUTCOME = /\b(?:results?|findings?|methods?|hypothesis)\b/i;
const PICK = /option|recommend|default|suggest|choice|choose|pick|prefer|answer|lean|decision|need/i;
/** How a report asks. "Keep the old export?" is a choice for the user. */
const OPEN = /^(?:which|what|how|why|when|where|who|do|does|did|can|could|is|are|was|were|has|have|will|would)\b/i;
/** The reply says that work stands still. */
const HELD_UP = /\b(?:blocked|stuck|on hold|paused|waiting) (?:until|on you|for you|on (?:these|this|those)|for (?:these|this|those|(?:an |the )?answers?))|\b(?:i|we|work|this|it|everything)(?:'m|'re|'s| am| are| is) (?:\w+ )?(?:blocked|stuck|on hold|paused|waiting)\b|\b(?:until|once|before|when|after|without) (?:these|those|they|this|the questions?)\b.{0,20}\banswer|\bwithout (?:an |the |these |those )?answers?\b/i;
/** One sentence of the reply hands its questions to the user: "The rest depends on the answers above", "Over to you". */
const HANDED_BACK = new RegExp([
  "\\bover to you\\b", "^what do you say\\b", "\\bball is in your court\\b", "\\bwhen i hear back\\b", "^(?:pick|choose) one for each\\b", "\\b(?:until|once) (?:these|those|they)(?: \\w+)? are (?:settled|decided|clear)\\b", "^i(?:'ve| have)? stopped here\\b",
  "\\b(?:depends?|hangs?|waits?) on (?:the|these|those|your) (?:\\w+ )?(?:answers?|questions?|decisions?)(?: (?:above|below|from you))?(?=$|[.!,;])",
  "^(?:please |can you |could you |once you )?answer (?:the|these|those|them)\\b", "^answers? (?:is |are )?(?:needed|required|wanted)\\b", "\\b(?:i|we)(?:'ll| will)?(?: still)? need (?:the |these |those |your )?(?:\\w+ )?answers?\\b",
  "\\b(?:i|we)(?: still)? need (?:these|those)(?: \\w+){0,2} (?:first|before|answered|settled|from you)\\b", "\\b(?:because|since|while) (?:these|those) (?:\\w+ )?are (?:still )?open\\b", "^(?:these|those)(?: \\w+){0,2} are (?:for you\\b|yours\\b)",
  "\\b(?:without|until|needs?) a decision on (?:each|these|those|them|all)\\b", "^(?:please )?(?:tell|give|send) me (?:the|your) (?:\\w+ )?(?:answers?|picks?|choices?|decisions?)\\b",
  "^(?:please )?(?:let me know|reply|answer|respond)\\b(?! if\\b).*\\band i(?:'ll| will| can)\\b",
].join("|"), "i");
/** A label that asks although no question mark follows: "Need from you: the bucket's name". Not "Needs: Node 20" and not "Decision: we keep it". */
const ASKING_LABEL = /^(?:(?:(?:still|also|what|one thing) )?(?:i )?need(?:ed)?(?: (?:from|by) you)?|needs? (?:from you|your .*|an? (?:answer|decision|yes))|(?:decisions?|actions?|input|approval|answers?|help) (?:is |are )?(?:needed|required|wanted|open|for you|from you)(?: .*)?|(?:open|my|one|last|remaining) (?:questions?|decisions?|points?)|questions? ?\d*(?: for you)?|(?:waiting|blocked) (?:on|by|for) you|your (?:call|decision|input|choice|turn)|to decide|undecided|(?:(?:one|two|three|the|last) )+(?:\w+ )?(?:decisions?|questions?|choices?|(?:things?|points?|items?) (?:(?:is|are) )?(?:left|open|remains?|remaining|to decide|for you))(?: (?:left|open|remains?|remaining|to decide|for you))?)$/i;
/** "Pending: your sign-off", "Open: who signs the lease". Not "Open: 14 tickets". */
const LEFT_LABEL = /^(?:still )?(?:pending|open|outstanding|left|missing|unclear)$/i, HANGS = /\b(?:your?|who|which|whether|what|or)\b/i;
const BLOCKED_LABEL = /^(?:status: )?(?:blocked|blockers?|stuck|on hold|paused)$/i;
const NONE = /^(?:none|nothing|no\b|n\/a|-+$|all (?:answered|closed|done|settled))/i;
/** A heading, or a line before a list, that says what follows is open. */
const OPEN_ABOVE = /^(?:still )?(?:open|unclear|undecided|to decide)(?: points?| items?)?:?$|\b(?:open|remaining|unresolved|my) (?:questions?|decisions?|points?)\b|\bquestions? for you\b|^(?:\w+ )?questions?:?$|\b(?:decisions?|input|answers?) (?:needed|required|for you|from you)\b|\bneed(?:ed)? from you\b|\bwaiting (?:on|for) you\b/i;

/** Whatever stands under it is asked of the user, question or not. */
const YOURS_ABOVE = /\b(?:waiting (?:on|for) you|need(?:ed)? from you|(?:decisions?|actions?|input|approval|answers?) (?:needed|required))\b/i;

// Text that belongs to a letter, a form or a page written for somebody else.
/** "The survey asks:" and a list. */
const FOR_OTHERS = /\b(?:surveys?|questionnaires?|polls?|faqs?|interviews?|quiz|quizzes|exams?|lessons?|worksheets?|onboarding|feedback form)\b/i;
const THEY_ASK = /\b(?:asks?|shows?|says?)\b[^,:]*:$|\bquestions? (?:to|on) the\b/i;
/** ... unless that line speaks of what the session itself has open. */
const STILL_OPEN = /\b(?:my|mine|i|me|before|need\w*|open|decid\w*|decisions?|answer|left|your|remain\w*|unclear|unknowns?|gaps?|block\w*|settled?|missing|about|wait\w*|stuck|hold)\b(?<!^i)|\bfor you:$|(?<!\b(?:with|has|have|asks|contains|these|the) )\b(?:one|two|three|four|five|some|a few|\d+) (?:\w+ )?(?:questions?|things|points):$/i;
const AUTHORED = /^i(?:'ve)? (?:added|wrote|written|drafted|made|put|published|built) /i;
/** "Here is the mail for the landlord:" */
const WRITTEN = /\b(?:letter|e-?mail|mail|message|reply|answer|text|poem|post|caption|translation|note|draft|invitation|script)\b.*:$/i;
const GREETING = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b.{0,40},?$/i;
const SIGN_OFF = /^(?:best|kind|warm|many thanks|regards|sincerely|yours|cheers|thanks|thank you)\b.{0,20},?$/i;
const MACHINE = /\b(?:claude|zeus|codex|assistant|agent)\b/i;
const BULLET = /^\s*(?:[-*+\u2022]|\d+[.)])\s/;

const LONG_REPLY = 1500, SECTIONS = 3;
/** Put to the user even in a report: about them, asking leave, or two things to pick from ("red or blue?"). */
const FOR_USER = /\b(?:you|your|yours)\b|\bi\b|\b(?:should|shall|may) we\b|\b(?:ok|okay|fine|all right) (?:to|if)\b|^(?!(?:do|does|did|can|could|will|would|is|are|was|were|has|have|how|what|why|which|when|where|who)\b).*\bor\b/i;
const labelOf = (line: string) => line.match(/^([^:?]{1,40}):\s+(.+)$/s);

/**
 * The lines of a long report that hold its own questions, not questions for the user. A repeated label proves nothing:
 * three questions in a row look the same. A report shows it by its build: in several sections the question comes first
 * and its result or method follows. When it is unclear, the user gets the card: one too many is better than one missed.
 */
function reportQuestions(all: string[], length: number): Set<number> {
  const own: { line: number; outcome: boolean }[] = [];
  const clean = all.map(l => l.replace(/^\s*(?:[-*+\u2022]\s+)?/, "").replace(/\*\*|__|`/g, "").replaceAll("\u2019", "'").trim());
  if (length < LONG_REPLY) return new Set();
  // Work that stands still, or questions handed back, make every question one for the user.
  if (clean.some(l => !LABEL.test(labelOf(l)?.[1] ?? "") && (BLOCKED.test(l) || HELD_UP.test(l) || l.split(/(?<=[.!?;])\s+/).some(part => HANDED_BACK.test(part))))) return new Set();
  let block: { line: number; label: string; text: string }[] = [];
  const close = () => {
    const [first, ...rest] = block;
    block = [];
    if (!first || !rest.length || !OWN_LABEL.test(first.label) || !OPEN.test(first.text) || rest.some(r => PICK.test(r.label) || LABEL.test(r.label))) return;
    own.push({ line: first.line, outcome: rest.some(r => OUTCOME.test(r.label)) });
  };
  clean.forEach((text, line) => {
    if (/^(?:#.*)?$/.test(text)) return close();
    // A bold title can have a colon too.
    const label = /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*$/.test(all[line]) ? null : labelOf(text);
    if (label) block.push({ line, label: label[1], text: label[2] });
  });
  close();
  return new Set(own.filter(o => o.outcome).length >= SECTIONS ? own.map(o => o.line) : []);
}
const SECRET = "(?:token|password|passcode|passphrase|api[ -]?key|secret|private key|credentials?|(?:one-time|verification|2fa|login|pairing|\\w+-digit) code|pin)";
const SECRET_ASK = new RegExp(`\\b(?:paste|enter|send|give|provide|share|type|reply with|tell me (?:the|your)|what(?:'s| is)|need(?!(?: from)? (?:your|an?|the) ${ANSWER}| you to| to know))\\b[^.?!]{0,40}\\b${SECRET}\\b`, "i");
const SECRET_BEFORE = new RegExp(`\\b${SECRET}\\b.*[.!?] .*\\b(?:need|send me|give me|tell me|paste) (?:it|that|them)\\b`, "i");
const MOST = 8, LONGEST = 1200;

interface Row { at: number; raw: string; line: string; bullet: boolean; heading: boolean; block: number }

/** The rows of a letter, a survey or a page that the reply only passes on. */
function passedOn(rows: Row[], sections: string[], all: string[]): Set<number> {
  const out = new Set<number>();
  const from = (i: number) => { while (i < rows.length && (!rows[i].line || /^-{3,}$/.test(rows[i].line))) i++; return i; };
  const signsOff = rows.some(r => SIGN_OFF.test(r.line));
  rows.forEach(({ line }, i) => {
    if (line.endsWith(":") && !rows[i].bullet) {
      const first = from(i + 1), last = line.split(/(?<=[.!?])\s+/).at(-1)!;
      if (rows[first]?.bullet) {
        let end = first;
        while (rows[end]?.bullet || (rows[end] && !rows[end].line && rows[from(end)]?.bullet)) end++;
        const items = rows.slice(first, end);
        const others = FOR_OTHERS.test(line) || THEY_ASK.test(last) || (AUTHORED.test(line) && /\bquestions?\b.*\b(?:to|on|for) the\b/i.test(line)) || /\b(?:\w+ )?screens:$/i.test(line);
        // "Should I publish it?" is asked by the session, whatever the list is called.
        const own = items.some(r => /^(?:should|shall|may) (?:i|we)\b|\b(?:want|like) me to\b/i.test(r.line));
        if (others && !STILL_OPEN.test(last.replace(AUTHORED, "")) && !own) for (let n = first; n < end; n++) out.add(n);
      } else if (WRITTEN.test(line) && !STILL_OPEN.test(last.replace(AUTHORED, "").replace(/\byour drafts\b/i, "")) && !GREETING.test(rows[first]?.line ?? "")
        // The piece itself can be a quote, which is left out already.
        && rows[first] && !all.slice(rows[i].at + 1, rows[first].at).some(l => /^\s*>/.test(l))) {
        for (let n = first; rows[n]?.line; n++) if (!/\b(?:should|shall|may) i\b|\bme to\b/i.test(rows[n].line)) out.add(n);
      }
    }
    if (signsOff && GREETING.test(line)) {
      const end = rows.findIndex((r, n) => n > i && SIGN_OFF.test(r.line));
      if (end < 0) return;
      let before = i - 1;
      while (before >= 0 && (!rows[before].line || /^-{3,}$/.test(rows[before].line))) before--;
      const introduced = before >= 0 && /:$|\b(?:letter|e-?mail|mail|message|reply|draft|text)\b/i.test(rows[before].line);
      // A whole reply can be a letter. A session greets its user as well, so only a formal one signed by a person counts.
      const signed = rows.slice(end + 1).find(r => r.line)?.line ?? "";
      const formal = before < 0 && /^dear\b/i.test(line) && Boolean(signed) && !MACHINE.test(signed + rows[end].line);
      if (introduced || formal) for (let n = i; n <= end; n++) if (introduced || !/\b(?:should|shall|may) i\b/i.test(rows[n].line)) out.add(n);
    }
  });
  rows.forEach((r, i) => { if (r.bullet && FOR_OTHERS.test(sections[i]) && !STILL_OPEN.test(sections[i])) out.add(i); });
  return out;
}

/**
 * What the session needs answered, taken from its final reply, or null. Only reports a question
 * put to the user: not one the reply answers itself, not an optional offer, not a remark for some later time.
 */
export function askedInReply(reply: string): { text: string; secret: boolean; found: string[] } | null {
  const asked = readReply(reply);
  return asked?.zeus ? null : asked;
}

/** What the reply asks that only Zeus can give, when it asks the user nothing. Else null. */
export function askedOfZeus(reply: string): string | null {
  const asked = readReply(reply);
  return asked?.zeus ? asked.text : null;
}

function readReply(reply: string): { text: string; secret: boolean; found: string[]; zeus: boolean } | null {
  const all = reply.replaceAll("\u2019", "'").replace(/(^|\n)\s*(```|~~~)[\s\S]*?(?:\n\s*\2|$)/g, "\n\n").split("\n");
  const reports = reportQuestions(all, reply.length);
  const kept = all.flatMap((line, i) => /^\s*(?:>|#|\|)/.test(line) ? [] : [i]);
  let block = 0;
  const rows: Row[] = kept.map((at, i) => {
    const raw = all[at], line = raw.replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "link")
      .replace(/^\s*(?:[-*+\u2022]|\d+[.)])\s+/, "")
      // Bold inside a paragraph is how a session points at its question.
      .replace(/(\*\*|__)([^*_]+\?)\1/g, "\u0001$2").replace(/\*\*|__|`/g, "").trim();
    if (!line && i && all[kept[i - 1]].trim()) block++;
    return { at, raw, line, block, bullet: BULLET.test(raw), heading: /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*$/.test(raw) };
  });
  const lines = rows.map(r => r.line);
  /** The heading over each row, or for a list the line that leads into it. */
  const above = { heading: -1, short: -1, intro: -1 }, title = (n: number) => all[n]?.replace(/\*\*|__|`/g, "").replace(/^#+\s*/, "").trim() ?? "";
  const sections: string[] = [];
  all.forEach((text, n) => {
    const row = rows[sections.length];
    if (row?.at === n) sections.push(title(Math.max(above.heading, above.short, row.bullet ? above.intro : -1)));
    if (/^\s*(?:#|(?:\*\*|__)[^*_]+(?:\*\*|__)\s*$)/.test(text)) above.heading = n;
    else if (!BULLET.test(text) && /:\s*(?:\*\*|__)?\s*$/.test(text)) { above.intro = n; if (title(n).length < 40) above.short = n; }
  });
  const elsewhere = passedOn(rows, sections, all);
  const last = lines.findLastIndex(Boolean), closing = (rows[last]?.block ?? 0) - 1, opening = rows[lines.findIndex(Boolean)]?.block;
  const spoken = lines.flatMap(l => l.split(/(?<=[.!?:])\s+/)).filter(Boolean);
  /** Nothing in the reply stands still or is to be tried now. Else what looks like a remark for later can be what it waits for. */
  const held = spoken.some(l => HELD_UP.test(l) || STILL.test(l) || CANNOT.test(l) || BLOCKED.test(l)),
    // In a report the remark can be all that tells of the questions in it.
    atRest = !held && !reports.size && !spoken.some(l => TRY_NOW.test(l) || (LED_IN.test(l) && !/^if\b/i.test(l)) || STANDS.test(l) || /\b(?:for|from) you\b|\byou(?:'ll)? (?:need|have) to\b|\bdon't forget\b/i.test(l));
  /** A remark is left out only where its own paragraph does nothing else but report. */
  /** "Who gets the alarm at night" or "Your signature on the form" in the same list, or "Reply STOP if it has to wait". */
  const asksBeside = lines.some(l => /^(?:who|whose|which|what|when|where|how|reply|your)\b|\bonly you\b/i.test(l) || new RegExp(`\\b${SECRET}\\b`, "i").test(l));
  /** A table, a quote, an open box of a to-do list or a heading that says more than a plain title is not read here, and can hold what the work waits for. */
  const unread = all.some(l => /^\s*(?:[>|]|[-*+] \[ \])/.test(l) || (/^\s*#/.test(l) && !PLAIN_TITLE.test(l.replace(/[#*_`]+/g, "").trim())));
  const quietBlocks = new Map<number, boolean>();
  const quietIn = (block: number) => { if (!quietBlocks.has(block)) quietBlocks.set(block, onlyReports(block)); return quietBlocks.get(block)!; };
  const onlyReports = (block: number) => atRest && !unread && rows.filter(r => r.block === block).flatMap(r => r.line.split(/(?<=[.!?:])\s+/)).filter(Boolean)
    .every(l => OFFER.test(l) || (REPORTS.test(l) && !TO_YOU.test(l) && !LED_IN.test(l)));
  /** `sure` is worth a card by itself; the other questions are shown along with it. */
  const noted: { text: string; sure: boolean; waits: boolean; secret: boolean; own?: boolean; labelled?: boolean; zeus?: boolean }[] = [];
  /** Every other sentence of the reply only reports, so a fact in it, or what is asked of Zeus, can be left out. */
  const restReports = (raw: string, more?: RegExp, named = false) => !unread && !/^\s*(?:```|~~~)/m.test(reply) && !all.some(l => /^\s*#/.test(l) && LOOSE.test(l)) && spoken.every(l => {
    const rest = (raw.includes(l) ? "" : l.replace(raw, "")).replaceAll("\u0001", "");
    return !/[\p{L}\p{N}]/u.test(rest) || FOR_ZEUS.test(rest) || (!rest.includes("?") && !more?.test(rest) && (REPORTS.test(rest) || TELLS.test(rest) || (named && !AN_ORDER.test(rest) && !PAY_ANNA.test(rest) && A_VERB.test(rest))) && ![TO_YOU, TRY_NOW, LED_IN, STANDS, LOOSE].some(rule => rule.test(rest)));
  });
  const upTo = (text: string, i: number) => text.endsWith(":") ? text + " " + lines.slice(i + 1).filter(Boolean).slice(0, 6).join("; ") : text;

  rows.forEach(({ line, bullet, heading, block: at }, i) => {
    // Quoted speech is somebody else's.
    const parts = line.replace(/(\p{Extended_Pictographic}\uFE0F?)\s+(?=\p{Lu})/gu, "$1\u0002").split("\u0002").flatMap(l => l.replace(/["\u201c][^"\u201d]*[?.!]["\u201d]|["\u201c](?:[^"\u201d\s]+\s+){2,}[^"\u201d]*["\u201d]/g, "that")
      .match(/[^.!?]+(?:[.!?]+(?=\s|$|[)"'\u201d])|[.!?](?=\S)[^.!?]*)*[.!?]*/g) ?? []).map(s => s.trim()).filter(s => /[\p{L}\p{N}]/u.test(s));
    // A question that stops the work opens the reply or closes it. In a long one those in between are discussion.
    const long = reply.length >= LONG_REPLY, placed = at === opening || at >= closing, open = OPEN_ABOVE.test(sections[i]);
    parts.forEach((part, j) => {
      const raw = part.replaceAll("\u0001", "");
      const lead = labelOf(raw);
      const s = (lead ? lead[2] : raw).replace(/^[("'\u201c*_\s]+/, "");
      const label = lead?.[1] ?? "", labelled = lead !== null && LABEL.test(label), pointed = raw !== part && !heading;
      if (lead !== null && reports.has(kept[i]) && !FOR_USER.test(s) && !BLOCKED.test(s)) return void noted.push({ text: s, sure: false, waits: false, secret: false, own: true });
      const before = (parts[j - 1] ?? "").replaceAll("\u0001", ""), next = parts[j + 1]?.replaceAll("\u0001", "");
      const blocked = labelled || BLOCKED.test(before + " " + raw);
      if (elsewhere.has(i) && !labelled && !BLOCKED.test(raw)) return;
      const forZeus = FOR_ZEUS.test(raw) && (!before || SAFE_BEFORE.test(before) || FOR_ZEUS.test(before)) && restReports(raw, THEN_STEP, TO_ZEUS.test(raw) || TO_ZEUS.test(before));
      const add = (text: string, sure = true, waits = false) => noted.push({ text: text.replaceAll("\u0001", ""), sure, waits, labelled, zeus: forZeus,
        secret: SECRET_ASK.test(text) || SECRET_BEFORE.test(before + " " + raw) || (ASKING_LABEL.test(label) && new RegExp(`^(?:the |your )?(?:\\S+ ){0,3}${SECRET}\\b`, "i").test(s)) });
      // "Your call." says nothing without the sentence before it.
      const withBefore = (text: string) => before && !lead && text.length < 70 && !before.endsWith("?") ? before + " " + text : text;

      if (/\?[^\p{L}\p{N}]*$/u.test(raw)) {
        const after = next ?? (parts.length === 1 ? undefined : lines.slice(i + 1).find(Boolean));
        if (!labelled && settles(s, next)) return;
        if (blocked && !(COURTESY.test(s) && !labelled)) return add(s);
        // "It now asks: What is your name?" But "should I" is asked by the session.
        if (lead && /\b(?:asks?|says?|reads?)$/i.test(label) && !/\b(?:i|we)\b/i.test(s)) return;
        const alone = next === undefined && !bullet;
        if (parts.length === 1 && alone && !labelled && settles(s, lines.slice(i + 1).find(Boolean))) return;
        const pieces = [s, ...s.split(/ [\u2014\u2013-]+ |[;:,] /).slice(1)];
        const leave = pieces.some(p => LEAVE.test(p));
        if (heading && i < last && !(leave && !lines[i - 1])) return;
        if (COURTESY.test(s) || (pieces.some(p => EXTRA.test(p)) && !pieces.some(p => STEP.test(p)))) return;
        // "Do you want it? It takes a minute" goes on about the question. A report's own question is answered like that.
        const answered = next !== undefined && !next.endsWith("?") && ((long && !leave && !DIRECT.test(s)) || !/^(?:if|or|and|otherwise|either|i |i'|my|it)\b/i.test(next));
        if (LOOKS.test(s)) return add(s, placed || open);
        // With nothing after it, "What is the port?" is a question after all.
        if (EXPLAINER.test(s) && (answered || i < last)) return;
        const short = s.split(/\s+/).length <= 3;
        // "The catch? It costs more." is a figure of speech.
        if (short && answered && !leave && !OPENS.test(s)) return;
        const here = placed || open || pointed || (leave && (alone || !long)) || (lead !== null && after === undefined);
        add(short ? withBefore(s) : s, here && (leave || !answered || (OPENS.test(s) && !long) || DIRECT.test(s) || /\bor\b/i.test(s)));
        return;
      }
      const says = (rule: RegExp) => rule.test(raw) || rule.test(s);
      if (says(NOTHING) || (lead && NONE.test(s))) return;
      // What follows a gap in its own item can be what hangs on it: "The deploy goes out at 18:00 regardless."
      const quiet = quietIn(at), gap = !held && !unread && !asksBeside && (next === undefined || /\bgets? past\b/i.test(raw));
      const offer = quiet ? raw.match(OFFER)?.[1] : undefined;
      if (offer && ((SMALL_OFFER.test(offer) && spoken.every(l => OFFER.test(l) || l.split(/,? and (?=the |all |it )/).every(p => FINISHED.test(p))) && !WEIGHTY.test(before + " " + raw)) || (DO_THAT.test(offer) && NOTHING_NEEDED.test(reply) && ONLY_RESEARCH.test(before) && !HEAVY.test(lines.join(" "))))) return;
      if (lead && (ASKING_LABEL.test(label) || (LEFT_LABEL.test(label) && HANGS.test(s) && !(gap && GAPS_ABOVE.test(label) && onlyGaps(s))) || (BLOCKED_LABEL.test(label) && !reports.size && !bullet))) return add(label + ": " + upTo(s, i));
      if (/^[^:]{1,40}:$/.test(raw) && ASKING_LABEL.test(raw.slice(0, -1)) && lines.slice(i + 1).find(Boolean) && !NONE.test(lines.slice(i + 1).find(Boolean)!)) {
        // Questions under it speak for themselves.
        if (!rows.slice(i + 1).some(r => r.line.endsWith("?"))) add(upTo(raw, i));
        return;
      }
      // Under "Open question": two things to pick from.
      if (!NONE.test(s) && ((open && /\b(?:or|whether)\b/i.test(s) && !(gap && GAPS_ABOVE.test(sections[i]) && onlyGaps(raw))) || (YOURS_ABOVE.test(sections[i]) && bullet))) return add(bullet ? sections[i].replace(/:?$/, ": ") + s : withBefore(s));
      const over = YOU_SAID.test(raw.replace(/"[^"]*"/g, "that")) && STILL_COUNTED.test(raw) && (!before || SAFE_BEFORE.test(before)) && restReports(raw);
      if (says(STILL) || says(CANNOT) || says(YOURS) || says(NEEDS) || (says(ON_YOU) && !over) || (YOUR_PART.test(s) && THEN_ME.test(next ?? ""))) {
        const waits = ONLY_WAITS.test(s) && !/\b(?:which|whether|what|who|how|unless|object)\b/i.test(raw) && !says(STILL);
        return add(withBefore(upTo(raw, i)), true, waits);
      }
      if (!placed && !blocked && !open && long) return;
      if (says(INSTRUCTION) && (!TRADE.test(s) || /\b(?:which|whether|once|when)\b/i.test(s))) add(withBefore(upTo(raw, i)));
    });
  });
  // "Could you decide on these?" after what looks like a report speaks of its questions, so they are shown with it. A
  // labelled question says what it asks by itself. More than a card holds would push out the request.
  const whole = noted.length <= MOST && noted.some(f => f.sure && !f.labelled);
  const found = noted.filter(f => whole || !f.own);
  if (!found.some(f => f.sure)) return null;
  const said = found.filter(f => !f.waits);
  const texts = [...new Set((said.some(f => f.sure) ? said : found).map(f => f.text.trim()))];
  // One sentence can stand in front of the next one already.
  const shown = texts.filter((t, i) => !texts.some((other, n) => n !== i && other.length > t.length && other.includes(t)));
  const text = shown.slice(-MOST).map(t => /[\p{L}\p{N}]$/u.test(t) ? t + "." : t).join(" ").replace(/\s+/g, " ").slice(0, LONGEST);
  // `found` is each question as it stands in the reply, for the card that shows them one by one. "I need your answer."
  // says that something is asked: beside a real question it is not one of the questions.
  const each = [...new Set((said.length ? said : found).map(f => f.text.trim()))];
  const asks = each.some(t => /\?[^\p{L}\p{N}]*$/u.test(t)) ? each.filter(t => !/\.[^\p{L}\p{N}?:]*$/u.test(t)) : each;
  const secret = found.some(f => f.secret);
  // With anything else beside it, also an unsure question, it stays with the user.
  return { text: redactSecrets(text), secret, found: asks, zeus: !secret && noted.every(f => f.zeus || f.own) };
}
