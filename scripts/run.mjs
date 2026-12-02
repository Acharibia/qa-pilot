import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from './lib/args.mjs';
import {
    allowedOriginsFor,
    DEFAULT_PROFILE_FILE,
    loadProfile,
    ProfileError,
    resolveEnvironment,
    resolveRole,
    sessionPath,
} from './lib/profile.mjs';
import { bringBrowserToFront, checkSession } from './lib/session.mjs';
import { ensureWorkspace, readActiveRun, runStamp, slugify, WORKSPACE_FOLDER, writeActiveRun } from './lib/workspace.mjs';

const SESSION_WAIT_MS = 60_000;

/**
 * Starts and stops the browser a test run drives.
 *
 * Usage:
 *   qa-pilot run start --feature "<title>" [--env name] [--role name | --no-login] [--start /path] [--headless]
 *   qa-pilot run reset     restart the browser for the next scenario, on the same run
 *   qa-pilot run stop      close the browser and end the run
 *   qa-pilot run status
 *
 * Every action prints one JSON object, so skills can read it.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const action = positional[0];
    const profileFile = resolve(typeof flags.profile === 'string' ? flags.profile : DEFAULT_PROFILE_FILE);
    const workspace = join(dirname(profileFile), WORKSPACE_FOLDER);

    try {
        switch (action) {
            case 'start':
                return print(await start({ pluginRoot, flags, profileFile }));
            case 'reset':
                return print(await reset({ pluginRoot, workspace }));
            case 'stop':
                return print(stop({ pluginRoot, workspace }));
            case 'status':
                return print(status(workspace));
            default:
                return print({ ok: false, error: 'Use: qa-pilot run start | reset | stop | status' });
        }
    } catch (error) {
        if (error instanceof ProfileError || error instanceof RunError) {
            return print({ ok: false, error: error.message });
        }
        throw error;
    }
}

class RunError extends Error {}

/**
 * @param {{ pluginRoot: string, flags: Record<string, string | true>, profileFile: string }} options
 */
async function start({ pluginRoot, flags, profileFile }) {
    if (typeof flags.feature !== 'string' || flags.feature.trim() === '') {
        throw new RunError('Name the feature being tested: --feature "Invoice payments"');
    }

    const { profile, path: profilePath } = loadProfile(profileFile);
    const { name: environmentName, environment } = resolveEnvironment(profile, flags.env);
    const workspace = ensureWorkspace({ pluginRoot, profilePath });

    const existing = readActiveRun(workspace);
    if (existing && isRunning(existing.pid)) {
        throw new RunError(`A run is already open (${existing.id}). Finish it with: qa-pilot run stop`);
    }

    let roleName = null;
    let storageState = null;
    const needsLogin = flags['no-login'] !== true && Object.keys(profile.roles ?? {}).length > 0;
    if (needsLogin) {
        const { name, role } = resolveRole(profile, typeof flags.role === 'string' ? flags.role : undefined);
        roleName = name;
        storageState = sessionPath(profile.app, environmentName, name);
        const session = await checkSession({ pluginRoot, sessionFile: storageState, environment, role, viewport: profile.viewport });
        if (session.status !== 'valid') {
            throw new RunError(
                `The saved login for "${name}" on ${environmentName} is ${session.status}` +
                    `${session.reason ? ` (${session.reason})` : ''}. Save a fresh one with: qa-pilot login ${name} --env ${environmentName}`,
            );
        }
    }

    const startedAt = new Date();
    const id = `${runStamp(startedAt)}-${slugify(flags.feature)}`;
    const runDirectory = join(workspace, 'runs', id);
    if (existsSync(runDirectory)) {
        throw new RunError(`A run folder named ${id} already exists; wait a minute or use a different feature name.`);
    }
    for (const folder of ['screenshots', 'evidence']) {
        mkdirSync(join(runDirectory, folder), { recursive: true });
    }

    const runRecord = {
        id,
        feature: flags.feature.trim(),
        featureSlug: slugify(flags.feature),
        app: profile.app,
        appName: profile.name ?? profile.app,
        environment: environmentName,
        baseUrl: environment.url,
        role: roleName,
        startPath: typeof flags.start === 'string' ? flags.start : '/',
        headed: flags.headless !== true,
        viewport: profile.viewport ?? '1440x900',
        allowedOrigins: allowedOriginsFor(profile, environment),
        forbiddenHosts: profile.forbidden_hosts ?? [],
        startedAt: startedAt.toISOString(),
        runDirectory,
        workspace,
        storageState,
        status: 'running',
    };

    const browser = await launchExploreSession({ pluginRoot, runRecord });
    Object.assign(runRecord, browser);
    saveRun(runRecord);

    return {
        ok: true,
        id,
        runDirectory: relative(process.cwd(), runDirectory) || '.',
        session: runRecord.session,
        pageUrl: browser.pageUrl,
        featureSlug: runRecord.featureSlug,
        browserWindow: runRecord.headed ? 'Google Chrome for Testing' : null,
        plan: `qa/specs/${runRecord.featureSlug}.plan.md`,
        tests: `qa/tests/${runRecord.featureSlug}/`,
        use: `playwright-cli -s=${runRecord.session} <command>`,
    };
}

