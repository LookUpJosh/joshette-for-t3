import React from "react";
import { api } from "../api";
import { reportFault } from "../crashReport";

/** When drawing the app fails, this shows in place of an empty page. */
export class Broken extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    reportFault(api.voiceEvent, "web-crash", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex h-full min-h-screen flex-col items-center justify-center gap-4 p-8 text-center" style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}>
        <p className="text-[15px]">Zeus could not show this screen. What you typed is kept.</p>
        <button type="button" onClick={() => window.location.reload()} className="min-h-11 rounded-full px-5 text-[14px] font-semibold" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>Open Zeus again</button>
      </div>
    );
  }
}
