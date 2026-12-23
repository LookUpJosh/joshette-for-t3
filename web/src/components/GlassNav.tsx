import { Laptop, ListTodo } from "lucide-react";
import type { ReactNode } from "react";

export type NavTab = "chat" | "tasks" | "cards";

const ChatIcon = () => (
  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="currentColor" aria-hidden="true">
    <path d="M12 3.2a8.8 8.8 0 1 1-3.9 16.7L4.4 21a1 1 0 0 1-1.2-1.3l1.1-3.6A8.8 8.8 0 0 1 12 3.2Z" />
  </svg>
);
const ChatOutline = () => (
  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3.8a8.2 8.2 0 1 1-3.8 15.5l-3.9 1.2 1.2-3.9A8.2 8.2 0 0 1 12 3.8Z" />
  </svg>
);
const CardsIcon = () => (
  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.2" y="7.2" width="9.6" height="13" rx="2" transform="rotate(-6 8 13.7)" />
    <path d="m11.4 5.2.2-1.2a1.8 1.8 0 0 1 2.1-1.4l6 1a1.8 1.8 0 0 1 1.5 2.1l-1.6 9.6a1.8 1.8 0 0 1-2.1 1.5l-2.4-.4" />
  </svg>
);

/** Phone navigation: a glass pill of tabs and a separate button for the computer's sessions. */
export function GlassNav({ tab, needsYou, computerOpen, onSelect, onComputer }: {
  tab: NavTab;
  needsYou: boolean;
  computerOpen: boolean;
  onSelect: (tab: NavTab) => void;
  onComputer: () => void;
}) {
  const item = (id: NavTab, label: string, icon: ReactNode, badge = false) => (
    <button
      type="button"
      onClick={() => onSelect(id)}
      aria-label={badge ? `${label}, needs your input` : label}
      aria-current={tab === id ? "page" : undefined}
      className="relative flex h-full flex-1 items-center justify-center rounded-full transition-colors duration-200"
      style={{
        background: tab === id ? "var(--nav-active)" : "transparent",
        color: tab === id ? "var(--text-primary)" : "var(--text-secondary)",
      }}
    >
      <span className="relative">
        {icon}
        {badge && <span className="absolute -top-1.5 -right-1.5 h-2 w-2 rounded-full" style={{ background: "var(--alert)" }} />}
      </span>
    </button>
  );
  return (
    <nav
      aria-label="Main"
      className="duet-nav pointer-events-none absolute inset-x-0 z-20 flex gap-2 px-4 lg:hidden"
      style={{ bottom: "var(--nav-bottom)" }}
    >
      <div className="duet-glass-flat pointer-events-auto flex h-[60px] flex-1 rounded-full p-[5px]">
        {item("chat", "Chat", tab === "chat" ? <ChatIcon /> : <ChatOutline />)}
        {item("tasks", "Tasks", <ListTodo className="h-6 w-6" strokeWidth={1.8} />, needsYou)}
        {item("cards", "Make", <CardsIcon />)}
      </div>
      <button
        type="button"
        onClick={onComputer}
        aria-label="Sessions on your computer"
        aria-expanded={computerOpen}
        className="duet-glass-flat pointer-events-auto flex h-[60px] w-[60px] shrink-0 items-center justify-center rounded-full transition active:scale-95"
        style={{ color: "var(--text-secondary)" }}
      >
        <Laptop className="h-6 w-6" strokeWidth={1.7} />
      </button>
    </nav>
  );
}
