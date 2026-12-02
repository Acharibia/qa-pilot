import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-run-'));
const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<h1>${request.url === '/clubs' ? 'Clubs' : 'Home'}</h1><a href="/clubs">Clubs</a><a href="https://example.com/">Elsewhere</a>`);
});

const run = promisify(execFile);

// Async on purpose: the test server lives in this process, so a blocking call would stop it answering the browser.
const qaPilot = async (...args) => {
    const options = { cwd: folder, env: { ...process.env, QA_PILOT_DATA: join(folder, '.data') } };
    try {
        const { stdout } = await run(join(pluginRoot, 'bin', 'qa-pilot'), args, options);
        return { status: 0, json: JSON.parse(stdout) };
    } catch (error) {
        return { status: error.code, json: JSON.parse(error.stdout) };
    }
};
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

    it('refuses to start without a feature name', async () => {
        const result = await qaPilot('run', 'start', '--headless');
        assert.equal(result.status, 1);
        assert.match(result.json.error, /Name the feature/);
    });
});
