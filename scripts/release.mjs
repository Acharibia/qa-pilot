import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile, loadProfile, ProfileError, resolveEnvironment } from './lib/profile.mjs';
import { escape, STYLES } from './lib/report-html.mjs';
import { runStamp, WORKSPACE_FOLDER } from './lib/workspace.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One page for a release decision: for every feature with saved tests, how its latest rerun
 * went (broken, known bugs left, fixes that look done, flaky), the open bugs from its QA run,
 * what was never tested, and a verdict: not ready, ready with known issues, or ready.
 *
 * Usage: qa-pilot release [--env name] [--max-age <days>]
 *   Reads the latest rerun of each feature on the environment (the profile's default unless
 *   --env); a rerun older than --max-age days (default 7) counts as out of date. Run
 *   qa-pilot rerun first to bring them up to date. Writes qa/release/summary-<time>.html,
 *   .md and .json.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { flags } = parseArgs(args);
    let profile;
    let profilePath;
    try {
        ({ profile, path: profilePath } = loadProfile(findProfileFile(flags.profile)));
    } catch (error) {
        if (error instanceof ProfileError) {
            return print({ ok: false, error: error.message });
        }
        throw error;
    }
    const { name: environment } = resolveEnvironment(profile, flags.env);
    const maxAgeDays = Number(flags['max-age']) > 0 ? Number(flags['max-age']) : 7;
    const workspace = join(dirname(profilePath), WORKSPACE_FOLDER);

    const summary = buildSummary({ workspace, environment, maxAgeDays, now: Date.now() });
    if (summary.features.length === 0) {
        return print({ ok: false, error: 'No features have saved tests yet. Test one with /qa-pilot:test-feature first.' });
    }
    summary.app = profile.name ?? profile.app;

    const folder = join(workspace, 'release');
    mkdirSync(folder, { recursive: true });
    const stem = join(folder, `summary-${runStamp(new Date())}`);
    writeFileSync(`${stem}.json`, `${JSON.stringify(summary, null, 2)}\n`);
    writeFileSync(`${stem}.md`, summaryMarkdown(summary));
    writeFileSync(`${stem}.html`, summaryHtml(summary));

    return print({
        ok: true,
        verdict: summary.verdict,
        reason: summary.reason,
        features: summary.features.map(({ feature, status }) => ({ feature, status })),
        page: relative(process.cwd(), `${stem}.html`),
        markdown: relative(process.cwd(), `${stem}.md`),
    });
}

/**
 * @param {{ workspace: string, environment: string, maxAgeDays: number, now: number }} options
 */
