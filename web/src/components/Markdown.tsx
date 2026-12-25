import React, { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const PLUGINS = [remarkGfm];

/**
 * A message's text. Reading Markdown is the slowest part of drawing the chat, and the chat is drawn again with every key
 * typed and every change, so text that is the same is not read again. `components` must be one fixed object.
 */
export const Markdown = memo<{ children: string; components: Components }>(({ children, components }) => (
  <ReactMarkdown remarkPlugins={PLUGINS} components={components}>{children}</ReactMarkdown>
));
