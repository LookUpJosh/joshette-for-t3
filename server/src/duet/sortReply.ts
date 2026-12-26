// How a finished session's last reply is sorted. Used by the server and by the page, so nothing here may use Node.
//
// Three outcomes, and the middle one is the default:
//   clean    it clearly finished and adds no caveat or request. Only these fold into "N sessions finished".
//   problem  it clearly says something failed, is incomplete, blocked or below its target. Amber.
//   unclear  everything else: a plain card of its own, neither green nor amber, with the session's words.
// A reply is clean only if nothing in it gives pause, so a word these rules do not know costs one plain card. It can
// never turn a problem green. A reply is a problem only on a clear shape, so a clean one with an odd word is not amber.

export type Sort = "clean" | "unclear" | "problem";
export interface Sorted {
  sort: Sort;
  /** The sentence that decided it, word for word. Absent for a clean reply. */
  because?: string;
}

const TROUBLE = "fail\\w*|errors?|crash\\w*|timeouts?|time-outs?|exceptions?|bugs?|warnings?|regressions?|problems?|issues?|leaks?|flak\\w+|typos?|conflicts?|duplicates?|outages?";
const STATE = "missing|empty|wrong|broken|invalid|failed|failing|blank|stale|incorrect|absent|unknown|bad|malformed|expired|slow|late";

/** Trouble as a thing, not as what something does: "crash" and "failures", never "crashes" and "fails". */
const NOUN = "failures?|errors?|crash|timeouts?|time-outs?|exceptions?|bugs?|warnings?|regressions?|problems?|issues?|leaks?|flakiness|typos?|conflicts?|duplicates?|outages?";
/** Before a word that belongs to the same thing. A verb or a joining word there begins another statement. */
const JOIN = "(?!(?:is|are|was|were|be|been|has|have|had|does|do|did|will|would|can|could|still|now|then|it|they|we|i|you|he|she|this|that|and|or|but|so|yet|while|though|because|which|who|the|an?|gets?|got|goes|went|looks?|comes?|came|remains?|stays?|keeps?|seems?|shows?|returns?|gives?|throws?|hits?|with|to|in|at|by|from|of|on|for)\\b)";
const DET = "(?:the |an? |any |all |each |every |its |their |such )?";
const THING = `(?:(?:${JOIN}\\w+ ){0,2}?(?:${NOUN})|(?:${JOIN}\\w+ )?(?:missing|empty|wrong|broken|invalid|blank|stale|incorrect|absent|unknown|bad|malformed|expired|slow|late)|(?:failed|failing|crashed) ${JOIN}[a-z]+)\\b`;
const OF_IT = "(?: (?:handling|message|messages|page|pages|state|states|case|cases|path|paths|rate|log|logs|rows?|values?|input|inputs|fields?|files?|months?|emails?|ids?))?";
const CASE = `(?:if|when(?:ever)?) ${DET}(?:\\w+ ){0,2}?(?:${TROUBLE}|${STATE})\\b`;

/**
 * Where a word of trouble is good news or no news. These are taken out of a sentence before it is judged.
 * Order matters: the longer shapes first.
 */
