import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSessionProbe, watchLogin } from '../scripts/lib/login-watch.mjs';
import { loadChromium } from '../scripts/lib/session.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-watch-'));

/**
 * A tiny app with a public home page, a login form that sets a cookie and goes to /home,
 * and a /dashboard only logged-in users can open.
 */
const server = createServer((request, response) => {
    const isLoggedIn = (request.headers.cookie ?? '').includes('sid=valid');
    if (request.method === 'POST' && request.url === '/session') {
        response.writeHead(302, { 'set-cookie': 'sid=valid; Path=/; HttpOnly', location: '/home' }).end();
        return;
    }
    if (request.url === '/dashboard' && !isLoggedIn) {
        response.writeHead(302, { location: '/login' }).end();
        return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    if (request.url === '/login') {
        response.end('<form method="post" action="/session"><button>Log in</button></form>');
    } else {
        response.end(`<p>${request.url === '/dashboard' ? 'Dashboard' : 'Public page'}</p>`);
    }
});

let origin;
let browser;
before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await loadChromium(pluginRoot).launch({ headless: true });
});
after(async () => {
    await browser.close();
    server.close();
});

const role = { check: { url: '/dashboard', logged_out_if_url_contains: ['/login'] } };

describe('watchLogin', () => {
    it('finishes on its own once the tester has logged in', async () => {
        const context = await browser.newContext();
        const page = await context.newPage();
        const probeFile = join(folder, 'probe.json');
        const watcher = watchLogin({
            browser,
            context,
            timeoutMs: 60_000,
            loggedOutMarkers: role.check.logged_out_if_url_contains,
            probe: createSessionProbe({ pluginRoot, probeFile, environment: { url: origin }, role }),
        });

        await page.goto(`${origin}/login`);
        await page.getByRole('button', { name: 'Log in' }).click();
        const { reason, state } = await watcher.outcome;

        assert.equal(reason, 'logged-in');
        assert.ok(state.cookies.some((cookie) => cookie.name === 'sid' && cookie.value === 'valid'));
        assert.equal(existsSync(probeFile), false, 'the temporary probe file is removed');
        await context.close();
    });

    it('does not finish on a public page before the tester has logged in', async () => {
        const context = await browser.newContext();
        const page = await context.newPage();
        const watcher = watchLogin({
            browser,
            context,
            timeoutMs: 4_000,
            loggedOutMarkers: role.check.logged_out_if_url_contains,
            probe: createSessionProbe({ pluginRoot, probeFile: join(folder, 'probe-public.json'), environment: { url: origin }, role }),
        });

        await page.goto(`${origin}/home`);
        const { reason } = await watcher.outcome;

        assert.equal(reason, 'timeout');
        await context.close();
    });

    it('finishes with the last state when the tester closes the window', async () => {
        const context = await browser.newContext();
        const page = await context.newPage();
        const watcher = watchLogin({ browser, context, timeoutMs: 60_000 });

        await page.goto(`${origin}/login`);
        await page.getByRole('button', { name: 'Log in' }).click();
        await page.waitForURL('**/home');
        await page.close();
        const { reason, state } = await watcher.outcome;

        assert.equal(reason, 'closed');
        assert.ok(state.cookies.some((cookie) => cookie.name === 'sid'));
        await context.close();
    });
});
