/**
 * Shared Google Workspace OAuth scopes used by both the browser Firebase Auth
 * provider and server-side connector metadata responses.
 * Kept in a runtime-agnostic module so the Express server never imports the
 * browser Firebase SDK or bare JSON config files under Node 22 native ESM.
 */
export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
] as const;

export const GOOGLE_DRIVE_TOKEN_ENDPOINTS: ReadonlySet<string> = new Set([
  '/api/connectors/gdrive/files',
  '/api/connectors/gdrive/import',
]);

const RELATIVE_URL_PARSE_BASE = 'https://hippocampus.local';

/**
 * Mission 001.8.5 (F-03): Strictly scopes browser `X-Google-Access-Token`
 * transmission to same-origin Google Drive connector endpoints only.
 * Rejects unrelated `/api/*` routes, traversal segments, protocol-relative URLs,
 * and cross-origin URLs.
 */
export function isGoogleDriveConnectorEndpoint(
  rawUrl: string,
  currentOrigin?: string
): boolean {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return false;
  }

  try {
    const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
    const baseOrigin = currentOrigin || RELATIVE_URL_PARSE_BASE;
    const parsed = isAbsolute
      ? new URL(trimmed)
      : new URL(trimmed, baseOrigin);

    if (isAbsolute) {
      if (!currentOrigin || parsed.origin !== currentOrigin) {
        return false;
      }
    }

    // Reject encoded traversal sequences before checking normalized pathname
    if (/(?:^|\/)\.\.(?:\/|$)|%2e%2e|%2f|%5c/i.test(trimmed)) {
      return false;
    }

    return GOOGLE_DRIVE_TOKEN_ENDPOINTS.has(parsed.pathname);
  } catch {
    return false;
  }
}

export function applyScopedGoogleAccessTokenHeader(
  rawUrl: string,
  headers: Headers,
  googleAccessToken: string | null | undefined,
  currentOrigin?: string
): Headers {
  if (
    googleAccessToken &&
    isGoogleDriveConnectorEndpoint(rawUrl, currentOrigin) &&
    !headers.has('x-google-access-token')
  ) {
    headers.set('x-google-access-token', googleAccessToken);
  }
  return headers;
}