const FINE: RegExp[] = [
  // The sentence explains what was wrong before. It is not about now.
  /^(?:the |a |an )?(?:bug|problem|issue|cause|root cause|culprit|fault|reason|error|crash|failure) (?:was|were|turned out to be|came from|had been)\b.*$/i,
  /^(?:it|this|that) (?:was|were|had been) (?:caused by|due to|because of)\b.*$/i,
  /^fixed:.*$/i,
  // Said to be meant.
  /\b[^,.;:]*(?:,? (?:which|and that|that) is (?:what|how) (?:we|you|i) (?:want|wanted|expect|expected|asked for)|,? (?:as|like) (?:intended|expected|designed|planned|before)|,? by design|,? on purpose)\b/i,
  // Nothing, none, zero of something bad.
  new RegExp(`\\b(?:0|no|zero|without(?: a| any)?(?: single)?|free of|not a single|not one|none of the) (?:\\w+ ){0,2}(?:${TROUBLE}|failed|failing|broken|changes?|difference|downtime|data loss|loss)\\b`, "i"),
  /\bnothing (?:(?:is|was|got|has been|looks|seems) )?(?:broken|broke|fail\w*|missing|lost|skipped|wrong|red|outstanding|pending|blocking|blocked)\b/i,
  /\bnothing (?:else|more|further)? ?(?:(?:needs?|needed|had|has|have) (?:to (?:be )?)?(?:chang\w+|do|done|fix\w*|updat\w+|touch\w*|mov\w+|add\w*)|(?:is |was |remains |is left |left )?to (?:do|fix|change|add|report)|(?:is|was) (?:needed|required|necessary)|changed)\b(?: (?:changing|fixing|updating|doing))?/i,
  /\bnothing (?:is |was )?left(?: to do| over| open| undone)?\b/i,
  /\b(?:never|not|no|isn't|wasn't|is not|was not) (?:any )?(?:slower|worse|bigger|larger|heavier|less accurate)\b/i,
  /\b(?:did not|didn't|does not|doesn't|has not|hasn't|have not|haven't|do not|don't) (?:move|change|regress|grow|increase|rise|drop|get worse|get slower|break|affect|touch|need)\b(?: (?:anything|a thing|any \w+))?/i,
  /\bnot only\b/i,
  /\b(?:can't|cannot|can not|won't|will not) (?:happen|occur|recur|come back|regress|return)(?: again| any ?more)?\b/i,
  /\b(?:to )?(?:rule|rules|ruled|ruling) out [^,.;]*/i,
  // It was bad and is good now.
  new RegExp(`\\b(?:that |which )?(?:${TROUBLE}|failed|failing|broke|was failing|were failing|was broken|were broken|was red|used to fail|used to crash) (?:before|earlier|previously|until now|on main|without (?:the|this) (?:fix|change))(?:,? (?:and|but) (?:now )?(?:passes|pass|works|is green|succeeds)(?: now)?)?`, "i"),
  new RegExp(`\\b(?:the |an? |that |this |old |earlier |previous |last |\\d+ )*(?:\\w+ )?(?:${TROUBLE}|loop|flicker|overlap|gap|delay|lag|drift)(?: [\\w ]{0,30}?)? (?:is|are|has|have) (?:now )?(?:gone|fixed|resolved|solved|closed|cleared|removed|sorted|handled|dealt with|green|passing|corrected|stable|repaired|patched)(?: (?:now|again))?\\b`, "i"),
  new RegExp(`\\b(?:fix(?:ed|es|ing)?|resolv(?:ed|es|ing)|repair(?:ed|s|ing)?|solv(?:ed|es|ing)|clos(?:ed|es|ing)|remov(?:ed|es|ing)|clear(?:ed|s|ing)?|clean(?:ed|s|ing)? up|silenc(?:ed|es)|corrected|got rid of|tracked down|found and fixed|reproduced and fixed) (?:the |an? |all |both |every |each |that |those |these |this |its |two |three |four |five |\\d+ )*(?:${JOIN}\\w+ ){0,3}?(?:${TROUBLE}|${STATE}|overlap\\w*|dead)\\b(?: (?:tests?|links?|builds?|checks?|cases?|rows?|files?|imports?|code|styles?))?`, "i"),
  // Trouble as a thing the work now deals with, tests for or talks about. The word has to be a thing ("handles errors",
  // "for missing files"), never what something does or is: "Logging in fails", "The page for guests is broken".
  new RegExp(`\\b(?:handl(?:es?|ed|ing)|catch(?:es|ing)?|retr(?:y|ies|ied|ying)|recover(?:s|ed|ing)?(?: from)?|surviv(?:es?|ed)|cover(?:s|ed|ing)?|reject(?:s|ing)|refus(?:es|ing)|block(?:s|ing)|prevent(?:s|ed|ing)?|avoid(?:s|ed|ing)?|guard(?:s|ed)? against|accept(?:s|ing)?|allow(?:s|ing)?|check(?:s|ed|ing)? for|tests? for|tested for|a test for|added (?:a |an |some )?(?:\\w+ )?(?:for|against|around)|for|on|upon|after|during|about|against|in case of) ${DET}${THING}${OF_IT}`, "i"),
  // Something that names the trouble it meets. With a number, "a" or nothing before it, it may as well be news of
  // trouble ("The report shows 3 failures."), and is left for the rules below.
  new RegExp(`\\b(?:report(?:s|ed|ing)?|log(?:s|ged|ging)?|show(?:s|ed|ing)?|list(?:s|ed|ing)?|nam(?:es?|ed|ing)|detect(?:s|ed|ing)?|caught|flag(?:s|ged|ging)?) (?:the|any|all|each|every|its|their|such) (?:${JOIN}[a-z]+ )?(?:${NOUN})\\b${OF_IT}`, "i"),
  new RegExp(`\\b(?:report(?:s|ed|ing)?|log(?:s|ged|ging)?|list(?:s|ed|ing)?|nam(?:es?|ed|ing)|detect(?:s|ed|ing)?|flag(?:s|ged|ging)?) ${DET}(?:missing|empty|invalid|stale|unknown|malformed|expired|slow|late|duplicate) ${JOIN}[a-z]+\\b`, "i"),
  // What happens in a bad case. At the start of a sentence something has to follow it: "When offline it fails." is the news itself.
  new RegExp(`(?!^)\\b${CASE}${OF_IT}`, "i"),
  new RegExp(`^${CASE}${OF_IT}(?=,| (?:it|the|an?|we|you|they|that|this|its|your)\\b)`, "i"),
  new RegExp(`\\b(?:error|failure|exception|timeout|crash|warning|problem) (?:handling|message|messages|page|pages|state|states|rate|log|logs|report|reports|boundary|boundaries|codes?|path|paths|cases?)\\b`, "i"),
  /\bno longer (?:fail\w*|crash\w*|break\w*|broken|drift\w*|errors?|hang\w*|leak\w*|flak\w*|flicker\w*|throw\w*|block\w*|stuck|slow|missing|wrong|needed|required|necessary|times? out|accept\w*|allow\w*|lets?|show\w*|appear\w*|happen\w*|occur\w*|need\w*|requir\w*|depend\w*|us\w+|los\w+|drop\w*|freez\w*|overlap\w*|duplicat\w+|warn\w*|complain\w*|an? (?:problem|issue))\b/i,
  // Skipped tests, as a count beside the passes. A skip with a reason is read like any other sentence.
  /(?:,| and|;)? ?\b\d+ (?:tests? |specs? |were |was |are |is )*skipped\b(?! (?:because|since|due|as|for|while|when|until))/i,
  /\b(?:above|over|beyond|more than|better than|exceed(?:s|ed|ing)?|beats?|past) (?:the |your |our )?[\d.,]+ ?(?:%|percent|points?)?(?: \w+)? ?(?:target|goal|you asked for|you wanted|requirement|minimum|bar)\b/i,
  /\b(?:under|below|within|inside|less than|well under|well within) (?:the |your |our )?[\d.,]+ ?(?:%|ms|s|seconds?|second|kb|mb|gb|minutes?)?(?: \w+)? ?(?:budget|limit|cap|maximum|ceiling|quota)\b/i,
  /\b(?:as|like) (?:you )?(?:asked|requested|wanted|said|suggested|described)\b/i,
];

/** "It lists failed jobs" can be what was built or what went wrong. It becomes a word that gives pause, and no more. */
const MAYBE = new RegExp(`\\b(?:report(?:s|ed)?|log(?:s|ged)?|list(?:s|ed)?|nam(?:es|ed)|detect(?:s|ed)?|flag(?:s|ged)?|collect(?:s|ed)?|count(?:s|ed)?) (?:the |any |all |each |every )?(?:failures|(?:failed|failing) [a-z]+s)\\b(?! (?:in|on|for|at|after|since|from)\\b)`, "i");

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5, none: 0, zero: 0, no: 0 };
const number = (s: string) => (s.toLowerCase() in NUM ? NUM[s.toLowerCase()] : Number(s.replace(/,/g, "")));
const WORD_NUM = "one|two|three|four|five|six|seven|eight|nine|ten";