/**
 * @param {{ pluginRoot: string, workspace: string }} options
 */
async function reset({ pluginRoot, workspace }) {
    const runRecord = requireActiveRun(workspace);
    stopBrowser(pluginRoot, runRecord);
    const browser = await launchExploreSession({ pluginRoot, runRecord });
    Object.assign(runRecord, browser);
    saveRun(runRecord);
    return { ok: true, id: runRecord.id, session: runRecord.session, pageUrl: browser.pageUrl, use: `playwright-cli -s=${runRecord.session} <command>` };
}

/**
 * @param {{ pluginRoot: string, workspace: string }} options
 */
function stop({ pluginRoot, workspace }) {
    const runRecord = requireActiveRun(workspace);
    stopBrowser(pluginRoot, runRecord);
    runRecord.status = 'stopped';
    runRecord.stoppedAt = new Date().toISOString();
    saveRun(runRecord);
    writeActiveRun(workspace, null);
    saveFeatureSettings(runRecord);
    return { ok: true, id: runRecord.id, runDirectory: relative(process.cwd(), runRecord.runDirectory) || '.' };
}

/**
 * @param {string} workspace
 */
function status(workspace) {
    const runRecord = readActiveRun(workspace);
    if (!runRecord) {
        return { ok: true, running: false };
    }
    return { ok: true, running: isRunning(runRecord.pid), id: runRecord.id, session: runRecord.session, feature: runRecord.feature };
}

/**
 * Runs the seed test with --debug=cli in the background, attaches playwright-cli to it and
 * lets the seed run to its pause, so the browser waits logged in on the start page.
 *
 * @param {{ pluginRoot: string, runRecord: Record<string, any> }} options
 * @returns {Promise<{ session: string, pid: number, pageUrl: string | null }>}
 */
async function launchExploreSession({ pluginRoot, runRecord }) {
    const logFile = join(runRecord.runDirectory, 'explore.log');
    // The log keeps every launch of the run; only this launch's lines name its session.
    const logOffset = existsSync(logFile) ? statSync(logFile).size : 0;
    const log = openSync(logFile, 'a');
    const child = spawn(join(runRecord.workspace, 'node_modules', '.bin', 'playwright'), ['test', 'tests/seed.spec.ts', '--debug=cli'], {
        cwd: runRecord.workspace,
        detached: true,
        stdio: ['ignore', log, log],
        env: {
            ...process.env,
            PLAYWRIGHT_HTML_OPEN: 'never',
            QA_PILOT_EXPLORE: '1',
            QA_PILOT_BASE_URL: runRecord.baseUrl,
            QA_PILOT_START_PATH: runRecord.startPath,
            QA_PILOT_STORAGE_STATE: runRecord.storageState ?? '',
            QA_PILOT_HEADED: runRecord.headed ? '1' : '0',
            QA_PILOT_VIEWPORT: runRecord.viewport,
            QA_PILOT_ALLOWED_ORIGINS: runRecord.allowedOrigins.join(','),
            QA_PILOT_FORBIDDEN_HOSTS: runRecord.forbiddenHosts.join(','),
            QA_PILOT_BLOCKED_LOG: join(runRecord.runDirectory, 'evidence', 'blocked.jsonl'),
            QA_PILOT_OUTPUT_DIR: join(runRecord.runDirectory, 'test-results'),
        },
    });
    child.unref();
    closeSync(log);

    try {
        const session = await waitForSession(logFile, logOffset, child);
        const cli = join(pluginRoot, 'bin', 'playwright-cli');
        const options = { cwd: runRecord.workspace, encoding: 'utf8' };
        spawnSync(cli, ['attach', session], options);
        const resumed = spawnSync(cli, [`-s=${session}`, 'resume'], options);
        const pageUrl = /Page URL: (\S+)/.exec(resumed.stdout ?? '')?.[1] ?? null;

        if (!/Paused/.test(resumed.stdout ?? '')) {
            throw new RunError(`The browser didn't reach the start page. Log: ${logFile}\n${tail(logFile)}`);
        }
        if (runRecord.headed) {
            bringBrowserToFront();
        }

        return { session, pid: child.pid, pageUrl };
    } catch (error) {
        // Never leave a browser running that no run knows about.
        killGroup(child.pid);
        throw error;
    }
}

