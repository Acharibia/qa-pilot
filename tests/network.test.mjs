import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { excerpt, isIgnoredRequest, parseDuration, parseRequestList, redact } from '../scripts/lib/network.mjs';
import { DEFAULT_IGNORED_REQUESTS } from '../scripts/lib/profile.mjs';

describe('reading playwright-cli request output', () => {
    it('lists requests with their status, including ones that got no response', () => {
        const output = [
            '### Result',
            '524. [POST] https://league.test/_boost/browser-logs => [200] ',
            '525. [POST] https://league.test/app/uploads/document => [422] Unprocessable Content',
            '526. [GET] https://league.test/api/history => [FAILED] net::ERR_ABORTED',
            '### Paused',
        ].join('\n');

        assert.deepEqual(parseRequestList(output), [
            { n: 524, method: 'POST', url: 'https://league.test/_boost/browser-logs', status: 200 },
            { n: 525, method: 'POST', url: 'https://league.test/app/uploads/document', status: 422 },
            { n: 526, method: 'GET', url: 'https://league.test/api/history', status: null },
        ]);
    });

    it('reads durations in milliseconds or seconds', () => {
        assert.equal(parseDuration('    status:    [422]\n    duration:  245ms\n'), 245);
        assert.equal(parseDuration('duration: 3.5s'), 3500);
        assert.equal(parseDuration('no timing here'), null);
    });

    it('leaves development tooling out', () => {
        assert.equal(isIgnoredRequest('https://league.test/_boost/browser-logs', DEFAULT_IGNORED_REQUESTS), true);
        assert.equal(isIgnoredRequest('http://localhost:5173/@vite/client', DEFAULT_IGNORED_REQUESTS), true);
        assert.equal(isIgnoredRequest('https://league.test/app/cases', DEFAULT_IGNORED_REQUESTS), false);
    });
});

describe('redact', () => {
    it('hides secrets in JSON, query strings and headers', () => {
        const text = [
            '{"token":"abc123","api_key":"k-1","name":"Accra"}',
            'https://app.test/reset?password_reset_token=xyz&page=2',
            'cookie: laravel_session=secret',
            'authorization: Bearer eyJhbGciOi.payload.sig',
        ].join('\n');
        const result = redact(text);

        assert.doesNotMatch(result, /abc123|k-1|xyz|laravel_session=secret|eyJhbGciOi/);
        assert.match(result, /"name":"Accra"/);
        assert.match(result, /page=2/);
    });

    it('hides email addresses and phone numbers but keeps dates', () => {
        const result = redact('Sent to ama@example.com and +233 24 123 4567 on 2026-12-02');
        assert.equal(result, 'Sent to [redacted email] and [redacted phone] on 2026-12-02');
    });

    it('shortens a response to one redacted line', () => {
        assert.equal(excerpt('{\n  "message": "The file field must be a file."\n}'), '{ "message": "The file field must be a file." }');
        assert.equal(excerpt('x'.repeat(400)).length, 301);
        assert.equal(excerpt('   '), null);
    });
});
