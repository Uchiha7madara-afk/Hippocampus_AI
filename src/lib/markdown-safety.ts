/**
 * Shared Markdown & Untrusted Retrieval Content Safety Helpers (Mission 001.8 Phase B + 001.8.1)
 *
 * Security notes:
 * - Disables remote images consistently across every rendering surface (preventing
 *   Markdown image tracking pixels / exfiltration URLs).
 * - Blocks unsafe link protocols (`javascript:`, `data:`, `vbscript:`, `file:`,
 *   protocol-relative `//`, and control-character obfuscated schemes).
 * - Uses CommonMark AST parsing (`mdast-util-from-markdown`) and serialization
 *   (`mdast-util-to-markdown`) rather than fragile flat regexes so nested parentheses,
 *   nested brackets, reference-style definitions, angle-bracket URLs, autolinks,
 *   HTML-entity-encoded schemes, and raw HTML blocks are structurally neutralized.
 * - Escaping/sanitization is defense-in-depth for rendering and prompt framing ONLY;
 *   it does NOT replace server-side RBAC, confirmation tokens, or CSP enforcement.
 */

import { fromMarkdown } from 'mdast-util-from-markdown';
import { toMarkdown, type Handlers } from 'mdast-util-to-markdown';
import type { Nodes, PhrasingContent, Root, RootContent } from 'mdast';

export const SAFE_MARKDOWN_DISALLOWED_ELEMENTS = [
  'img',
  'iframe',
  'script',
  'style',
  'object',
  'embed',
  'form',
  'input',
  'svg',
  'math',
] as const;

const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

interface SafePlaceholderNode {
  type: 'safePlaceholder';
  value: string;
}

type SanitizedMdastNode = Nodes | SafePlaceholderNode;

/**
 * Strictly validates a URL destined for a Markdown hyperlink (`<a href>`).
 * Returns the normalized safe URL or `null` if the URL must be blocked.
 */
export function sanitizeMarkdownUrl(
  rawUrl: string | null | undefined
): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }

  // Reject embedded ASCII control characters (e.g., java\tscript:, \r\n obfuscation)
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  // Allow safe in-page fragment anchors only (no protocol or path traversal)
  if (trimmed.startsWith('#')) {
    return /^#[a-zA-Z0-9._-]+$/.test(trimmed) ? trimmed : null;
  }

  // Explicitly reject protocol-relative URLs (//evil.example)
  if (trimmed.startsWith('//')) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.hostname
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Escapes untrusted inline text (such as tool confirmation summaries or user-supplied
 * reasons) so it renders strictly as plain readable text inside Markdown and cannot
 * inject links, images, headings, blockquotes, or raw HTML.
 */
export function formatSafeInlineTextForMarkdown(
  text: string,
  maxLength = 500
): string {
  const collapsed = text
    .replace(/<\/?untrusted_(?:knowledge_chunk|retrieval_json)[^>]*>/gi, '')
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);

  if (!collapsed) {
    return '';
  }

  return collapsed.replace(/([\\`*_{}[\]()#+\-!<>|])/g, '\\$1');
}

/**
 * Escapes untrusted document titles so they render strictly as plain readable text
 * inside Markdown headings/bold spans and can never break out into Markdown links,
 * images, headings, HTML tags, or prompt delimiters.
 */
export function formatSafeTitleForMarkdown(title: string): string {
  const escaped = formatSafeInlineTextForMarkdown(title, 160);
  return escaped || 'Untitled Document';
}

function sanitizePlaceholderAlt(rawAlt: string | null | undefined): string {
  if (!rawAlt) return '';
  return rawAlt
    .replace(/[\r\n\u0000-\u001f\u007f[\]()<>\\`*_!]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function collectDefinitions(
  node: Nodes,
  definitions: Map<string, string>
): void {
  if (node.type === 'definition') {
    const key = node.identifier.trim().toLowerCase();
    if (key && !definitions.has(key)) {
      definitions.set(key, node.url);
    }
    return;
  }
  if ('children' in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      collectDefinitions(child, definitions);
    }
  }
}

function extractPlainText(nodes: SanitizedMdastNode[]): string {
  let out = '';
  for (const node of nodes) {
    if ('value' in node && typeof node.value === 'string') {
      out += node.value;
    } else if ('children' in node && Array.isArray(node.children)) {
      out += extractPlainText(node.children as SanitizedMdastNode[]);
    }
  }
  return out;
}

function sanitizeAstNodes(
  nodes: Nodes[],
  definitions: Map<string, string>
): SanitizedMdastNode[] {
  const result: SanitizedMdastNode[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case 'definition':
        // All linkReference nodes are resolved/validated inline; drop definitions completely
        // so unsafe `[ref]: javascript:...` or entity-obfuscated definitions never survive.
        break;

      case 'image':
      case 'imageReference': {
        const cleanAlt = sanitizePlaceholderAlt(node.alt);
        result.push({
          type: 'safePlaceholder',
          value: cleanAlt ? `[Image omitted: ${cleanAlt}]` : '[Image omitted]',
        });
        break;
      }

      case 'html': {
        const stripped = node.value
          .replace(/<\/?untrusted_(?:knowledge_chunk|retrieval_json)[^>]*>/gi, '')
          .trim();
        if (stripped) {
          result.push({
            type: 'safePlaceholder',
            value: '[html tag stripped]',
          });
        }
        break;
      }

      case 'link': {
        const sanitizedChildren = sanitizeAstNodes(
          node.children as Nodes[],
          definitions
        ) as PhrasingContent[];
        const safeUrl = sanitizeMarkdownUrl(node.url);
        if (safeUrl) {
          result.push({
            type: 'link',
            url: safeUrl,
            title: null,
            children: sanitizedChildren,
          });
        } else {
          const labelText = extractPlainText(
            sanitizedChildren as SanitizedMdastNode[]
          ).trim();
          const isAutolinkEcho =
            labelText.toLowerCase() === node.url.trim().toLowerCase();
          if (isAutolinkEcho || !labelText) {
            result.push({
              type: 'text',
              value: '(unsafe link blocked)',
            });
          } else {
            result.push(...sanitizedChildren, {
              type: 'text',
              value: ' (unsafe link blocked)',
            });
          }
        }
        break;
      }

      case 'linkReference': {
        const sanitizedChildren = sanitizeAstNodes(
          node.children as Nodes[],
          definitions
        ) as PhrasingContent[];
        const key = node.identifier.trim().toLowerCase();
        const defUrl = definitions.get(key);
        if (defUrl !== undefined) {
          const safeUrl = sanitizeMarkdownUrl(defUrl);
          if (safeUrl) {
            result.push({
              type: 'link',
              url: safeUrl,
              title: null,
              children: sanitizedChildren,
            });
          } else {
            result.push(...sanitizedChildren, {
              type: 'text',
              value: ' (unsafe link blocked)',
            });
          }
        } else {
          result.push(...sanitizedChildren);
        }
        break;
      }

      case 'code':
      case 'inlineCode':
      case 'text': {
        const cleanVal = node.value
          .replace(/<\/?untrusted_(?:knowledge_chunk|retrieval_json)[^>]*>/gi, '')
          .replace(/\u0000/g, '');
        result.push({
          ...node,
          value: cleanVal,
        });
        break;
      }

      default: {
        if ('children' in node && Array.isArray(node.children)) {
          const nextChildren = sanitizeAstNodes(
            node.children as Nodes[],
            definitions
          );
          result.push({
            ...node,
            children: nextChildren as never,
          });
        } else {
          result.push(node);
        }
        break;
      }
    }
  }

  return result;
}

