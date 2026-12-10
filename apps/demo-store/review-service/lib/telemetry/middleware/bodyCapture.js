"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bodyCaptureMiddleware = void 0;
const api_1 = require("@opentelemetry/api");
const MAX_BODY_SIZE_BYTES = 64 * 1024; // 64 KB limit
const MAX_DEPTH = 8;
const MAX_NODES = 1000;
const SENSITIVE_KEY_RE = /password|passwd|pwd|token|secret|authorization|cookie|api[-_]?key|credit[-_]?card|ssn|cvv/i;
const SENSITIVE_STRING_KV_RE = /("(?:password|passwd|pwd|token|secret|authorization|cookie|api[-_]?key|credit[-_]?card|ssn|cvv)"\s*:\s*)"[^"]*"/gi;
const SENSITIVE_PLAIN_KV_RE = /\b(password|passwd|pwd|token|secret|authorization|cookie|api[-_]?key|credit[-_]?card|ssn|cvv)(\s*[=:]\s*)([^\s&;,]+)/gi;
function redactStringPayload(raw) {
    if (Buffer.byteLength(raw, 'utf8') <= MAX_BODY_SIZE_BYTES * 2) {
        const trimmed = raw.trimStart();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(raw);
                const sanitized = redactAndBound(parsed, 0, new WeakSet(), { nodes: 0 });
                const serialized = JSON.stringify(sanitized);
                if (serialized !== undefined) {
                    return truncateUtf8(serialized, MAX_BODY_SIZE_BYTES);
                }
            }
            catch {
                // Fall through to regex redaction
            }
        }
    }
    const redacted = raw
        .replace(SENSITIVE_STRING_KV_RE, '$1"**REDACTED**"')
        .replace(SENSITIVE_PLAIN_KV_RE, '$1$2**REDACTED**');
    return truncateUtf8(redacted, MAX_BODY_SIZE_BYTES);
}
function truncateUtf8(str, maxBytes) {
    if (Buffer.byteLength(str, 'utf8') <= maxBytes) {
        return str;
    }
    const sliced = str.length > maxBytes ? str.slice(0, maxBytes) : str;
    return Buffer.from(sliced, 'utf8').subarray(0, maxBytes).toString('utf8') + '... [TRUNCATED at 64KB]';
}
function redactAndBound(value, depth, seen, state) {
    if (value === null || value === undefined)
        return value;
    if (typeof value === 'bigint')
        return value.toString();
    if (typeof value !== 'object')
        return value;
    if (seen.has(value))
        return '[Circular]';
    if (depth >= MAX_DEPTH)
        return '[MaxDepth]';
    if (state.nodes >= MAX_NODES)
        return '[Truncated]';
    seen.add(value);
    if (Array.isArray(value)) {
        const out = [];
        for (let i = 0; i < value.length; i++) {
            if (state.nodes >= MAX_NODES) {
                out.push('[Truncated]');
                break;
            }
            state.nodes++;
            out.push(redactAndBound(value[i], depth + 1, seen, state));
        }
        return out;
    }
    const out = {};
    for (const [key, val] of Object.entries(value)) {
        if (state.nodes >= MAX_NODES) {
            out['__truncated__'] = true;
            break;
        }
        state.nodes++;
        if (SENSITIVE_KEY_RE.test(key)) {
            out[key] = '**REDACTED**';
        }
        else {
            out[key] = redactAndBound(val, depth + 1, seen, state);
        }
    }
    return out;
}
/**
 * Safely converts a payload into a string representation, redacts sensitive keys,
 * and truncates it to 64KB (measured in UTF-8 bytes).
 */
function serializeAndTruncate(payload) {
    if (payload === undefined || payload === null) {
        return undefined;
    }
    try {
        if (typeof payload === 'string') {
            return redactStringPayload(payload);
        }
        if (Buffer.isBuffer(payload)) {
            const sliced = payload.byteLength > MAX_BODY_SIZE_BYTES
                ? payload.subarray(0, MAX_BODY_SIZE_BYTES).toString('utf8')
                : payload.toString('utf8');
            const redacted = redactStringPayload(sliced);
            return payload.byteLength > MAX_BODY_SIZE_BYTES && !redacted.endsWith('... [TRUNCATED at 64KB]')
                ? redacted + '... [TRUNCATED at 64KB]'
                : redacted;
        }
        const sanitized = redactAndBound(payload, 0, new WeakSet(), { nodes: 0 });
        const strPayload = JSON.stringify(sanitized);
        if (strPayload === undefined) {
            return undefined;
        }
        return truncateUtf8(strPayload, MAX_BODY_SIZE_BYTES);
    }
    catch {
        return '[Unserializable Payload]';
    }
}
/**
 * Express middleware to capture req.body and res.send/res.json bodies
 * as custom OpenTelemetry span attributes with a strict 64KB truncation limit.
 */
const bodyCaptureMiddleware = (req, res, next) => {
    const span = api_1.trace.getActiveSpan();
    if (span && span.isRecording()) {
        const contentLengthHeader = req.headers['content-length'];
        const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
        if (Number.isFinite(contentLength) && contentLength > MAX_BODY_SIZE_BYTES) {
            span.setAttribute('custom.http.request.body', `[Payload too large (${contentLength} bytes > 64KB)]`);
        }
        else if (req.body) {
            const capturedReqBody = serializeAndTruncate(req.body);
            if (capturedReqBody !== undefined) {
                span.setAttribute('custom.http.request.body', capturedReqBody);
            }
        }
        let responseCaptured = false;
        const originalJson = res.json.bind(res);
        res.json = function (body) {
            if (!responseCaptured && span.isRecording()) {
                const capturedResBody = serializeAndTruncate(body);
                if (capturedResBody !== undefined) {
                    span.setAttribute('custom.http.response.body', capturedResBody);
                    responseCaptured = true;
                }
            }
            return originalJson(body);
        };
        const originalSend = res.send.bind(res);
        res.send = function (body) {
            if (!responseCaptured && span.isRecording()) {
                const capturedResBody = serializeAndTruncate(body);
                if (capturedResBody !== undefined) {
                    span.setAttribute('custom.http.response.body', capturedResBody);
                    responseCaptured = true;
                }
            }
            return originalSend(body);
        };
    }
    next();
};
exports.bodyCaptureMiddleware = bodyCaptureMiddleware;
//# sourceMappingURL=bodyCapture.js.map