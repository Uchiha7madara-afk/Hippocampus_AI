import React from 'react';
import ReactMarkdown from 'react-markdown';
import {
  SAFE_MARKDOWN_DISALLOWED_ELEMENTS,
  sanitizeMarkdownUrl,
} from '../lib/markdown-safety.ts';

interface SafeMarkdownProps {
  children: string;
}

/**
 * Hardened Markdown renderer shared across every UI surface
 * (Playground, Query Logs, Slack Simulator).
 *
 * - Completely disables remote/inline `<img>`, `<iframe>`, `<script>`, etc.
 *   (`disallowedElements` + `unwrapDisallowed={false}` + `img: () => null`).
 * - Strictly validates all link URLs (`http:`, `https:`, `mailto:`, `#anchor` only)
 *   and renders blocked/unsafe schemes (`javascript:`, `data:`, `file:`, `//...`)
 *   as inert plain text with zero clickable `href`.
 */
export function SafeMarkdown({ children }: SafeMarkdownProps) {
  return (
    <ReactMarkdown
      disallowedElements={[...SAFE_MARKDOWN_DISALLOWED_ELEMENTS]}
      unwrapDisallowed={false}
      urlTransform={(url) => sanitizeMarkdownUrl(url) ?? ''}
      components={{
        img: () => null,
        a: ({ href, children: linkChildren }) => {
          const safeHref = sanitizeMarkdownUrl(href);
          if (!safeHref) {
            return (
              <span className="text-slate-400 underline decoration-dotted">
                {linkChildren} [unsafe link blocked]
              </span>
            );
          }
          return (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="text-emerald-400 underline hover:text-emerald-300"
            >
              {linkChildren}
            </a>
          );
        },
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
