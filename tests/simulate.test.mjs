import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseDuration } from '../scripts/clock.mjs';
import { sessionPath } from '../scripts/lib/profile.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-simulate-'));
const dataFolder = join(folder, '.data');
const execute = promisify(execFile);

const server = createServer((request, response) => {
    if (request.url === '/api/data') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"value":"live"}');
        return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<h1 id="now"></h1><p id="data">waiting</p><button id="load">Load</button>
<script>
document.getElementById('now').textContent = new Date().toISOString();
document.getElementById('load').onclick = () => fetch('/api/data').then((r) => r.ok ? r.json().then((j) => j.value) : 'error ' + r.status).catch(() => 'offline').then((text) => { document.getElementById('data').textContent = text; });
</script>`);
});

// Async on purpose: the test server lives in this process, so a blocking call would stop it answering the browser.
const qaPilot = async (...args) => {
    try {
        const { stdout } = await execute(join(pluginRoot, 'bin', 'qa-pilot'), args, { cwd: folder, env: { ...process.env, QA_PILOT_DATA: dataFolder } });
        return { status: 0, json: JSON.parse(stdout) };
    } catch (error) {
        return { status: error.code, json: JSON.parse(error.stdout) };
    }
};
const cli = async (session, ...args) => {
    try {
        return (await execute(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${session}`, ...args], { cwd: join(folder, 'qa') })).stdout;
    } catch (error) {
        return error.stdout;
    }
};
const textOf = async (session, selector) => /### Result\s*\n"([^"]*)"/.exec(await cli(session, 'eval', `() => document.querySelector('${selector}').textContent`))?.[1];
const waitForText = async (session, selector, pattern) => {
    for (let attempt = 0; attempt < 40; attempt++) {
        const text = await textOf(session, selector);
        if (pattern.test(text ?? '')) {
            return text;
        }
        await new Promise((done) => setTimeout(done, 250));
    }
    return textOf(session, selector);
};

before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const serverTime = join(folder, 'server-time.txt');
    writeFileSync(
        join(folder, 'qa-pilot.yml'),
        [
            'app: demo',
            'environments:',
            '  local:',
            `    url: http://127.0.0.1:${server.address().port}`,
            'roles:',
            '  viewer:',
            '    check:',
            '      url: /',
            'server_clock:',
            `  set: node -e "require('fs').writeFileSync('${serverTime}', '{time}')"`,
            `  reset: node -e "require('fs').writeFileSync('${serverTime}', 'real')"`,
            '',
        ].join('\n'),
    );
    // A saved login for "viewer"; the test app needs none, so an empty one is valid.
    const login = sessionPath('demo', 'local', 'viewer').replace(join(process.env.HOME ?? '', '.qa-pilot'), dataFolder);
    mkdirSync(dirname(login), { recursive: true });
    writeFileSync(login, JSON.stringify({ cookies: [], origins: [] }));
});
after(async () => {
    await qaPilot('run', 'stop');
    server.close();
});

