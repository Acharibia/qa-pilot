import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findCandidates } from '../scripts/clean.mjs';
import { writeLargeFile } from '../scripts/fixtures.mjs';
import { buildResults, planScenarios } from '../scripts/lib/scenarios.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const dataFolder = mkdtempSync(join(tmpdir(), 'qa-pilot-data-'));
const qaPilot = (cwd, ...args) => {
    const result = spawnSync(join(pluginRoot, 'bin', 'qa-pilot'), args, { cwd, encoding: 'utf8', env: { ...process.env, QA_PILOT_DATA: dataFolder } });
    return { status: result.status, json: JSON.parse(result.stdout) };
};

const scenario = (id, status, extra = {}) => ({
    id,
    title: `scenario-${id.replace('.', '-')}`,
    group: 'Cases',
    priority: 'P1',
    kind: 'happy path',
    covers: [],
    status,
    classification: status === 'failed' ? 'app-bug' : null,
    severity: status === 'failed' ? 'major' : null,
    reproducibility: status === 'failed' ? '3 of 3' : null,
    blockedReason: null,
    steps: [],
    failure: null,
    video: null,
    trace: null,
    console: null,
    network: null,
    test: null,
    ...extra,
});

/** A QA app folder with one run recorded in parts, as the skill leaves it. */
function makeApp() {
    const app = mkdtempSync(join(tmpdir(), 'qa-pilot-parts-'));
    writeFileSync(join(app, 'qa-pilot.yml'), 'app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:9\n');
    const workspace = join(app, 'qa');
    const runDirectory = join(workspace, 'runs', '20261202-1735-cases');
    mkdirSync(join(runDirectory, 'scenarios'), { recursive: true });
    mkdirSync(join(workspace, 'specs'), { recursive: true });
    writeFileSync(join(workspace, 'specs', 'cases.plan.md'), '# Cases Test Plan\n\n#### 1.1. open-a-case\n\n#### 1.2. add-a-charge\n\n#### 1.10. find-a-case\n');
    writeFileSync(
        join(runDirectory, 'run.json'),
        JSON.stringify({
            id: '20261202-1735-cases',
            feature: 'Cases',
            featureSlug: 'cases',
            app: 'demo',
            appName: 'Demo',
            environment: 'local',
            baseUrl: 'http://127.0.0.1:9',
            role: 'owner',
            startedAt: '2026-12-02T17:35:00.000Z',
            stoppedAt: '2026-12-02T18:35:00.000Z',
            runDirectory,
            workspace,
        }),
    );
    return { app, workspace, runDirectory };
}

