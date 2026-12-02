/**
 * Reading playwright-cli's request output, and keeping secrets and personal data out of the
 * evidence.
 */

/** A request slower than this counts as slow in the evidence. */
export const SLOW_REQUEST_MS = 3_000;

/**
 * Parses `playwright-cli requests` output: lines such as
 * "525. [POST] https://app.test/uploads => [422] Unprocessable".
 *
 * @param {string} output
 * @returns {{ n: number, method: string, url: string, status: number | null }[]}
 */
export function parseRequestList(output) {
    const requests = [];
    for (const line of output.split('\n')) {
        const match = /^\s*(\d+)\.\s+\[([A-Z]+)\]\s+(\S+)(?:\s+=>\s+\[([^\]]*)\])?/.exec(line);
        if (match) {
            const status = Number.parseInt(match[4] ?? '', 10);
            requests.push({ n: Number(match[1]), method: match[2], url: match[3], status: Number.isNaN(status) ? null : status });
        }
    }
    return requests;
}

/**
 * Reads the duration from `playwright-cli request <n>` output ("duration:  245ms" or "1.2s").
 *
 * @param {string} output
 * @returns {number | null} milliseconds
 */
export function parseDuration(output) {
    const match = /duration:\s*([\d.]+)\s*(ms|s)\b/i.exec(output);
    if (!match) {
        return null;
    }
    return Math.round(Number(match[1]) * (match[2].toLowerCase() === 's' ? 1000 : 1));
}

/**
 * @param {string} url
 * @param {string[]} ignored parts of URLs that belong to development tooling
 * @returns {boolean}
 */
export function isIgnoredRequest(url, ignored) {
    return ignored.some((part) => url.includes(part));
}

/**
 * Replaces tokens, passwords, cookies, session ids, email addresses and phone numbers with
 * [redacted], in JSON, form or query text and in headers.
 *
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
    const secretKey = '(?:[\\w-]*(?:token|password|passwd|secret|cookie|session|authorization|api[_-]?key|csrf|xsrf|signature|otp|pin)[\\w-]*)';
    return (
        String(text)
            // "key": "value" in JSON
            .replace(new RegExp(`("${secretKey}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'), '$1"[redacted]"')
            // key=value in query strings and form bodies
            .replace(new RegExp(`(\\b${secretKey}=)[^&\\s"']+`, 'gi'), '$1[redacted]')
            // Header lines such as "cookie: …" or "authorization: Bearer …"
            .replace(/^(\s*(?:set-)?cookie|\s*authorization|\s*x-[\w-]*(?:token|csrf|xsrf)[\w-]*)\s*:.*$/gim, '$1: [redacted]')
            .replace(/\bBearer\s+[\w.~+/-]+=*/g, 'Bearer [redacted]')
            .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[redacted email]')
            .replace(/(?<![\w-])\+?\d[\d ()-]{8,}\d(?![\w-])/g, (match) => (/\d{4}-\d{2}-\d{2}/.test(match) ? match : '[redacted phone]'))
    );
}

/**
 * A short, redacted excerpt of a response body for the evidence.
 *
 * @param {string} body
 * @param {number} [length]
 * @returns {string | null}
 */
export function excerpt(body, length = 300) {
    const text = redact(String(body ?? '').trim()).replace(/\s+/g, ' ');
    if (text === '') {
        return null;
    }
    return text.length > length ? `${text.slice(0, length)}…` : text;
}