const SAFE_PLACEHOLDER_HANDLERS = {
  safePlaceholder(node: SafePlaceholderNode): string {
    return node.value;
  },
} as unknown as Partial<Handlers>;

/**
 * Structurally parses and re-serializes untrusted retrieved document content into safe
 * Markdown before embedding it into the deterministic fallback response (or Slack output).
 *
 * Uses CommonMark AST parsing (`mdast-util-from-markdown`) and canonical serialization
 * (`mdast-util-to-markdown`) to eliminate regex bypasses (nested parentheses/brackets,
 * HTML-entity-encoded schemes, multi-line reference link definitions, angle-bracket URLs,
 * and raw HTML blocks).
 */
export function formatUntrustedExcerptForMarkdown(content: string): string {
  const preCleaned = content
    .replace(/<\/?untrusted_(?:knowledge_chunk|retrieval_json)[^>]*>/gi, '')
    .replace(/\u0000/g, '');

  const ast = fromMarkdown(preCleaned);
  const definitions = new Map<string, string>();
  collectDefinitions(ast, definitions);

  const sanitizedRoot: Root = {
    type: 'root',
    children: sanitizeAstNodes(
      ast.children as Nodes[],
      definitions
    ) as RootContent[],
  };

  return toMarkdown(sanitizedRoot, {
    bullet: '-',
    fences: true,
    listItemIndent: 'one',
    handlers: SAFE_PLACEHOLDER_HANDLERS,
  }).trim();
}

/**
 * Mission 001.8.7 (F-05): Serializes tool output JSON into a CommonMark code fence
 * guaranteed to be longer than any contiguous backtick run in the serialized JSON,
 * preventing code-fence breakout attacks in deterministic fallback responses.
 */
export function formatSafeJsonCodeFence(value: unknown): string {
  const serialized = (JSON.stringify(value ?? {}, null, 2) ?? '{}')
    .replace(/<\/?untrusted_[a-z0-9_]+[^>]*>/gi, '')
    .replace(/\u0000/g, '');

  let maxBacktickRun = 0;
  for (const match of serialized.matchAll(/`+/g)) {
    if (match[0].length > maxBacktickRun) {
      maxBacktickRun = match[0].length;
    }
  }
  const fence = '`'.repeat(Math.max(3, maxBacktickRun + 1));
  return `${fence}json\n${serialized}\n${fence}`;
}

/**
 * Mission 001.8.7 (F-05): Strictly sanitizes Slack channel identifiers before
 * interpolating into Markdown welcome messages so hostile channel strings cannot
 * inject links, images, HTML, or formatting control sequences.
 */
export function sanitizeSlackChannelName(raw?: string | null): string {
  if (typeof raw !== 'string') {
    return '#eng-onboarding';
  }
  const cleaned = raw
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^A-Za-z0-9#._\-\s]/g, '')
    .replace(/\s+/g, '-')
    .trim()
    .slice(0, 64);

  if (!cleaned || !/[A-Za-z0-9]/.test(cleaned)) {
    return '#eng-onboarding';
  }
  return cleaned;
}

/**
 * Mission 001.8.5 (F-05): Server-side CommonMark AST sanitization applied to
 * live Gemini-generated and deterministic fallback responses before returning via
 * `/api/chat`, caching in `semantic_cache`, persisting in `query_logs`, or
 * replying via Slack. Strips remote images, raw HTML, reference definitions, and
 * unsafe link schemes while preserving headings, lists, code blocks, inline code,
 * and safe links.
 */
export function sanitizeGeneratedMarkdown(markdown: string): string {
  return formatUntrustedExcerptForMarkdown(markdown);
}