describe('moving time, a second browser and network trouble', () => {
    it('moves the clock in the browser, and the app clock with --server', { timeout: 120_000 }, async () => {
        const started = await qaPilot('run', 'start', '--feature', 'Deadlines', '--start', '/');
        assert.equal(started.status, 0, JSON.stringify(started.json));

        const set = await qaPilot('clock', 'set', '2027-01-31T23:59:00Z', '--frozen', '--server');
        assert.equal(set.status, 0, JSON.stringify(set.json));
        assert.equal(await waitForText(started.json.session, '#now', /^2027/), '2027-01-31T23:59:00.000Z');
        assert.equal(readFileSync(join(folder, 'server-time.txt'), 'utf8'), '2027-01-31T23:59:00.000Z');

        const forward = await qaPilot('clock', 'forward', '2m');
        assert.equal(forward.status, 0, JSON.stringify(forward.json));
        assert.equal(await waitForText(started.json.session, '#now', /^2027-02/), '2027-02-01T00:01:00.000Z');

        const reset = await qaPilot('run', 'reset');
        assert.match(reset.json.reminder, /app's own clock is still set/);
        assert.equal((await qaPilot('clock', 'status')).json.clock, null, 'a fresh browser has a normal clock');
        assert.equal((await qaPilot('clock', 'reset', '--server')).status, 0);
        assert.equal(readFileSync(join(folder, 'server-time.txt'), 'utf8'), 'real');
    });

    it('opens a second browser on the same run, which the next reset closes', { timeout: 120_000 }, async () => {
        const added = await qaPilot('run', 'add-browser', '--role', 'viewer');
        assert.equal(added.status, 0, JSON.stringify(added.json));
        assert.equal(added.json.role, 'viewer');
        const main = (await qaPilot('run', 'status')).json;
        assert.notEqual(added.json.session, main.session);
        assert.deepEqual(main.extraBrowsers.map((browser) => browser.label), [added.json.label]);
        assert.match(await textOf(added.json.session, 'h1'), /^\d{4}-/, 'the second browser shows the app');

        const reset = await qaPilot('run', 'reset');
        assert.deepEqual(reset.json.closedExtraBrowsers, [added.json.label]);
        assert.equal((await qaPilot('run', 'status')).json.extraBrowsers, undefined);
    });

    it('fails a request, goes offline, and undoes both', { timeout: 120_000 }, async () => {
        const { session } = (await qaPilot('run', 'status')).json;
        const load = async () => {
            await cli(session, 'eval', "() => { document.getElementById('data').textContent = 'waiting'; document.getElementById('load').click(); }");
            return waitForText(session, '#data', /^(?!waiting)/);
        };

        assert.equal((await qaPilot('network', 'fail', '**/api/data', '--status', '503')).status, 0);
        assert.equal(await load(), 'error 503');
        assert.equal((await qaPilot('network', 'reset')).status, 0);
        assert.equal(await load(), 'live');

        assert.equal((await qaPilot('network', 'offline')).status, 0);
        assert.deepEqual((await qaPilot('network', 'status')).json.network, [{ browser: 'main', kind: 'offline' }]);
        assert.equal(await load(), 'offline');
        assert.equal((await qaPilot('network', 'reset')).status, 0);
        assert.equal(await load(), 'live');
        assert.equal((await qaPilot('run', 'stop')).status, 0);
    });

    it('lets a saved test open a second user with asRole', { timeout: 120_000 }, async () => {
        const tests = join(folder, 'qa', 'tests', 'two-people');
        mkdirSync(tests, { recursive: true });
        writeFileSync(join(tests, 'qa-pilot.json'), JSON.stringify({ feature: 'Two people', role: null, environment: 'local', startPath: '/' }));
        writeFileSync(
            join(tests, 'two-people.spec.ts'),
            `import { expect, test } from '../fixtures';

test('second-user-sees-the-app', async ({ page, asRole }) => {
    const other = await asRole('viewer');
    await expect(other.locator('#now')).toHaveText(/^\\d{4}-/);
    await expect(page.locator('#now')).toHaveText(/^\\d{4}-/);
    expect(other.context()).not.toBe(page.context());
});
`,
        );
        const result = await qaPilot('rerun', 'two-people');
        assert.equal(result.status, 0, JSON.stringify(result.json));
        assert.equal(result.json.features[0].tests[0].outcome, 'passed');
        assert.ok(existsSync(join(folder, 'qa', 'tests', 'fixtures.ts')));
    });
});

describe('parseDuration', () => {
    it('reads minutes, hours, days, weeks and clock times', () => {
        assert.equal(parseDuration('90m'), 5_400_000);
        assert.equal(parseDuration('3d'), 259_200_000);
        assert.equal(parseDuration('1w'), 604_800_000);
        assert.equal(parseDuration('00:30:00'), 1_800_000);
        assert.equal(parseDuration('soon'), null);
    });
});