describe('results kept in parts', () => {
    it('reads the scenario ids a plan lists', () => {
        const { workspace } = makeApp();
        assert.deepEqual(
            planScenarios(join(workspace, 'specs', 'cases.plan.md')).map((item) => item.id),
            ['1.1', '1.2', '1.10'],
        );
    });

    it('counts the summary from the scenarios and orders them by id', () => {
        const results = buildResults({
            runRecord: { id: 'r', feature: 'Cases', featureSlug: 'cases', app: 'demo', appName: 'Demo', environment: 'local', baseUrl: 'http://x.test', role: null, startedAt: '2026-12-02T17:35:00Z' },
            notes: {},
            scenarios: [scenario('1.10', 'passed'), scenario('1.2', 'failed'), scenario('1.1', 'blocked', { blockedReason: 'x' })],
            finishedAt: '2026-12-02T18:00:00Z',
        });
        assert.deepEqual(results.summary, { passed: 1, failed: 1, blocked: 1, skipped: 0 });
        assert.deepEqual(results.scenarios.map((item) => item.id), ['1.1', '1.2', '1.10']);
        assert.equal(results.plan, '../../specs/cases.plan.md');
    });

    it('says which planned scenarios are left, from any folder inside the app', () => {
        const { workspace, runDirectory } = makeApp();
        writeFileSync(join(runDirectory, 'scenarios', '1.1.json'), JSON.stringify(scenario('1.1', 'passed')));

        const status = qaPilot(workspace, 'results', 'status');
        assert.equal(status.status, 0, JSON.stringify(status.json));
        assert.deepEqual(status.json.done, ['1.1']);
        assert.deepEqual(status.json.remaining, ['1.2', '1.10']);
    });

    it('builds results.json from the parts when the report is made', () => {
        const { app, runDirectory } = makeApp();
        writeFileSync(join(runDirectory, 'scenarios', '1.1.json'), JSON.stringify(scenario('1.1', 'passed')));
        writeFileSync(
            join(runDirectory, 'scenarios', '1.2.json'),
            JSON.stringify(
                scenario('1.2', 'failed', {
                    steps: [
                        { n: 1, action: 'Upload a PDF', expected: ['It uploads'], actual: 'Error during upload', status: 'failed', screenshot: null, byTester: false },
                        { n: 2, action: 'Open it', expected: ['It opens'], actual: 'Not reached', status: 'not-reached', screenshot: null, byTester: false },
                    ],
                    failure: {
                        summary: 'No evidence can be added',
                        expected: 'The PDF uploads',
                        actual: '422',
                        stepsToReproduce: ['Add evidence'],
                        suspectedCause: 'A guess: an extra field',
                        alsoAffects: 'Every upload that uses the same widget',
                        evidence: { screenshots: [], console: [], network: [] },
                    },
                }),
            ),
        );
        writeFileSync(
            join(runDirectory, 'notes.json'),
            JSON.stringify({ input: { description: 'Cases', acceptanceCriteria: ['AC1'], depth: 'full' }, otherFindings: [], notCovered: [], createdData: [] }),
        );

        const report = qaPilot(app, 'report', '--run', runDirectory);
        assert.equal(report.status, 0, JSON.stringify(report.json));
        const results = JSON.parse(readFileSync(join(runDirectory, 'results.json'), 'utf8'));
        assert.deepEqual(results.summary, { passed: 1, failed: 1, blocked: 0, skipped: 0 });
        assert.equal(results.run.finishedAt, '2026-12-02T18:35:00.000Z');
        const html = readFileSync(join(runDirectory, 'report.html'), 'utf8');
        assert.match(html, /May also affect/);
        assert.match(html, /not reached/);
        assert.match(readFileSync(resolve(app, report.json.bugs[0]), 'utf8'), /## May also affect\n\nEvery upload/);
    });

    it('packs the run for sharing without the exploring output', () => {
        const { app, runDirectory } = makeApp();
        writeFileSync(join(runDirectory, 'scenarios', '1.1.json'), JSON.stringify(scenario('1.1', 'passed')));
        mkdirSync(join(runDirectory, 'test-results'));
        writeFileSync(join(runDirectory, 'test-results', 'big.trace'), 'x');

        const report = qaPilot(app, 'report', '--run', runDirectory, '--zip');
        assert.equal(report.status, 0, JSON.stringify(report.json));
        const listing = execFileSync('unzip', ['-l', `${runDirectory}.zip`], { encoding: 'utf8' });
        assert.match(listing, /report\.html/);
        assert.doesNotMatch(listing, /test-results/);
    });
});

describe('qa-pilot clean', () => {
    it('lists runs without results and, when asked, old ones, but never the open run', () => {
        const runs = mkdtempSync(join(tmpdir(), 'qa-pilot-clean-'));
        const make = (name, file) => {
            mkdirSync(join(runs, name));
            if (file) {
                writeFileSync(join(runs, name, file), '{}');
            }
        };
        make('20261101-0900-old', 'results.json');
        make('20261202-1000-abandoned');
        make('20261202-1100-open');
        make('20261202-1200-rerun-cases', 'rerun.json');
        make('20261202-1300-in-progress');
        mkdirSync(join(runs, '20261202-1300-in-progress', 'scenarios'));
        const monthAgo = new Date(Date.now() - 40 * 24 * 3600 * 1000);
        utimesSync(join(runs, '20261101-0900-old'), monthAgo, monthAgo);

        const names = (candidates) => candidates.map((candidate) => candidate.path.split('/').at(-1)).sort();
        assert.deepEqual(names(findCandidates({ runs, activeId: '20261202-1100-open', olderThanDays: null, now: Date.now() })), ['20261202-1000-abandoned']);
        assert.deepEqual(names(findCandidates({ runs, activeId: '20261202-1100-open', olderThanDays: 30, now: Date.now() })), [
            '20261101-0900-old',
            '20261202-1000-abandoned',
        ]);
    });
});

describe('qa-pilot fixtures', () => {
    it('makes the sample files on first use and a large file of the size asked for', { timeout: 60_000 }, () => {
        const listed = qaPilot(pluginRoot, 'fixtures');
        assert.equal(listed.status, 0, JSON.stringify(listed.json));
        assert.ok(listed.json.folder.startsWith(dataFolder), 'they are made in the data folder, not shipped');
        for (const file of listed.json.files) {
            assert.ok(spawnSync('test', ['-e', file.path]).status === 0, `${file.path} exists`);
        }
        const kinds = execFileSync('file', ['-b', join(listed.json.folder, 'sample.jpg'), join(listed.json.folder, 'sample.webp')], { encoding: 'utf8' });
        assert.match(kinds, /JPEG image data[\s\S]*Web\/P image/);

        const target = join(mkdtempSync(join(tmpdir(), 'qa-pilot-large-')), 'large.pdf');
        writeLargeFile(join(listed.json.folder, 'sample.pdf'), target, 2 * 1024 * 1024);
        const bytes = readFileSync(target);
        assert.equal(bytes.length, 2 * 1024 * 1024);
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-', 'it is still a PDF to a server that reads the contents');
    });
});