export function buildSummary({ workspace, environment, maxAgeDays, now }) {
    const testsFolder = join(workspace, 'tests');
    const runsFolder = join(workspace, 'runs');
    const featureNames = existsSync(testsFolder)
        ? readdirSync(testsFolder, { withFileTypes: true })
              .filter((entry) => entry.isDirectory() && existsSync(join(testsFolder, entry.name, 'qa-pilot.json')))
              // A run that stopped before any test was written leaves a folder with settings only.
              .filter((entry) => readdirSync(join(testsFolder, entry.name)).some((file) => file.endsWith('.spec.ts')))
              .map((entry) => entry.name)
        : [];

    const features = featureNames.map((feature) => {
        const settings = readJson(join(testsFolder, feature, 'qa-pilot.json')) ?? {};
        const rerun = latestRerun(runsFolder, feature, environment);
        const qaRun = settings.lastRun ? readJson(join(runsFolder, settings.lastRun, 'results.json')) : null;
        const tests = rerun?.tests ?? [];
        const by = (outcome) => tests.filter((test) => test.outcome === outcome).map((test) => test.title);
        const ageDays = rerun ? Math.floor((now - rerun.modified) / DAY_MS) : null;

        const broken = [...by('failing'), ...by('known-bug-elsewhere')];
        let status = 'passing';
        if (!rerun) {
            status = 'not-rerun';
        } else if (broken.length > 0) {
            status = 'broken';
        } else if (ageDays > maxAgeDays) {
            status = 'out-of-date';
        } else if (by('known-bug').length > 0 || by('flaky').length > 0) {
            status = 'known-issues';
        }

        return {
            feature,
            name: settings.feature ?? feature,
            status,
            rerun: rerun ? { folder: rerun.folder, at: new Date(rerun.modified).toISOString(), ageDays, counts: rerun.counts ?? {} } : null,
            broken,
            knownBugs: by('known-bug'),
            looksFixed: by('known-bug-now-passes'),
            passing: by('passed'),
            flaky: by('flaky'),
            openBugs: (qaRun?.scenarios ?? [])
                .filter((scenario) => scenario.status === 'failed' && scenario.classification === 'app-bug' && !scenario.duplicateOf)
                .map((scenario) => ({ id: scenario.id, title: scenario.title, summary: scenario.failure?.summary ?? scenario.title, severity: scenario.severity })),
            notCovered: (qaRun?.notCovered ?? []).map((item) => item.item),
            qaRun: settings.lastRun ?? null,
        };
    });

    const any = (status) => features.some((feature) => feature.status === status);
    // A blocker found in a QA run blocks the release until its test passes: as known-bug-now-passes, or as an
    // ordinary passing test once the fix was confirmed and test.fail removed.
    const blockers = features.flatMap((feature) =>
        feature.openBugs
            .filter((bug) => bug.severity === 'blocker' && !feature.looksFixed.includes(bug.title) && !feature.passing.includes(bug.title))
            .map((bug) => `${feature.name} ${bug.id}: ${bug.summary}`),
    );
    let verdict = 'ready';
    let reason = 'Every feature\'s saved tests pass on a recent rerun.';
    if (blockers.length > 0) {
        verdict = 'not ready';
        reason = `Blocker(s) still open: ${blockers.join('; ')}.`;
    } else if (any('broken')) {
        verdict = 'not ready';
        reason = `Saved tests fail in: ${features.filter((feature) => feature.status === 'broken').map((feature) => feature.name).join(', ')}.`;
    } else if (any('not-rerun') || any('out-of-date')) {
        verdict = 'not checked';
        reason = `Not rerun recently: ${features.filter((feature) => ['not-rerun', 'out-of-date'].includes(feature.status)).map((feature) => feature.name).join(', ')}. Rerun them first (qa-pilot rerun).`;
    } else if (any('known-issues')) {
        const count = features.reduce((total, feature) => total + feature.knownBugs.length, 0);
        verdict = 'ready with known issues';
        reason = `${count} known bug(s) remain${features.some((feature) => feature.flaky.length) ? ', and some tests are flaky' : ''}.`;
    }
    return { generatedAt: new Date(now).toISOString(), environment, maxAgeDays, verdict, reason, features };
}

/**
 * @param {string} runsFolder
 * @param {string} feature
 * @param {string} environment
 * @returns {(Record<string, any> & { folder: string, modified: number }) | null}
 */
function latestRerun(runsFolder, feature, environment) {
    if (!existsSync(runsFolder)) {
        return null;
    }
    return (
        readdirSync(runsFolder)
            .filter((name) => new RegExp(`-rerun-${feature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-|$)`).test(name))
            .map((name) => ({ name, file: join(runsFolder, name, 'rerun.json') }))
            .filter(({ file }) => existsSync(file))
            .map(({ name, file }) => ({ ...readJson(file), folder: name, modified: statSync(file).mtimeMs }))
            // A rerun of some tests only (--test, --grep) says nothing about the whole feature.
            .filter((rerun) => rerun.environment === environment && Array.isArray(rerun.tests) && !rerun.partial)
            .sort((a, b) => b.modified - a.modified)[0] ?? null
    );
}

/**
 * @param {string} file
 * @returns {any}
 */
