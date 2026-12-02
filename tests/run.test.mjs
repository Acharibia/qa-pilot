import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startPageProblem } from '../scripts/run.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-run-'));
const server = createServer((request, response) => {
    if (request.url === '/forbidden') {
        response.writeHead(403, { 'content-type': 'text/html' });
        response.end('<h1>Forbidden</h1>');
        return;
    }
    if (request.url === '/api/broken' || request.url === '/_boost/browser-logs') {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end('{"message":"Server error","token":"s3cret"}');
        return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    if (request.url === '/cases') {
        response.end(
            `<h1>Cases</h1><div class="herd-badge"><button>Edit with Herd</button></div>` +
                `<script>fetch('/api/broken'); fetch('/_boost/browser-logs', { method: 'POST' });</script>`,
        );
        return;
    }
    response.end(`<h1>${request.url === '/clubs' ? 'Clubs' : 'Home'}</h1><a href="/clubs">Clubs</a><a href="https://example.com/">Elsewhere</a>`);
});

const run = promisify(execFile);

// Async on purpose: the test server lives in this process, so a blocking call would stop it answering the browser.
const qaPilotIn = async (cwd, ...args) => {
    const options = { cwd, env: { ...process.env, QA_PILOT_DATA: join(folder, '.data') } };
    try {
        const { stdout } = await run(join(pluginRoot, 'bin', 'qa-pilot'), args, options);
        return { status: 0, json: JSON.parse(stdout) };
    } catch (error) {
        return { status: error.code, json: JSON.parse(error.stdout) };
    }
};
const qaPilot = (...args) => qaPilotIn(folder, ...args);
const cli = async (session, ...args) => {
    try {
        return (await run(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${session}`, ...args], { cwd: join(folder, 'qa') })).stdout;
    } catch (error) {
        return error.stdout;
    }
};

before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    writeFileSync(
        join(folder, 'qa-pilot.yml'),
        `app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:${server.address().port}\nforbidden_hosts: [agorro.com]\n`,
    );
});
after(async () => {
    await qaPilot('run', 'stop');
    server.close();
});

describe('qa-pilot run', () => {
    it('opens a browser on the start page, keeps it inside the app, and closes it', { timeout: 120_000 }, async () => {
        const started = await qaPilot('run', 'start', '--feature', 'Clubs list', '--start', '/clubs', '--headless');
        assert.equal(started.status, 0, JSON.stringify(started.json));
        assert.match(started.json.pageUrl, /\/clubs$/);
        assert.match(started.json.session, /^tw-/);
        assert.ok(existsSync(join(folder, 'qa', 'tests', 'seed.spec.ts')), 'the workspace is created');

        const second = await qaPilot('run', 'start', '--feature', 'Another', '--headless');
        assert.equal(second.status, 1);
        assert.match(second.json.error, /already open/);

        assert.match(await cli(started.json.session, 'goto', 'https://example.com/'), /ERR_BLOCKED_BY_CLIENT/);
        const blocked = readFileSync(join(folder, started.json.runDirectory, 'evidence', 'blocked.jsonl'), 'utf8');
        assert.match(blocked, /navigation outside the app/);

        await cli(started.json.session, 'click', "getByRole('link', { name: 'Clubs' })");
        const trace = await qaPilot('evidence', 'trace', '1.1');
        assert.equal(trace.status, 0, JSON.stringify(trace.json));
        assert.ok(existsSync(join(folder, started.json.runDirectory, trace.json.trace)), 'the scenario trace is saved in the run');

        const reset = await qaPilot('run', 'reset');
        assert.equal(reset.status, 0, JSON.stringify(reset.json));
        assert.notEqual(reset.json.session, started.json.session, 'a reset opens a new browser session');
        assert.match(reset.json.pageUrl, /\/clubs$/);

        const stopped = await qaPilot('run', 'stop');
        assert.equal(stopped.status, 0);
        assert.equal((await qaPilot('run', 'status')).json.running, false);
        const record = JSON.parse(readFileSync(join(folder, started.json.runDirectory, 'run.json'), 'utf8'));
        assert.equal(record.status, 'stopped');
    });

    it('runs headless by default, hides development overlays and collects a scenario\'s evidence', { timeout: 120_000 }, async () => {
        const started = await qaPilot('run', 'start', '--feature', 'Cases', '--start', '/cases');
        assert.equal(started.status, 0, JSON.stringify(started.json));
        assert.equal(started.json.browserWindow, null, 'no visible window unless --headed');
        assert.equal(started.json.warning, undefined);

        const display = await cli(started.json.session, 'eval', "() => getComputedStyle(document.querySelector('.herd-badge')).display");
        assert.match(display, /"none"/, "Herd's badge is hidden");

        const qaFolder = join(folder, 'qa');
        assert.equal((await qaPilotIn(qaFolder, 'run', 'status')).json.running, true, 'commands work from inside qa/');

        assert.equal((await qaPilotIn(qaFolder, 'evidence', 'start', '1.1', '--title', 'list cases')).status, 0);
        await cli(started.json.session, 'run-code', "async page => { await page.getByRole('heading', { name: 'Cases' }).waitFor(); return 'ok'; }");
        const finished = await qaPilotIn(qaFolder, 'evidence', 'finish', '1.1');
        assert.equal(finished.status, 0, JSON.stringify(finished.json));
        assert.deepEqual(
            finished.json.failedRequests.map((request) => `${request.method} ${request.url} ${request.status}`),
            ['GET /api/broken 500'],
            'development tooling is left out',
        );
        assert.match(finished.json.failedRequests[0].excerpt, /"token":"\[redacted\]"/);
        assert.ok(finished.json.consoleErrors.some((line) => /500/.test(line)), JSON.stringify(finished.json.consoleErrors));
        const network = readFileSync(join(folder, started.json.runDirectory, finished.json.network), 'utf8');
        assert.doesNotMatch(network, /s3cret|_boost/);
        assert.ok(existsSync(join(folder, started.json.runDirectory, finished.json.trace)));

        assert.equal((await qaPilot('run', 'stop')).status, 0);
        mkdirSync(join(folder, started.json.runDirectory, 'scenarios'), { recursive: true });
        writeFileSync(join(folder, started.json.runDirectory, 'scenarios', '1.1.json'), JSON.stringify({ id: '1.1' }));
        mkdirSync(join(qaFolder, 'specs'), { recursive: true });
        writeFileSync(join(qaFolder, 'specs', 'cases.plan.md'), '#### 1.1. list-cases\n\n#### 1.2. open-a-case\n');

        const resumed = await qaPilot('run', 'resume');
        assert.equal(resumed.status, 0, JSON.stringify(resumed.json));
        assert.equal(resumed.json.id, started.json.id);
        assert.deepEqual(resumed.json.progress.remaining, ['1.2']);
        assert.equal((await qaPilot('run', 'stop')).status, 0);
    });

    it('refuses a start page the role may not open, as an environment problem', { timeout: 120_000 }, async () => {
        const result = await qaPilot('run', 'start', '--feature', 'Secret', '--start', '/forbidden');
        assert.equal(result.status, 1);
        assert.match(result.json.error, /answered 403/);
        assert.match(result.json.error, /environment problem/);
        assert.equal((await qaPilot('run', 'status')).json.running, false, 'no browser is left open');
    });

    it('says when the saved login has expired', () => {
        const runRecord = { role: 'owner', environment: 'local', startPath: '/cases', loggedOutMarkers: ['/sign-in'] };
        assert.match(startPageProblem(runRecord, { status: 200, url: 'https://league.test/sign-in' }, null) ?? '', /login for "owner" has expired/);
        assert.equal(startPageProblem(runRecord, { status: 200, url: 'https://league.test/cases' }, null), null);
    });

    it('refuses to start without a feature name', async () => {
        const result = await qaPilot('run', 'start', '--headless');
        assert.equal(result.status, 1);
        assert.match(result.json.error, /Name the feature/);
    });
});
