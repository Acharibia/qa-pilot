import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { checkKnownBugs, mergeRepeats, summarizeReport } from './lib/playwright-results.mjs';
import {
    allowedOriginsFor,
    findProfileFile,
    hiddenSelectorsFor,
    loadProfile,
    privacyFor,
    ProfileError,
    resolveEnvironment,
    resolveRole,
    sessionPath,
} from './lib/profile.mjs';
import { checkSession } from './lib/session.mjs';
import { ensureWorkspace, playwrightEnvironment, readActiveRun, runStamp } from './lib/workspace.mjs';

/**
 * Runs a feature's generated Playwright tests again, without Claude exploring, and says
 * what changed since the QA run they came from.
 *
 * Usage: qa-pilot rerun [feature-slug …] [--env name] [--role name] [--repeat N] [--headed] [--grep text] [--test name] [--trace]
 *   With no feature, every feature that has tests is rerun.
 *   --repeat 3 runs each test three times, to check a new test is stable.
 *   --test runs one test by its name; --trace keeps a trace of every test, not only failures.
 *   A single test (--test) may run while a QA run is open, to check a test being written.
 *   --compare-env <name> runs the same tests on a second environment and lists where the outcomes differ.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const profileFile = findProfileFile(flags.profile);

    let profile;
    let profilePath;
    try {
        ({ profile, path: profilePath } = loadProfile(profileFile));
    } catch (error) {
        if (error instanceof ProfileError) {
            return print({ ok: false, error: error.message });
        }
        throw error;
    }

    const workspace = ensureWorkspace({ pluginRoot, profilePath });
    if (readActiveRun(workspace) && typeof flags.test !== 'string') {
        return print({
            ok: false,
            error: 'A QA run is open. Finish it with qa-pilot run stop before rerunning tests, or check one test with --test <name>.',
        });
    }

    const testsFolder = join(workspace, 'tests');
    const available = readdirSync(testsFolder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(testsFolder, entry.name, 'qa-pilot.json')))
        .map((entry) => entry.name);
    const features = positional.length > 0 ? positional : available;
    const unknown = features.filter((feature) => !available.includes(feature));
    if (unknown.length > 0) {
        return print({ ok: false, error: `No generated tests for: ${unknown.join(', ')}. Known: ${available.join(', ') || 'none yet'}` });
    }
    if (features.length === 0) {
        return print({ ok: false, error: 'No generated tests yet. Test a feature with /qa-pilot:test-feature first.' });
    }

    const repeat = Number(flags.repeat) > 1 ? Math.floor(Number(flags.repeat)) : 1;
    const results = [];
    for (const feature of features) {
        const result = await rerunFeature({ pluginRoot, profile, workspace, feature, flags, repeat });
        if (typeof flags['compare-env'] === 'string' && result.tests) {
            const other = await rerunFeature({ pluginRoot, profile, workspace, feature, flags: { ...flags, env: flags['compare-env'] }, repeat });
            result.comparison = other.tests
                ? compareEnvironments(result, other)
                : { environment: flags['compare-env'], error: other.error ?? 'The tests did not run there.' };
        }
        results.push(result);
    }

    const ok = results.every((result) => result.ok);
    return print({ ok, features: results });
}

/**
 * @param {{
 *   pluginRoot: string,
 *   profile: import('./lib/profile.mjs').Profile,
 *   workspace: string,
 *   feature: string,
 *   flags: Record<string, string | true>,
 *   repeat: number,
 * }} options
 */
