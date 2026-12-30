# Answering a T3 approval inside Zeus

When a T3 session stops to ask "may I run this?", the card in Zeus can answer it: **Allow once** or **Deny**, after
showing the whole command. Until it is turned on, or whenever it can't be done safely, the card keeps its old
"Go answer in T3" button.

## What "done" means

This list was written before the code. The tests in `scripts/in-zeus-approvals*.test.mjs` name the line they check.

**It works**
1. With approvals turned on, an approval card of a session on this computer offers **Review command**. That reads the
   request from T3 live and shows the exact tool call, unredacted, above the buttons.
2. **Allow once** sends `accept`; **Deny** sends `decline`. The card then reads "Allowed in Zeus." or "Denied in Zeus."
   on every copy of it, and Zeus reads the session again from T3.
3. A request answered or withdrawn in T3 meanwhile closes the card with the truth, and nothing is sent. If T3 has no
   record of it at all, nothing is sent, and the next reading of the session settles the card.

**Only the user's tap can answer**
4. One HTTP route answers. It needs the browser's sign-in cookie (an access token is refused), the page's own
   `Origin`, and a header a form or another site can't send. It is rate limited.
5. Nothing else reaches it: not the coordinator, not `duet-approval` or any other block, not `/cards/:id/resolve` or
   `/answer`, not a standing rule, not a call.
6. Only `allow_once` and `deny` are accepted. `acceptAlways` and `acceptForSession` can't be sent.
7. Secret cards, questions, closed cards and cards of other computers are refused before T3 is contacted.

**What is approved is what was read**
8. Before sending, the request is read again. It must be the same request, `pending`, answerable, for the same
   session, with the same text as the card, and identical to what the user was shown. Otherwise nothing is sent.
9. **Allow once** is offered only when Zeus has the whole tool call. T3's approval text can be only the *reason*
   (Codex) or a title, so the call is taken from the tool's own entry in the session. If that is missing, cut, or longer
   than a phone screen can sensibly review, only **Deny** and "Go answer in T3" are offered, and the card says why.
10. Characters that hide or reorder text are shown as visible marks.
11. Two taps at once send one answer. If the connection drops after sending, Zeus looks at what T3 recorded, never
    guesses (the card then says "Allowed, as T3 recorded it."), and sends nothing again by itself. The user can review again while T3 still says "pending"; T3 takes only
    the first answer.

**The credential**
12. Set up with one tap in Settings → Connection → Answer approvals in Zeus. It has exactly `orchestration:read orchestration:operate`; anything
    wider or narrower is refused.
13. It is kept in its own file in the data folder, never in `state.json`, a snapshot, an event, a log, an error, or a
    prompt, and it is sent only to the T3 on this
    computer that gave it. It is renewed on a tap in its last week, only after T3 has just accepted it. One that
    ran out or was revoked is turned on again only by the user.
14. **Turn off** deletes it, stops an answer that has not gone yet, and asks T3 to revoke it. If T3 can't, the user is told where to do so.

**It falls back**
15. Not set up, expired, revoked, T3 unreachable, T3 changed by an update, a session on another computer: the card
    shows "Go answer in T3" and one plain sentence saying why. Nothing else in Zeus is affected.
16. The guard that stops a message to a session with an open approval stays as it was.

## How it works

- `server/src/t3/approvalClient.ts` speaks to T3: a pairing code becomes a token (`POST /oauth/token`), a token
  becomes a one-use ticket (`POST /api/auth/websocket-ticket/rpc`), and a ticket opens `GET /ws?orchestrationProtocol=2`.
  One short connection per tap; nothing stays open.
- `server/src/duet/approvals.ts` keeps the credential, reads a request, checks it, and answers it.
- `server/src/duet/approvalsRoute.ts` is the only caller of `answer`.
- `web/src/components/ApprovalAnswer.tsx` is the card's part, `ApprovalsPanel.tsx` the part in Settings.

T3's MCP connection, which Zeus uses for everything else, can't answer approvals and still can't.

## Limits worth knowing

- T3's `/ws` door is internal to T3. An update may change it. Zeus then says so and falls back.
- `orchestration:operate` is the narrowest scope T3 has for answering. It could also start or message sessions; Zeus
  uses it for `runtime-request.respond` only.
- A program that already runs as the user on this computer, with full access to its files, could use T3's own command
  line to do anything the user can. This feature doesn't change that. It makes sure Zeus never does it for a model.
- T3 doesn't record every option of a call. A Claude command that asks to run outside its sandbox looks here as it does
  in T3: the command alone.
- Edits asked for by Claude show only the file's name in T3 until they are made, so Zeus offers Deny and sends the user
  to T3 to allow them.
