import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exposeExports, framesFor } from '../scripts/clip.mjs';
import { keywords, searchQuery, similarity } from '../scripts/lib/similarity.mjs';
import { buildSummary } from '../scripts/release.mjs';
import { compareEnvironments } from '../scripts/rerun.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const dataFolder = mkdtempSync(join(tmpdir(), 'qa-pilot-reporting-data-'));
const qaPilot = (cwd, ...args) => {
    const result = spawnSync(join(pluginRoot, 'bin', 'qa-pilot'), args, { cwd, encoding: 'utf8', env: { ...process.env, QA_PILOT_DATA: dataFolder } });
    return { status: result.status, json: JSON.parse(result.stdout) };
};

const failedScenario = {
    id: '3.1',
    title: 'add-a-pdf-as-evidence',
    group: 'Evidence',
    priority: 'P0',
    kind: 'upload or download',
    covers: [],
    status: 'failed',
    classification: 'app-bug',
    severity: 'blocker',
    reproducibility: '3 of 3',
    blockedReason: null,
    steps: [
        { n: 1, action: 'Open the case', expected: ['It opens'], actual: 'It opened', status: 'passed', screenshot: 'screenshots/3.1-1.png', byTester: false },
        { n: 2, action: 'Add a PDF as evidence', expected: ['It uploads'], actual: 'Error during upload', status: 'failed', screenshot: 'screenshots/3.1-2.png', byTester: false },
        { n: 3, action: 'Open it', expected: ['It opens'], actual: 'Not reached', status: 'not-reached', screenshot: null, byTester: false },
    ],
    failure: {
        summary: 'No evidence can be added',
        expected: 'The PDF uploads',
        actual: '422 The file field must be a file',
        stepsToReproduce: ['Open a case', 'Add evidence'],
        suspectedCause: 'A guess: an extra field',
        relatedTickets: [{ title: 'Uploads fail on staging', url: 'https://github.com/example/app/issues/7', state: 'open' }],
        evidence: { screenshots: ['screenshots/3.1-2.png'], console: [], network: [] },
    },
    video: null,
    trace: null,
    console: null,
    network: null,
    test: null,
};

describe('finding tickets that may describe the same bug', () => {
    it('compares the distinctive words of a bug and a ticket', () => {
        assert.deepEqual(keywords('The uploads were refused: "file field must be a file"'), ['upload', 'refused', 'file', 'field']);
        assert.equal(similarity('Evidence uploads are refused', 'Uploads refused on staging'), 0.67);
        assert.equal(similarity('Evidence uploads are refused', 'Dark mode colours'), 0);
        assert.equal(searchQuery('Evidence uploads are refused with a 422'), 'evidence OR refused OR upload OR 422');
    });

    it('says what to set up when there is no tracker', () => {
        const app = mkdtempSync(join(tmpdir(), 'qa-pilot-tracker-'));
        writeFileSync(join(app, 'qa-pilot.yml'), 'app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:9\n');
        const result = qaPilot(app, 'similar-bugs', 'Uploads refused');
        assert.equal(result.status, 1);
        assert.match(result.json.error, /tracker\.github/);
    });
});

describe('bug clips', () => {
    it('makes one captioned frame per screenshot, the failing one marked', () => {
        const frames = framesFor(failedScenario);
        assert.deepEqual(
            frames.map((frame) => [frame.screenshot, frame.caption, frame.failed]),
            [
                ['screenshots/3.1-1.png', 'Step 1 of 3: Open the case', false],
                ['screenshots/3.1-2.png', 'Step 2 of 3: Add a PDF as evidence', true],
            ],
        );
        assert.deepEqual(frames[1].details, ['Expected: It uploads', 'Saw: Error during upload']);
    });

    it("turns a bundled module's exports into a page global", () => {
        assert.equal(exposeExports('function a(){}var b=1;export{a as GIFEncoder,b as quantize};', '__lib'), 'function a(){}var b=1;window["__lib"] = { "GIFEncoder": a, "quantize": b };');
    });

    it('writes a GIF that the report and the write-up link to, with related tickets', { timeout: 120_000 }, () => {
        const sample = join(qaPilot(pluginRoot, 'fixtures').json.folder, 'sample.png');
        const app = mkdtempSync(join(tmpdir(), 'qa-pilot-clip-'));
        writeFileSync(join(app, 'qa-pilot.yml'), 'app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:9\n');
        const runDirectory = join(app, 'qa', 'runs', '20261209-1500-evidence');
        for (const folder of ['screenshots', 'evidence', 'scenarios']) {
            mkdirSync(join(runDirectory, folder), { recursive: true });
        }
        copyFileSync(sample, join(runDirectory, 'screenshots', '3.1-1.png'));
        copyFileSync(sample, join(runDirectory, 'screenshots', '3.1-2.png'));
        writeFileSync(join(runDirectory, 'scenarios', '3.1.json'), JSON.stringify(failedScenario));
        writeFileSync(
            join(runDirectory, 'run.json'),
            JSON.stringify({ id: '20261209-1500-evidence', feature: 'Evidence', featureSlug: 'evidence', app: 'demo', appName: 'Demo', environment: 'local', baseUrl: 'http://127.0.0.1:9', role: null, startedAt: '2026-12-09T15:00:00Z', stoppedAt: '2026-12-09T15:30:00Z', runDirectory, workspace: join(app, 'qa') }),
        );

        const clip = qaPilot(app, 'clip', '3.1', '--run', runDirectory);
        assert.equal(clip.status, 0, JSON.stringify(clip.json));
        assert.equal(clip.json.frames, 3, 'a title card and two screenshots');
        assert.equal(readFileSync(join(runDirectory, clip.json.clip)).subarray(0, 6).toString(), 'GIF89a');

        const report = qaPilot(app, 'report', '--run', runDirectory);
        assert.equal(report.status, 0, JSON.stringify(report.json));
        const html = readFileSync(join(runDirectory, 'report.html'), 'utf8');
        assert.match(html, /evidence\/3\.1-clip\.gif/);
        assert.match(html, /Possibly reported already/);
        const bug = readFileSync(report.json.bugs[0].startsWith('/') ? report.json.bugs[0] : join(app, report.json.bugs[0]), 'utf8');
        assert.match(bug, /Clip \(GIF\): `evidence\/3\.1-clip\.gif`/);
        assert.match(bug, /\[Uploads fail on staging\]\(https:\/\/github\.com\/example\/app\/issues\/7\) \(open\)/);
    });
});