async function rerunFeature({ pluginRoot, profile, workspace, feature, flags, repeat }) {
    const settings = JSON.parse(readFileSync(join(workspace, 'tests', feature, 'qa-pilot.json'), 'utf8'));
    const testFiles = readdirSync(join(workspace, 'tests', feature)).filter((name) => name.endsWith('.spec.ts'));
    if (testFiles.length === 0) {
        return { ok: false, feature, error: 'This feature has no generated test files yet.' };
    }

    let environmentName;
    let environment;
    let storageState = '';
    try {
        ({ name: environmentName, environment } = resolveEnvironment(profile, flags.env ?? settings.environment));
        const roleName = typeof flags.role === 'string' ? flags.role : settings.role;
        if (roleName) {
            const { role } = resolveRole(profile, roleName);
            storageState = sessionPath(profile.app, environmentName, roleName);
            const session = await checkSession({ pluginRoot, sessionFile: storageState, environment, role, viewport: profile.viewport });
            if (session.status !== 'valid') {
                return {
                    ok: false,
                    feature,
                    error: `The saved login for "${roleName}" on ${environmentName} is ${session.status}. Save a fresh one with: qa-pilot login ${roleName} --env ${environmentName}`,
                };
            }
        }
    } catch (error) {
        if (error instanceof ProfileError) {
            return { ok: false, feature, error: error.message };
        }
        throw error;
    }

    const base = join(workspace, 'runs', `${runStamp(new Date())}-rerun-${feature}`);
    let runDirectory = environmentName === settings.environment ? base : `${base}-on-${environmentName}`;
    for (let copy = 2; existsSync(runDirectory); copy++) {
        runDirectory = `${base}-${copy}`;
    }
    mkdirSync(runDirectory, { recursive: true });
    const jsonFile = join(runDirectory, 'playwright-results.json');
    const args = ['test', `tests/${feature}/`, '--reporter=list,json,html'];
    if (repeat > 1) {
        args.push(`--repeat-each=${repeat}`, '--retries=0');
    }
    if (typeof flags.grep === 'string') {
        args.push('--grep', flags.grep);
    }
    if (typeof flags.test === 'string') {
        args.push('--grep', `(^|\\s)${escapeRegExp(flags.test)}$`);
    }
    if (flags.trace === true) {
        args.push('--trace=on');
    }

    const exitCode = await runPlaywright(workspace, args, join(runDirectory, 'playwright.log'), {
        PLAYWRIGHT_HTML_OPEN: 'never',
        PLAYWRIGHT_JSON_OUTPUT_FILE: jsonFile,
        PLAYWRIGHT_HTML_OUTPUT_DIR: join(runDirectory, 'playwright-report'),
        QA_PILOT_BASE_URL: environment.url,
        QA_PILOT_STORAGE_STATE: storageState,
        QA_PILOT_HEADED: flags.headed === true ? '1' : '0',
        QA_PILOT_VIEWPORT: profile.viewport ?? '1440x900',
        QA_PILOT_ALLOWED_ORIGINS: allowedOriginsFor(profile, environment).join(','),
        QA_PILOT_FORBIDDEN_HOSTS: (profile.forbidden_hosts ?? []).join(','),
        QA_PILOT_BLOCKED_LOG: join(runDirectory, 'blocked.jsonl'),
        QA_PILOT_OUTPUT_DIR: join(runDirectory, 'test-results'),
        QA_PILOT_HIDE_SELECTORS: JSON.stringify(hiddenSelectorsFor(profile)),
        QA_PILOT_SESSIONS: JSON.stringify(savedLoginsFor(profile, environmentName)),
        QA_PILOT_PRIVACY: JSON.stringify(privacyFor(profile)),
    });

    if (!existsSync(jsonFile)) {
        return { ok: false, feature, error: `Playwright didn't finish. See ${relative(process.cwd(), join(runDirectory, 'playwright.log'))}` };
    }

    const tests = checkKnownBugs(mergeRepeats(summarizeReport(JSON.parse(readFileSync(jsonFile, 'utf8')))), (file) => {
        try {
            return readFileSync(resolve(workspace, file), 'utf8');
        } catch {
            return null;
        }
    });
    if (typeof flags.test === 'string' && tests.length === 0) {
        return { ok: false, feature, error: `No test called "${flags.test}" in tests/${feature}/.` };
    }
    const previous = previousStatuses(workspace, settings.lastRun);
    const withHistory = tests.map((test) => ({
        title: test.title,
        file: test.file,
        outcome: test.outcome,
        attempts: test.attempts,
        error: test.error,
        ...(test.bugCheck ? { bugCheck: test.bugCheck } : {}),
        ...(test.failedAt.length > 0 && test.outcome !== 'passed' ? { failedAt: test.failedAt.map(({ file, line }) => `${relative(workspace, resolve(workspace, file))}:${line}`)[0] } : {}),
        before: previous.get(test.title) ?? null,
    }));
    const counts = withHistory.reduce((totals, test) => ({ ...totals, [test.outcome]: (totals[test.outcome] ?? 0) + 1 }), {});

    const summary = {
        ok: !withHistory.some((test) => ['failing', 'flaky', 'known-bug-elsewhere'].includes(test.outcome)),
        feature,
        ...(typeof flags.test === 'string' || typeof flags.grep === 'string' ? { partial: true } : {}),
        ...(settings.createsData ? { createsData: settings.createsData } : {}),
        environment: environmentName,
        repeat,
        counts,
        tests: withHistory,
        comparedWith: settings.lastRun ?? null,
        report: relative(process.cwd(), join(runDirectory, 'playwright-report', 'index.html')),
        runDirectory: relative(process.cwd(), runDirectory),
        playwrightExitCode: exitCode,
    };
    writeFileSync(join(runDirectory, 'rerun.json'), `${JSON.stringify(summary, null, 2)}\n`);
    return summary;
}

