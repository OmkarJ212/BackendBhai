const SENSITIVE_HEADERS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token'
];
const CAPTURED_HEADERS = new Set(['custom.http.request.headers', 'custom.http.response.headers']);
const SENSITIVE_BODY_FIELDS = ['password', 'token', 'secret', 'credit_card', 'ssn'];
const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'api_key',
  'apikey',
  'password',
  'passwd',
  'secret',
  'auth',
  'key',
  'access_token',
  'refresh_token'
]);
const SENSITIVE_KV_REGEX =
  /\b(password|passwd|token|secret|credit_card|creditcard|ssn|api_key|apikey|auth_token|access_token|refresh_token)(\s*[=:]\s*)([^\s&;,]+)/gi;
const URL_ATTRIBUTES = new Set(['url.full', 'http.url', 'url.path', 'http.target', 'url.query']);

function redactTextBody(text: string): string {
  return text.replace(SENSITIVE_KV_REGEX, '$1$2***');
}

export function redactUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    let changed = false;
    for (const param of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_PARAMS.has(param.toLowerCase())) {
        parsed.searchParams.set(param, '***');
        changed = true;
      }
    }
    if (!changed) return rawUrl;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl)) {
      return parsed.toString();
    }
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return rawUrl.replace(
      /([?&](?:token|api_key|apikey|password|passwd|secret|auth|key|access_token|refresh_token)=)[^&#\s]*/gi,
      '$1***'
    );
  }
}

function redactRecursive(obj: any): any {
  if (Array.isArray(obj)) {
    return obj.map(item => redactRecursive(item));
  } else if (obj !== null && typeof obj === 'object') {
    const redacted: any = {};
    for (const key of Object.keys(obj)) {
      if (SENSITIVE_BODY_FIELDS.some(f => key.toLowerCase().includes(f))) {
        redacted[key] = '***';
      } else {
        redacted[key] = redactRecursive(obj[key]);
      }
    }
    return redacted;
  }
  return obj;
}

export function redactSpanAttributes(attributes: Record<string, any>): Record<string, any> {
  if (!attributes) return {};
  const redacted = { ...attributes };
  for (const key of Object.keys(redacted)) {
    if (CAPTURED_HEADERS.has(key)) {
      redacted[key] = JSON.stringify(redactHeaders(redacted[key]));
      continue;
    }
    if (SENSITIVE_HEADERS.some(h => key.toLowerCase().includes(h))) {
      redacted[key] = '**REDACTED**';
    }
    if (URL_ATTRIBUTES.has(key) && typeof redacted[key] === 'string') {
      redacted[key] = redactUrl(redacted[key]);
    }
    if (key.includes('body') && typeof redacted[key] === 'string') {
      redacted[key] = redactBody(redacted[key]);
    }
  }
  return redacted;
}

export function redactHeaders(headers: unknown): Record<string, any> {
  if (typeof headers === 'string') {
    try { headers = JSON.parse(headers); } catch { return {}; }
  }
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {};
  const redacted: Record<string, any> = { ...headers };
  for (const key of Object.keys(redacted)) {
    if (SENSITIVE_HEADERS.some(h => key.toLowerCase().includes(h))) {
      redacted[key] = '**REDACTED**';
    }
  }
  return redacted;
}

export function redactBody(bodyStr: string | undefined | null): string | undefined | null {
  if (!bodyStr) return bodyStr;
  try {
    const body = JSON.parse(bodyStr);
    return JSON.stringify(redactRecursive(body));
  } catch {
    return redactTextBody(bodyStr);
  }
}
