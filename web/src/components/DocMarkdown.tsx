import React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { tableComponents } from "./MarkdownTable";

/**
 * A Markdown document as formatted text. Raw HTML inside it is shown as plain text and never runs: no plugin turns
 * it into elements, and react-markdown drops `javascript:` links and the like by itself.
 */
const components: Components = {
  ...tableComponents,
  // A link react-markdown refused (javascript: and the like) is left as plain words.
  a: ({ node: _node, href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  img: ({ node: _node, src, alt }) => <img src={src} alt={alt ?? ""} loading="lazy" decoding="async" />,
};

export const DocMarkdown: React.FC<{ text: string }> = ({ text }) => (
  <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
);