/**
 * The status each scenario had in the QA run the tests came from, by scenario title.
 *
 * @param {string} workspace
 * @param {string | undefined} runId
 * @returns {Map<string, string>}
 */
function previousStatuses(workspace, runId) {
    const statuses = new Map();
    if (!runId) {
        return statuses;
    }
    try {
        const results = JSON.parse(readFileSync(join(workspace, 'runs', runId, 'results.json'), 'utf8'));
        for (const scenario of results.scenarios) {
            statuses.set(scenario.title, scenario.classification === 'app-bug' ? 'known bug' : scenario.status);
        }
    } catch {
        // The original run has no results; nothing to compare with.
    }
    return statuses;
}

/**
 * @param {string} workspace
 * @param {string[]} args
 * @param {string} logFile
 * @param {Record<string, string>} env
 * @returns {Promise<number>}
 */
function runPlaywright(workspace, args, logFile, env) {
    return new Promise((resolvePromise) => {
        const child = spawn(join(workspace, 'node_modules', '.bin', 'playwright'), args, {
            cwd: workspace,
            env: playwrightEnvironment(env),
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let log = '';
        child.stdout.on('data', (chunk) => (log += chunk));
        child.stderr.on('data', (chunk) => (log += chunk));
        child.on('close', (code) => {
            mkdirSync(dirname(logFile), { recursive: true });
            writeFileSync(logFile, log);
            resolvePromise(code ?? 1);
        });
    });
}

/**
 * Where the same tests came out differently on two environments.
 *
 * @param {{ environment: string, tests: { title: string, outcome: string }[], runDirectory: string }} first
 * @param {{ environment: string, tests: { title: string, outcome: string }[], runDirectory: string }} second
 * @returns {{ environment: string, differences: { title: string, outcomes: Record<string, string> }[], same: number, runDirectory: string }}
 */
export function compareEnvironments(first, second) {
    const there = new Map(second.tests.map((test) => [test.title, test.outcome]));
    const titles = [...new Set([...first.tests.map((test) => test.title), ...there.keys()])];
    const differences = [];
    let same = 0;
    for (const title of titles) {
        const here = first.tests.find((test) => test.title === title)?.outcome ?? 'missing';
        const away = there.get(title) ?? 'missing';
        if (here === away) {
            same += 1;
        } else {
            differences.push({ title, outcomes: { [first.environment]: here, [second.environment]: away } });
        }
    }
    return { environment: second.environment, differences, same, runDirectory: second.runDirectory };
}

/**
 * The saved login of every role on this environment, for tests where a second person acts
 * (the asRole fixture). Only paths are passed; the tests load them, nothing prints them.
 *
 * @param {import('./lib/profile.mjs').Profile} profile
 * @param {string} environmentName
 * @returns {Record<string, string>}
 */
function savedLoginsFor(profile, environmentName) {
    return Object.fromEntries(
        Object.keys(profile.roles ?? {})
            .map((role) => [role, sessionPath(profile.app, environmentName, role)])
            .filter(([, path]) => existsSync(path)),
    );
}

/**
 * @param {string} text
 * @returns {string}
 */
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
