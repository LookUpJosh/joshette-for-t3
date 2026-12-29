# Call moves to the earpiece after leaving the app

## Done means
With no headphones or car connected, on a call on the iPhone:

0. Zeus hears you after every return (reported from a call on 2026-12-29: the mic stayed
   closed after leaving the app): the mic is open and new, words are sent, and words said before leaving are not lost.
1. Every return to the app is noticed, also when the screen was redrawn while away (a `mic app back` line each time).
2. After a return, the first talk-over mic is handled like the first one of a call: the loudspeaker is settled with the
   mic closed, one unheard rehearsal runs, and the reply's mic opens only after that.
3. This holds whether the app was left while listening or while Zeus was thinking. Left while Zeus was speaking: nothing
   cuts the reply off, the next turn settles again, and the route is checked (the existing tap note shows if iOS names
   the earpiece and refuses the move).
4. The reply's sound element is not given up for good because iOS paused it while the app was away.
5. Unchanged: a call never left behaves as before (one rehearsal per call); headphones, car, "hold on", words said before
   leaving, and Listen outside a call.
6. Simulated tests reproduce the failure before the fix and pass after it.

Not part of done, because only the real iPhone can show it: that the sound really comes out of the loudspeaker.
