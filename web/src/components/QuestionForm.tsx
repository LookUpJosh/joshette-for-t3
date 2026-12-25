import { useKept } from "../drafts";
import React, { useRef, useState } from "react";
import type { T3PendingQuestion } from "../../../server/src/types";

const NONE: Record<string, string> = {};
/** An answer typed into a question that is not sent, also after the question was answered elsewhere. */
export const useTypedAnswer = (id: string) => useKept<Record<string, string>>(`answer:${id}`, NONE);

export function QuestionForm({ id, questions, onSend }: {
  /** Of the question, to keep what is typed. */
  id: string;
  questions: T3PendingQuestion[];
  onSend: (answers: Record<string, unknown>) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [text, setText] = useTypedAnswer(id);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const locked = useRef(false);
  const answers: Record<string, unknown> = Object.create(null);
  let complete = true;
  for (const q of questions) {
    const free = Object.hasOwn(text, q.id) ? text[q.id].trim() : "";
    const values = [...(Object.hasOwn(selected, q.id) ? selected[q.id] : []), ...(free ? [free] : [])];
    if (values.length) answers[q.id] = q.multiSelect ? values : values[0];
    else if (q.required !== false) complete = false;
  }
  if (sent) return <p role="status">Answer sent.</p>;
  if (!questions.length) return <p>Waiting for T3 to load this request.</p>;
  return (
    <form className="mt-3 space-y-4 text-sm [overflow-wrap:anywhere]" onSubmit={async e => {
      e.preventDefault();
      if (locked.current || !complete || !Object.keys(answers).length) return;
      locked.current = true;
      setBusy(true);
      setError("");
      try {
        await onSend(answers);
        setSelected({});
        setText(NONE);
        setSent(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not send this answer.");
        locked.current = false;
      } finally { setBusy(false); }
    }}>
      {questions.map((q, i) => {
        const picks = Object.hasOwn(selected, q.id) ? selected[q.id] : [];
        return (
          <fieldset key={q.id} disabled={busy} className="min-w-0 space-y-2">
            <legend className="mb-1 whitespace-pre-wrap [overflow-wrap:anywhere] font-medium">
              {i + 1}. {q.header && q.header !== q.question ? q.header + " / " : ""}{q.question}
              {q.required === false && " (optional)"}
            </legend>
            {q.multiSelect && <p className="text-xs">Select all that apply</p>}
            {q.options?.map(opt => {
              const value = opt.value ?? opt.label;
              const chosen = picks.includes(value);
              return (
                <button key={value} type="button" aria-pressed={chosen}
                  className="block w-full rounded-lg border px-3 py-2 text-left text-sm"
                  style={{ background: chosen ? "var(--accent-soft)" : "var(--bg-surface)",
                    borderColor: chosen ? "var(--accent)" : "var(--border-subtle)" }}
                  onClick={() => {
                    const next = chosen ? picks.filter(v => v !== value) : q.multiSelect ? [...picks, value] : [value];
                    setSelected(prev => ({ ...prev, [q.id]: next }));
                    if (!q.multiSelect) setText(prev => ({ ...prev, [q.id]: "" }));
                  }}>
                  {chosen ? "Selected / " : ""}{opt.label}
                  {opt.description && <span className="block text-xs opacity-80">{opt.description}</span>}
                </button>
              );
            })}
            {q.allowCustomAnswer !== false && (
              <textarea rows={2} autoComplete="off" aria-label={q.question}
                value={Object.hasOwn(text, q.id) ? text[q.id] : ""}
                placeholder={q.options?.length ? "Custom answer" : "Your answer"}
                className="w-full rounded-lg border bg-transparent p-2 text-base sm:text-sm"
                onChange={e => {
                  const value = e.target.value;
                  setText(prev => ({ ...prev, [q.id]: value }));
                  if (!q.multiSelect) setSelected(prev => ({ ...prev, [q.id]: [] }));
                }} />
            )}
          </fieldset>
        );
      })}
      {error && <p role="alert" style={{ color: "var(--err)" }}>{error}</p>}
      <button type="submit" disabled={busy || !complete || !Object.keys(answers).length}
        className="rounded-lg bg-[var(--accent)] px-4 py-2 text-white disabled:opacity-50">
        {busy ? "Sending..." : "Send answer to T3"}
      </button>
    </form>
  );
}
