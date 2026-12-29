# Scrolling while highlighting

Written before the code. Applies to the main chat and a session's transcript.

## Done means

1. **Mouse, down.** Dragging a highlight to the message box, or below it, scrolls the chat down and the highlight
   keeps growing. It stops when the mouse moves back, is let go, or the chat ends.
2. **Mouse, up.** The same at the top bar.
3. **Copy.** What was highlighted over more than one screen is copied whole.
4. **iPhone grips.** No pointer or touch event is relied on. When one end of a highlight moves into the band next
   to the top bar or the message box, the chat scrolls so more text comes within reach. It does not run away: with
   no further movement it stops once that end has left the band.
5. **No scroll when nobody is dragging:** a new highlight (long press, double click, Select All), a highlight that
   shrinks away from an edge, a plain click, a drag that does not head for the edge, a highlight outside the chat.
6. **Unbroken:** highlight, Cite and Copy; a chat at its end stays pinned there; a reader who scrolled up stays
   there; the arrow to the newest message still shows and works; older messages load without moving the words on
   screen, and are not dropped while part of a highlight is in them.
7. Typecheck, build and the whole test suite pass; the new test passes on Edge and on the WebKit bench.

## Not in scope

The document sheet, For you, Tasks. No release, no push, no version bump (21.10 is in flight).

## Cannot be proven here

Whether a real iPhone reports grip movement often enough, whether it keeps the highlight while the page scrolls
under the finger, and whether its own scrolling adds to this one. Only a try on the phone settles those.

## Found while building

- A mouse held over the message box does not scroll the chat by itself, on Edge or WebKit.
- WebKit takes a drag onto the message box for one to the very end of the chat (31,000 characters in the test),
  and it did so before this change. While a mouse drag is at an edge, the bars now let the mouse through.
- A grip is taken 70px from an edge, not 44, so that the chat scrolls before a finger reaches the Cite button.
- A mouse drag that starts on a button does not scroll the chat or stretch a highlight made before it.
- Only an end that is on the screen is taken for a grip's. One that jumps further (a triple click) scrolls nothing.
- A mouse held still at an end keeps highlighting what arrives there.
- Scrolling up from a highlight says so to the pinning: a reply growing at every step could otherwise snap the
  chat back to its end.
- The browser may report a mouse's highlight only after the last movement, so the report starts the scroll too.