/** "812 of 2,000 pages": fewer than all. "0 of 43 failed" and "43 of 43" are not. */
function fewerThanAll(s: string): boolean {
  const re = new RegExp(`\\b([\\d,]+|${WORD_NUM}) (?:of|out of) (?:the |all |my |our |your )?(?:[a-z]+ ){0,2}?([\\d,]+|${WORD_NUM})\\b([^.;]*)`, "gi");
  for (let m; (m = re.exec(s));) {
    const a = number(m[1]), b = number(m[2]);
    if (!(b > 0) || Number.isNaN(a)) continue;
    const bad = /^(?: \w+){0,3} (?:fail\w*|broke\w*|crash\w*|errored|timed out|were rejected|are red|are missing|are wrong)\b/i.test(m[3]);
    if (bad ? a > 0 : a < b) return true;
  }
  return false;
}

/** Shapes that say outright that something is not right. Tested on a sentence with the fine parts taken out. */
export const PROBLEM: RegExp[] = [
  /\bfail(?:s|ed|ing|ure|ures)?\b(?! ?(?:-| )?(?:safe|over|fast|closed|open)\b)/i,
  /\b[1-9][\d,]* (?:\w+ ){0,2}(?:errors?|problems?|issues?|bugs?|conflicts?|regressions?)\b/i,
  /\b(?:exit(?:s|ed)?|exit(?:ed)? with|return(?:s|ed)|completed with|ended with|stopped with)(?: an?)?(?: exit)? (?:code|status) (?:of )?-?[1-9]\d*\b/i,
  /\bexit code -?[1-9]\d*\b/i,
  /\b(?:with|returns?|returned|returning|got|gets|gave|gives|status|responds? with|answered with|rejected with|an?) (?:an? )?(?:http )?(?:status )?(?:code )?[45]\d\d\b(?! (?:tests?|files?|rows?|ms|lines?|items?|pages?|runs?|users?|records?|kb|mb|strings?))/i,
  /\b(?:well |far |still |just |slightly |way |a bit |a little )?(?:below|under|short of|shy of|behind|misses|missed|lower than|less than) (?:the |your |our )?[\d.,]* ?(?:%|percent)? ?(?:\w+ )?(?:target|goal|requirement|minimum|bar)\b/i,
  /\b(?:above|over|beyond|exceed(?:s|ed|ing)?|more than|past|higher than) (?:the |your |our )?[\d.,]* ?(?:\w+ )?(?:\w+ )?(?:budget|limit|cap|maximum|ceiling|quota)\b/i,
  /\b(?:ran|run|running|runs) out of\b|\bout of (?:memory|disk|space|time|context|budget|quota|credits|tokens)\b/i,
  /\b(?:interrupted|timed out|times out|aborted|cancell?ed|killed|crash(?:es|ed|ing)|hangs?|hung|stuck|froze|frozen|freezes|stalled|stalls|died|dies|gave up|give up|giving up|halted|bailed)\b/i,
  /\b(?:stopped|stops|broke|breaks) (?:at|on|after|before|during|when|with|halfway|early|short)\b/i,
  /\b(?:went|goes|turned|is|are|was|stays?|still) red\b/i,
  /\b(?:is|was|are|were|went|goes|still|been) (?:down|offline|unreachable|unavailable|unresponsive)\b/i,
  /\bno longer (?:works?|runs?|builds?|loads?|opens?|starts?|responds?|compiles?|passes|pass|connects?|answers?|syncs?|saves?|sends?|updates?|renders?|shows up|fits?)\b/i,
  /\b(?:does not|doesn't|do not|don't|did not|didn't|will not|won't) (?:yet |even |always |actually |really |currently )*(?:work|run|build|load|open|start|respond|compile|pass|connect|answer|sync|save|send|render|fit|finish|complete|exist|apply|match|show|appear|install|deploy|scale|support|handle|cover|include)\b/i,
  /\b(?:remains?|persists?|is still there|are still there|still (?:happens|occurs|present|reproduces|there|shows up|exists?|open|unresolved|unfixed|pending|to do|needed|needs|fail\w*|broken|blank|empty|missing|wrong|slow|crash\w*|hang\w*|flak\w*|\w+ only|comes? out|outstanding|not))\b/i,
  /\bthe rest (?:of [\w ]{1,40} )?(?:is|are|was|were|still|remains?|has|have|will)\b/i,
  /\b(?:could ?n[o']t|couldn't|cannot|can't|can not|unable to|not able to|wasn't able|weren't able|was not able|were not able|did not manage|didn't manage|no way to|impossible to|not possible to|won't (?:start|run|build|load|compile|work|open|connect)|would not|wouldn't|refuses to)\b/i,
  /\b(?:have|has|had|did|was|were|is|are|am|does|do)(?: not|n't) (?:yet |actually |been |fully |really |quite |get |got |even )*(?:run|ran|tested|test|verified|verify|confirmed|confirm|checked|check|finished|finish|done|completed?|implemented|wired|working|work|started|start|built|deployed|merged|pushed|committed|applied|covered|supported|handled|included|migrated|ready|in place|able|manage|pass|passing|load|loading|build|compile|touched|tried|try|reach|get to|addressed|fixed|updated|converted|translated|there|respond\w*|answer\w*|exist|available|enough)\b/i,
  /\bnot (?:yet |fully |quite |completely |entirely |all )+(?:\w+)\b|\bnot (?:done|finished|complete|completed|implemented|working|ready|wired up|wired|in place|verified|tested|supported|covered|merged|deployed|fixed|included)\b|\bnever (?:answered|responded|started|finished|completed|arrived|loaded|returned|ran|cleared|reached)\b/i,
  /\b(?:mock(?:ed|s)?|stub(?:bed|s)?|hard-?coded|placeholders?|workarounds?|work-arounds?|hack|hacky|band-?aid|temporary|temporarily|for now|for the moment|for the time being|stopgap|provisional|dummy|fake data|faked)\b/i,
  /\b(?:known (?:issues?|problems?|bugs?|limitations?)|caveats?|(?:one|a|the) catch|downsides?|drawbacks?|limitations?|at the (?:cost|expense|price) of|trade-?off)\b/i,
  /\b(?:unfortunately|sadly|regrettably|sorry|apologi[sz]e|bad news)\b/i,
  new RegExp(`\\b(?:is|are|comes? out|came out|shows?|showed|looks?|stays?|stayed|ends? up|ended up|turns? out|renders?|rendered|appears?|gets?|got|returns?|returned|loads?|opens?)(?: as| up| an?| the| all| mostly| partly| completely)* (?:\\w+ )?(?:blank|empty|clipped|cut off|truncated|wrong|broken|missing|absent|incorrect|garbled|misaligned|stale|incompatible|unsigned|unusable|unreadable|corrupt(?:ed)?|out of date|outdated|unreliable|flaky|inconsistent|untested|unverified|unfinished|incomplete|half-?done|off by)\\b`, "i"),
  /\b(?:falls? over|fell over|falls? apart|fell apart|trips? (?:on|over)|tripped (?:on|over)|chok(?:es|ed)|blows? up|blew up|bounc(?:es|ed)|vanish(?:es|ed)?|garbled|double[- ]counts?|go(?:es)? missing|went missing|overlaps?|overlapping|los(?:e|es|t|ing) (?:its|their|the|some|all|data|rows)|lacks?|lacking|drops (?:the|some|rows|data)|dropped (?:some|rows|data|the last)|leaks?|leaking|flickers?|corrupts?)\b/i,
  /\brefus(?:es|ing) (?:(?:all|any|every|new|the|incoming|our|my) )*(?:connections?|requests?|logins?|sign-?ins?)\b(?! (?:with|without|from|that|over|when|unless|if|larger|bigger|older|above|after)\b)/i,
  /\b(?:by (?:mistake|accident)|accidentally)\b/i,
  /\b(?:refused|rejected|denied|declined|forbidden|unauthori[sz]ed|expired|expires|revoked|blocked by|blocked on|is blocked|am blocked|are blocked|locked out|rate limit\w*|throttled|quota exceeded)\b/i,
  /\b(?:half of|half the|halfway|partial(?:ly)?|incomplete|unfinished|not all|only (?:some|part|half|a few) of)\b/i,
  /\b(?:(?:is|are|was|were) left (?:for|to|as|out|alone|un\w+)|left (?:for|out|alone|undone|open|untouched|unfinished|as is|to do)|still to (?:do|come|be)|to be done|yet to|needs? (?:more|another|further|a follow)|another session|a later session|follow-?up (?:is |will be )?needed)\b/i,
];

/** Anything that gives pause. One of these keeps a reply from being clean. */
const PAUSE = new RegExp(`\\b(?:not|\\w+n't|never|no longer|nothing|none|neither|nor|without|but|however|though|although|whereas|yet|only|apart from|except|other than|aside from|some of|most of|part of|still|until|unless|otherwise|instead|rather than|despite|in spite of|` +
  `should|shouldn't|might|maybe|probably|perhaps|possibly|presumably|apparently|i think|i believe|i assume|i guess|i suspect|i expect|seems?|seemed|appears? to|likely|assum\\w+|in theory|hopefully|` +
  `you|your|you'll|you'd|ready for|a look|lean|before anything|too (?:many|long|big|slow|large|small|few|much|late|early)|times the|twice the|afraid|had to|ready to|about to|at the moment|so far|mostly|almost|nearly|roughly|falls? back|fallback|` +
  `unsure|uncertain|unclear|unknown|untested|unverified|unconfirmed|manual(?:ly)?|by hand|you(?:'ll| will| may| might| can| could| should| must)? (?:need|have|want|still)|needs?|required?|requires|must|have to|has to|` +
  `remember to|make sure|be sure|don't forget|please|note|notes|notice|beware|careful|heads-?up|fyi|one thing|keep in mind|be aware|worth (?:knowing|noting|a look)|` +
  `${TROUBLE}|${STATE}|data loss|refus(?:es|ing)|reject(?:s|ing)|skip\\w*|disabled?|disabling|turned off|switched off|commented out|omitted|ignored?|ignoring|suppress\\w*|` +
  `remaining|leftover|later|next steps?|follow-?ups?|todo|to-do|fixme|tbd|wip|draft|rough|` +
  `revert\\w*|rolled back|roll back|backed out|undid|undone|slower|worse|degrad\\w+|unexpected\\w*|strange\\w*|odd|oddly|weird|surpris\\w+|` +
  `you asked for|you wanted|attempt\\w*|risk\\w*|danger\\w*|unsafe|insecure|vulnerab\\w+|deprecated|legacy|unsupported|unsigned|limited|limit|` +
  `waiting|wait for|pending|depends on|blocked|approval|permission|credentials?|access|key|token|decide|decision|confirm|review|check with|your call|up to you|let me know|tell me|pick|choose|which one|prefer)\\b|\\?`, "i");

/** Words that say the work was done. A clean reply has one. */
const DONE = /\b(?:no longer|made|tried|compared|followed|reproduced|agrees?|balances?|succeeds?|unchanged|correct|correctly|accepted|delivered|all \d|done|finished|complete[ds]?|fixed|added|implemented|merged|pass(?:es|ed|ing)?|works?|working|updated|created|removed|renamed|deployed|shipped|released|green|clean|ready|in place|corrected|translated|exported|imported|pushed|migrated|ran|loads?|returns?|shows?|stable|now|is in|are in|cleaned|split|moved|wrote|written|upgraded|installed|configured|set up|restored|stored|covered|match(?:es)?|opens?|handles?|smaller|faster|quicker|down from|up from|gone|succeeded|successful(?:ly)?|landed|published|replaced|rewrote|rewritten|refactored|documented|generated|built|compiles?|live|applied|saved|sent|resolved|closed|centred|centered|aligned|switched|changed|enabled|turned on|tested|verified|checked|confirmed|meets?|covers?|converted|rose|recovered|arrived|arrives|counted|settled|prints?|sync|recovers?)\b/i;

const ENGLISH = /\b(?:the|a|an|and|is|are|was|were|it|i|to|of|in|on|for|with|that|this|now|all|be|has|have|had|as|at|by|from|its|them|you|we|both|every|each|again|into|so|which|there|then|than)\b/gi;
/** Other languages: only what is clearly bad. A reply these rules cannot read is never clean. */
const ELSEWHERE_FINE = /\b(?:keine?n? (?:fehler|probleme)|ohne (?:fehler|probleme)|sin (?:errores|fallos|problemas)|sans (?:erreurs?|problèmes?|échec)|aucune? (?:erreur|problème|échec)|ningún (?:error|fallo|problema)|nessun (?:errore|problema)|senza (?:errori|problemi)|0 (?:errors?|errores|erreurs?|errori|fehler|fallos|problem\w*)|(?:no|zero|without) errors?)\b/gi;
const ELSEWHERE = /(?:^|[^\p{L}])(?:fehl\p{L}*|fehler\p{L}*|gescheitert|scheiter\p{L}*|abgebrochen|abbruch|leider|kaputt|schlägt|schlagen|leer|rot|unvollständig|konnte nicht|geht nicht|funktioniert nicht|noch nicht|problem\p{L}*|fall[óo]\p{L}*|fallid\p{L}*|errore?s?|erreurs?|no se pudo|no pude|no terminó|no funciona|lamentablemente|desafortunadamente|falta\p{L}*|incomplet\p{L}*|roto|rota|échou\p{L}*|échec|impossible|malheureusement|manqu\p{L}*|n'a pas|n'ont pas|ne \p{L}+ pas|cassée?|fallit\p{L}*|purtroppo|non funziona|mancan\p{L}*|falhou|falha\p{L}*|infelizmente|não \p{L}+|נכשל\p{L}*|שגיאה|שגיאות|失敗|エラー|失败|错误|ошибк\p{L}*|не удалось|не работает)(?=$|[^\p{L}])/iu;

const tidy = (s: string) => s.replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** A sentence with what is fine in it taken out. */
export function withoutFine(sentence: string): string {
  let s = tidy(sentence).replace(MAYBE, "issue");
  for (let round = 0; round < 3; round++) {
    const before = s;
    for (const re of FINE) s = s.replace(re, " ");
    if (s === before) break;
  }
  return s.replace(/\s+/g, " ").trim();
}

/** A reply's lines and sentences, in order. Code blocks are left out; a list item is a sentence of its own. */
function parts(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/```[\s\S]*?```/g, "\n").split(/\n+/)) {
    const line = raw.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+|>\s*)/, "").replace(/!(?=\[[^\]]*\]\()/g, "").replace(/\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/[*`]|^_+|_+$/g, "").replace(/\s+/g, " ").trim();
    if (!line) continue;
    for (const s of line.split(/(?<=[.!?])\s+(?=["'(\[]?[\p{Lu}0-9])/u)) if (s.trim()) out.push(s.trim());
  }
  return out;
}

/** Sorts a finished session's reply. Give it the whole reply: a caveat in the last line counts like one in the first. */
export function sortReply(reply: string | null | undefined): Sorted {
  const all = parts(reply ?? "");
  if (!all.length) return { sort: "unclear" };
  const words = tidy(all.join(" ")).split(/\s+/).length, english = (tidy(all.join(" ")).match(ENGLISH) ?? []).length;
  // Too few of the commonest English words: these rules cannot vouch for it, and look for the plainest bad news only.
  const foreign = words >= 4 && english / words < 0.1;
  let pause: string | undefined, quiet: string | undefined, done = false;
  for (const sentence of all) {
    const s = withoutFine(sentence);
    if (PROBLEM.some((re) => re.test(s)) || fewerThanAll(s) || (foreign && ELSEWHERE.test(tidy(sentence).replace(ELSEWHERE_FINE, " ")))) return { sort: "problem", because: sentence };
    if (!pause && PAUSE.test(s)) pause = sentence;
    // Every sentence has to say something these rules know as done. One that says something else is not vouched for.
    const label = /:$/.test(sentence) || sentence.split(/\s+/).length < 3;
    // A sentence that lost a part above said something known to be fine ("Nothing is broken.").
    if (DONE.test(tidy(sentence)) || s.length < tidy(sentence).length - 3) done = true;
    else if (!label && !quiet) quiet = sentence;
  }
  // A sentence with a word that gives pause is the one to show. One that only fails to say "done" is shown when there is no other.
  if (pause || quiet) return { sort: "unclear", because: pause ?? quiet };
  if (!done || foreign || /[^\u0000-ɏ -⁯₠-⃏←-⇿∀-⋿✀-➿️\u{1f000}-\u{1ffff}]/u.test(all.join(" "))) return { sort: "unclear" };
  return { sort: "clean" };
}