describe('comparing environments', () => {
    it('lists only the tests whose outcome differs', () => {
        const comparison = compareEnvironments(
            { environment: 'staging', runDirectory: 'a', tests: [{ title: 'opens', outcome: 'passed' }, { title: 'saves', outcome: 'passed' }] },
            { environment: 'uat', runDirectory: 'b', tests: [{ title: 'opens', outcome: 'passed' }, { title: 'saves', outcome: 'failing' }] },
        );
        assert.deepEqual(comparison.differences, [{ title: 'saves', outcomes: { staging: 'passed', uat: 'failing' } }]);
        assert.equal(comparison.same, 1);
    });
});

describe('release summary', () => {
    const now = Date.parse('2026-12-09T12:00:00Z');

    /**
     * A workspace with one feature, its QA run and its latest rerun.
     *
     * @param {{ outcomes: Record<string, string>, severity?: string, ageDays?: number, partial?: boolean }} options
     */
    function workspaceWith({ outcomes, severity = 'major', ageDays = 1, partial = false }) {
        const workspace = mkdtempSync(join(tmpdir(), 'qa-pilot-release-'));
        mkdirSync(join(workspace, 'tests', 'cases'), { recursive: true });
        writeFileSync(join(workspace, 'tests', 'cases', 'qa-pilot.json'), JSON.stringify({ feature: 'Cases', environment: 'local', lastRun: '20261201-1000-cases' }));
        writeFileSync(join(workspace, 'tests', 'cases', 'opens.spec.ts'), '');
        mkdirSync(join(workspace, 'runs', '20261201-1000-cases'), { recursive: true });
        writeFileSync(
            join(workspace, 'runs', '20261201-1000-cases', 'results.json'),
            JSON.stringify({ scenarios: [{ ...failedScenario, severity }], notCovered: [{ item: 'Hearings', reason: 'Out of scope' }] }),
        );
        const rerun = join(workspace, 'runs', '20261208-1000-rerun-cases');
        mkdirSync(rerun, { recursive: true });
        const file = join(rerun, 'rerun.json');
        writeFileSync(file, JSON.stringify({ environment: 'local', partial, tests: Object.entries(outcomes).map(([title, outcome]) => ({ title, outcome })) }));
        const when = new Date(now - ageDays * 24 * 3600 * 1000);
        utimesSync(file, when, when);
        return workspace;
    }
    const verdict = (options) => buildSummary({ workspace: workspaceWith(options), environment: 'local', maxAgeDays: 7, now });

    it('is not ready while a blocker from a QA run is still open, and ready once its test passes', () => {
        const blocked = verdict({ outcomes: { 'add-a-pdf-as-evidence': 'known-bug' }, severity: 'blocker' });
        assert.equal(blocked.verdict, 'not ready');
        assert.match(blocked.reason, /Blocker/);
        assert.deepEqual(blocked.features[0].notCovered, ['Hearings']);

        assert.equal(verdict({ outcomes: { 'add-a-pdf-as-evidence': 'known-bug-now-passes' }, severity: 'blocker' }).verdict, 'ready');
        assert.equal(verdict({ outcomes: { 'add-a-pdf-as-evidence': 'passed' }, severity: 'blocker' }).verdict, 'ready', 'a confirmed fix: the bug test is an ordinary test now');
    });

    it('tells failing tests, known bugs and out-of-date reruns apart', () => {
        assert.equal(verdict({ outcomes: { opens: 'failing' } }).verdict, 'not ready');
        assert.equal(verdict({ outcomes: { opens: 'passed', 'add-a-pdf-as-evidence': 'known-bug' } }).verdict, 'ready with known issues');
        assert.equal(verdict({ outcomes: { opens: 'passed' }, ageDays: 10 }).verdict, 'not checked');
        assert.equal(verdict({ outcomes: { opens: 'passed' }, partial: true }).features[0].status, 'not-rerun', 'a partial rerun does not count');

        const workspace = workspaceWith({ outcomes: { opens: 'passed' } });
        mkdirSync(join(workspace, 'tests', 'abandoned'), { recursive: true });
        writeFileSync(join(workspace, 'tests', 'abandoned', 'qa-pilot.json'), JSON.stringify({ feature: 'Abandoned' }));
        assert.deepEqual(
            buildSummary({ workspace, environment: 'local', maxAgeDays: 7, now }).features.map((feature) => feature.feature),
            ['cases'],
            'a feature folder without tests is left out',
        );
    });
});
