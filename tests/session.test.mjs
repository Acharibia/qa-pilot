import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSession } from '../scripts/lib/session.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-session-'));

/** A tiny app: /dashboard needs the sid cookie, otherwise it redirects to /login. */
const server = createServer((request, response) => {
    const isLoggedIn = (request.headers.cookie ?? '').includes('sid=valid');
    if (request.url === '/dashboard' && !isLoggedIn) {
        response.writeHead(302, { location: '/login' }).end();
        return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(request.url === '/dashboard' ? '<p>Welcome back</p><button>Sign out</button>' : '<form>Log in</form>');
});

let origin;
before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/**
 * @param {string} name
 * @param {string} sid
 */
function sessionFile(name, sid) {
    const path = join(folder, `${name}.json`);
    writeFileSync(
        path,
        JSON.stringify({
            cookies: [{ name: 'sid', value: sid, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
            origins: [],
        }),
    );
    return path;
}

const role = { check: { url: '/dashboard', logged_out_if_url_contains: ['/login'] } };

describe('checkSession', () => {
    it('reports a missing session without opening a browser', async () => {
        const status = await checkSession({ pluginRoot, sessionFile: join(folder, 'none.json'), environment: { url: origin }, role });

        assert.equal(status.status, 'missing');
    });

    it('accepts a session the app still recognises', async () => {
        const status = await checkSession({ pluginRoot, sessionFile: sessionFile('valid', 'valid'), environment: { url: origin }, role });

        assert.equal(status.status, 'valid');
        assert.equal(status.landedOn, `${origin}/dashboard`);
    });

    it('marks a session expired when the app redirects to the login page', async () => {
        const status = await checkSession({ pluginRoot, sessionFile: sessionFile('stale', 'old'), environment: { url: origin }, role });

        assert.equal(status.status, 'expired');
        assert.match(status.reason, /login page/);
    });

    it('marks a session expired when the logged-in text is missing', async () => {
        const status = await checkSession({
            pluginRoot,
            sessionFile: sessionFile('no-text', 'valid'),
            environment: { url: origin },
            role: { check: { url: '/dashboard', logged_in_text: 'Log out of everything' } },
        });

        assert.equal(status.status, 'expired');
        assert.match(status.reason, /is not on the page/);
    });
});
