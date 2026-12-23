import React from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import type { ThemePreference } from "../theme";

interface Props {
  value: ThemePreference;
  onChange: (next: ThemePreference) => void;
  compact?: boolean;
}

const OPTIONS: Array<{
  id: ThemePreference;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

export const AppearanceControl: React.FC<Props> = ({ value, onChange, compact = false }) => {
  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      className={`inline-grid grid-cols-3 rounded-xl border p-0.5 ${compact ? "w-full" : ""}`}
      style={{
        background: "var(--bg-subtle)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.id)}
            className={`flex items-center justify-center gap-1.5 rounded-[10px] font-medium transition ${
              compact ? "px-2 py-1.5 text-[11.5px]" : "px-2.5 py-1.5 text-xs"
            }`}
            style={{
              background: active ? "var(--bg-elevated)" : "transparent",
              color: active ? "var(--text-primary)" : "var(--text-muted)",
              boxShadow: active ? "0 1px 3px rgba(0, 0, 0, 0.14)" : "none",
            }}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
};