function readJson(file) {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

const STATUS_LABELS = {
    broken: 'Broken',
    'known-issues': 'Known issues',
    'out-of-date': 'Out of date',
    'not-rerun': 'Not rerun',
    passing: 'Passing',
};

/**
 * @param {ReturnType<typeof buildSummary> & { app?: string }} summary
 * @returns {string}
 */
export function summaryMarkdown(summary) {
    const lines = [`# Release check: ${summary.verdict}`, '', `${summary.app ? `${summary.app}, ` : ''}${summary.environment} · ${summary.generatedAt.slice(0, 16).replace('T', ' ')}`, '', summary.reason, ''];
    for (const feature of summary.features) {
        lines.push(`## ${feature.name}: ${STATUS_LABELS[feature.status]}`, '');
        if (feature.rerun) {
            lines.push(`Rerun ${feature.rerun.ageDays === 0 ? 'today' : `${feature.rerun.ageDays} day(s) ago`} (${feature.rerun.folder}).`, '');
        }
        const list = (title, items) => items.length > 0 && lines.push(`**${title}:**`, ...items.map((item) => `- ${item}`), '');
        list('Failing', feature.broken);
        list('Known bugs still there', feature.knownBugs);
        list('Look fixed (confirm, then remove test.fail)', feature.looksFixed);
        list('Flaky', feature.flaky);
        list('Open bugs from the QA run', feature.openBugs.map((bug) => `${bug.id} ${bug.summary}${bug.severity ? ` (${bug.severity})` : ''}`));
        list('Not covered', feature.notCovered);
    }
    return `${lines.join('\n')}\n`;
}

/**
 * @param {ReturnType<typeof buildSummary> & { app?: string }} summary
 * @returns {string}
 */
function summaryHtml(summary) {
    const verdictStatus = { ready: 'passed', 'ready with known issues': 'blocked', 'not checked': 'skipped', 'not ready': 'failed' }[summary.verdict];
    const items = (title, list) => (list.length > 0 ? `<h4>${escape(title)}</h4><ul class="plain">${list.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>` : '');
    const cards = summary.features
        .map((feature) => {
            const status = { broken: 'failed', 'known-issues': 'blocked', passing: 'passed' }[feature.status] ?? 'skipped';
            return `<article class="card" style="border-left-color: var(--${status})">
  <header><h3>${escape(feature.name)}</h3><div class="chips"><span class="pill pill-${status}">${escape(STATUS_LABELS[feature.status])}</span>${
      feature.rerun ? `<span class="chip">Rerun ${feature.rerun.ageDays === 0 ? 'today' : `${feature.rerun.ageDays} day(s) ago`}</span>` : ''
  }</div></header>
  ${items('Failing', feature.broken)}
  ${items('Known bugs still there', feature.knownBugs)}
  ${items('Look fixed (confirm, then remove test.fail)', feature.looksFixed)}
  ${items('Flaky', feature.flaky)}
  ${items('Open bugs from the QA run', feature.openBugs.map((bug) => `${bug.id} ${bug.summary}${bug.severity ? ` (${bug.severity})` : ''}`))}
  ${items('Not covered', feature.notCovered)}
  ${feature.status === 'passing' && !feature.looksFixed.length ? '<p class="muted">All saved tests pass.</p>' : ''}
</article>`;
        })
        .join('');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Release check · ${escape(summary.app ?? '')}</title><style>${STYLES}</style></head>
<body>
<header class="masthead">
  <p class="eyebrow">${escape(summary.app ?? '')} · release check · ${escape(summary.environment)}</p>
  <h1>${escape(summary.verdict.charAt(0).toUpperCase() + summary.verdict.slice(1))}</h1>
  <p class="meta"><span class="pill pill-${verdictStatus}">${escape(summary.verdict)}</span> <span>${escape(summary.reason)}</span></p>
  <p class="meta"><span>${escape(summary.generatedAt.slice(0, 16).replace('T', ' '))}</span><span>Reruns older than ${summary.maxAgeDays} days count as out of date</span></p>
</header>
<main><section><h2>Features</h2>${cards}</section></main>
<footer>Made with QA Pilot from each feature's latest rerun and QA run.</footer>
</body></html>
`;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
