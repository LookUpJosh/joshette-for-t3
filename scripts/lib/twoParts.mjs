/**
 * Two-part sentences for the cut-off comparison: a person says the first part, pauses, and goes on. Written on
 * 2026-12-25 before the waiting rules were changed in answer to the independent check, and not edited to suit them.
 * [kind, before the pause, after it, Zeus asked a question before]
 */
export const TWO_PARTS = [
  // Whole questions that still go on.
  ["what-question goes on", "what's on my calendar tomorrow", "and the day after that", 0],
  ["what-question goes on", "what time does the pharmacy close", "on saturdays i mean", 0],
  ["what-question goes on", "how many emails came in today", "from the school i mean", 0],
  ["what-question goes on", "who is coming to dinner on friday", "and what should i cook", 0],
  ["what-question goes on", "where did i put the receipt", "for the washing machine", 0],
  ["what-question goes on", "how long is the drive to the lake", "if we leave after work", 0],
  ["yes-no question goes on", "did the plumber call back", "or do i need to ring him", 0],
  ["yes-no question goes on", "is the car insurance paid", "or is that still open", 0],
  ["yes-no question goes on", "could you book a table for four", "somewhere near the station", 0],
  ["yes-no question goes on", "can you remind me about the cake", "an hour before we leave", 0],
  ["yes-no question goes on", "do we have anything on sunday", "in the afternoon", 0],
  ["yes-no question goes on", "are the kids free next weekend", "or is there a match", 0],
  ["yes-no question goes on", "would it be cheaper to go by train", "or should we just drive", 0],
  // Clauses that open a sentence.
  ["opening clause", "what i meant earlier", "was the other invoice", 0],
  ["opening clause", "when you hear back from the bank", "let me know right away", 0],
  ["opening clause", "where it says delivery address", "put the office one", 0],
  ["opening clause", "which reminds me", "we still owe anna a call", 0],
  ["opening clause", "how i see it", "we should wait a week", 0],
  ["opening clause", "have a look at the roof quote", "and tell me if it's fair", 0],
  ["opening clause", "was thinking about the holiday", "maybe we go in june", 0],
  ["opening clause", "before i forget", "the dog needs his tablets", 0],
  ["opening clause", "once the paint is dry", "we can hang the shelves", 0],
  // Orders and statements.
  ["order goes on", "put eggs on the shopping list", "and some butter too", 0],
  ["order goes on", "send the photos to my mother", "but only the good ones", 0],
  ["order goes on", "cancel the dentist on monday", "and ask for a later date", 0],
  ["statement goes on", "the heating was off again this morning", "so somebody should look at it", 0],
  ["statement goes on", "we booked the flights last night", "but not the hotel yet", 0],
  ["statement goes on", "i'm not happy with the quote.", "it is far too high", 0],
  ["unfinished", "i wanted to ask you to", "look up the train times", 0],
  ["unfinished", "the thing about the garage is", "nobody has the key", 0],
  ["unfinished", "tell the electrician that", "thursday works for us", 0],
  // Short words, with nothing asked.
  ["short word", "okay", "so here is the thing", 0],
  ["short word", "exactly", "and that's why i called", 0],
  ["short word", "thanks", "and one more thing please", 0],
  ["short word", "definitely", "but let's do it next week", 0],
  ["short word", "that's fine", "as long as it's before six", 0],
  ["short word", "hey zeus", "what's the weather doing", 0],
  // Answers to a question from Zeus.
  ["answer goes on", "no", "actually yes go ahead", 1],
  ["answer goes on", "okay", "but not before nine", 1],
  ["answer goes on", "yes please", "and send me the link", 1],
  ["answer goes on", "thursday", "or friday morning", 1],
  ["answer goes on", "the big one", "with the green lid", 1],
  ["answer goes on", "next week", "if the weather holds", 1],
  ["answer goes on", "three", "no make it four", 1],
  ["answer goes on", "one nine", "seven two", 1],
  ["answer goes on", "my brother", "and maybe his wife", 1],
  ["answer goes on", "probably not", "but ask me again tomorrow", 1],
  ["answer goes on", "sure", "though it depends on the price", 1],
];
