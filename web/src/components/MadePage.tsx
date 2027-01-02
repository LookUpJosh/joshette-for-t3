import React, { useEffect, useRef, type ComponentProps } from "react";

type PageHost = Window & { webkit?: { messageHandlers?: { zeusPage?: { postMessage(html: string): void } } } };

type Props = ComponentProps<"iframe"> & {
  srcDoc: string;
  current: boolean;
  autoOpen?: boolean;
  openedInSheet?: { current: boolean };
};

// The sheet survives switching to history or edit. In Make, an explicit
// return to Preview should instead open the latest unsaved draft.
export function MadePage({ current, autoOpen = true, openedInSheet, ...props }: Props) {
  const host = (window as PageHost).webkit?.messageHandlers?.zeusPage;
  const local = useRef(false);
  const opened = openedInSheet ?? local;
  useEffect(() => {
    if (!host || !current || !autoOpen || opened.current) return;
    opened.current = true;
    host.postMessage(props.srcDoc);
  }, [host, current, autoOpen, opened, props.srcDoc]);

  if (!host) return <iframe {...props} />;
  if (!current) return <p role="status">Waiting for the latest page…</p>;
  return (
    <button type="button" className="my-4 min-h-12 w-full rounded-xl bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
      onClick={() => host.postMessage(props.srcDoc)}>
      Open live page
    </button>
  );
}