/**
 * @param {string} logFile
 * @param {number} logOffset where this launch's output starts in the log
 * @param {import('node:child_process').ChildProcess} child
 * @returns {Promise<string>}
 */
async function waitForSession(logFile, logOffset, child) {
    let exitCode = null;
    child.once('exit', (code) => (exitCode = code ?? -1));
    const deadline = Date.now() + SESSION_WAIT_MS;
    while (Date.now() < deadline) {
        const output = readFileSync(logFile).subarray(logOffset).toString('utf8');
        const session = /playwright-cli attach (tw-[a-z0-9]+)/.exec(output)?.[1];
        if (session) {
            return session;
        }
        if (exitCode !== null) {
            throw new RunError(`Playwright stopped before the browser opened. Log: ${logFile}\n${tail(logFile)}`);
        }
        await sleep(250);
    }
    killGroup(child.pid);
    throw new RunError(`The browser didn't open within ${SESSION_WAIT_MS / 1000} seconds. Log: ${logFile}\n${tail(logFile)}`);
}

/**
 * @param {string} pluginRoot
 * @param {Record<string, any>} runRecord
 */
function stopBrowser(pluginRoot, runRecord) {
    if (runRecord.session) {
        spawnSync(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${runRecord.session}`, 'close'], { cwd: runRecord.workspace, encoding: 'utf8' });
    }
    killGroup(runRecord.pid);
}

/**
 * @param {number | undefined} pid
 */
function killGroup(pid) {
    if (!pid) {
        return;
    }
    try {
        process.kill(-pid, 'SIGTERM');
    } catch {
        // Already gone.
    }
}

/**
 * @param {number | undefined} pid
 * @returns {boolean}
 */
function isRunning(pid) {
    if (!pid) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/**
 * @param {string} workspace
 * @returns {Record<string, any>}
 */
function requireActiveRun(workspace) {
    const runRecord = readActiveRun(workspace);
    if (!runRecord) {
        throw new RunError('No run is open. Start one with: qa-pilot run start --feature "<title>"');
    }
    return runRecord;
}

/**
 * Saves the run in its folder and marks it as the open run, which the guard reads.
 *
 * @param {Record<string, any>} runRecord
 */
function saveRun(runRecord) {
    writeFileSync(join(runRecord.runDirectory, 'run.json'), `${JSON.stringify(runRecord, null, 2)}\n`);
    if (runRecord.status === 'running') {
        writeActiveRun(runRecord.workspace, runRecord);
    }
}

/**
 * Remembers how to rerun a feature's generated tests: its start page, role and environment,
 * and the run they came from. qa-pilot rerun reads this.
 *
 * @param {Record<string, any>} runRecord
 */
function saveFeatureSettings(runRecord) {
    const slug = runRecord.featureSlug ?? slugify(runRecord.feature);
    const folder = join(runRecord.workspace, 'tests', slug);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'qa-pilot.json');
    let previous = {};
    try {
        previous = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        // First run of this feature.
    }
    const settings = {
        ...previous,
        feature: runRecord.feature,
        role: runRecord.role,
        environment: runRecord.environment,
        startPath: runRecord.startPath,
        plan: `specs/${slug}.plan.md`,
        lastRun: runRecord.id,
        updatedAt: new Date().toISOString(),
    };
    writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/**
 * @param {string} file
 * @returns {string}
 */
function tail(file) {
    try {
        return readFileSync(file, 'utf8').trim().split('\n').slice(-15).join('\n');
    } catch {
        return '';
    }
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
