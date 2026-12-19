/**
 * Safe API response parsing and friendly error formatting helpers.
 * Prevents raw HTML (502/503 cold-start waking pages), JSON parse SyntaxErrors,
 * or internal stack traces from surfacing in the UI.
 */

export async function safeReadJson<T = Record<string, unknown>>(
  res: Response
): Promise<{ data: T | null; isJson: boolean }> {
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text().catch(() => '');
  if (!text.trim()) {
    return { data: null, isJson: false };
  }
  const looksJson =
    contentType.includes('application/json') ||
    text.trim().startsWith('{') ||
    text.trim().startsWith('[');
  if (!looksJson) {
    return { data: null, isJson: false };
  }
  try {
    return { data: JSON.parse(text) as T, isJson: true };
  } catch {
    return { data: null, isJson: false };
  }
}

export function friendlyStatusMessage(
  status: number,
  serverMessage?: string | null,
  fallback = 'Something went wrong. Please try again in a moment.'
): string {
  const cleaned =
    typeof serverMessage === 'string' && serverMessage.trim().length > 0
      ? serverMessage.trim()
      : '';

  // Never surface raw HTML or stack traces.
  const isRawNoise =
    cleaned.startsWith('<') ||
    cleaned.includes('<!DOCTYPE') ||
    cleaned.includes('\n    at ') ||
    cleaned.includes('SyntaxError:');

  if (status === 401) {
    return 'Please sign in with Google to access your workspace.';
  }
  if (status === 403) {
    return !isRawNoise && cleaned
      ? cleaned
      : 'Your current account role does not have permission for this action.';
  }
  if (status === 429) {
    return !isRawNoise && cleaned
      ? cleaned
      : 'Rate limit reached. Please wait a few seconds before trying again.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return 'The workspace API is waking up or temporarily busy. Please retry in a few seconds.';
  }
  if (status >= 500) {
    return 'The server encountered a temporary issue while processing your request. Please retry shortly.';
  }
  if (!isRawNoise && cleaned) {
    return cleaned;
  }
  return fallback;
}

export function friendlyNetworkError(
  error: unknown,
  fallback = 'Unable to reach the workspace API right now. If the service is waking up, please retry in a few seconds.'
): string {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return 'The request timed out while the workspace API was responding. Please try again.';
  }
  if (error instanceof SyntaxError) {
    return 'The workspace API is waking up or returned an unexpected response. Please retry in a few seconds.';
  }
  if (error instanceof TypeError) {
    return fallback;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    const msg = error.message.trim();
    if (
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('Unexpected token') ||
      msg.includes('<!DOCTYPE')
    ) {
      return fallback;
    }
    return msg;
  }
  return fallback;
}
