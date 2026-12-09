import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from './lib/args.mjs';
import {
    allowedOriginsFor,
    DEFAULT_LOGGED_OUT_MARKERS,
    findProfileFile,
    hiddenSelectorsFor,
    loadProfile,
    privacyFor,
    ProfileError,
    resolveEnvironment,
    resolveRole,
    sessionPath,
} from './lib/profile.mjs';
import { scenarioProgress } from './lib/scenarios.mjs';
import { bringBrowserToFront, checkSession } from './lib/session.mjs';
import {
    ensureWorkspace,
    playwrightEnvironment,
    readActiveRun,
    readRun,
    runStamp,
    slugify,
    WORKSPACE_FOLDER,
    writeActiveRun,
} from './lib/workspace.mjs';

const SESSION_WAIT_MS = 60_000;

/**
 * Starts and stops the browser a test run drives.
 *
 * Usage:
 *   qa-pilot run start --feature "<title>" [--env name] [--role name | --no-login] [--start /path] [--headed]
 *   qa-pilot run reset          restart the browser for the next scenario, on the same run
 *   qa-pilot run resume [<id>]  reopen an interrupted or stopped run, and say which scenarios are left
 *   qa-pilot run add-browser [--role name] [--start /path]
 *                               open a second browser on the same run, as another role or the same one,
 *                               for two people acting at once; closed by the next reset
 *   qa-pilot run stop           close the browser and end the run
 *   qa-pilot run status
 *
 * The browser is headless unless --headed is given: a visible browser driven through
 * Playwright's debugger can run out of memory on a heavy app within seconds.
 * Every action prints one JSON object, so skills can read it.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const action = positional[0];
    const profileFile = findProfileFile(flags.profile);
    const workspace = join(dirname(profileFile), WORKSPACE_FOLDER);

    try {
        switch (action) {
            case 'start':
                return print(await start({ pluginRoot, flags, profileFile }));
            case 'reset':
                return print(await reset({ pluginRoot, workspace }));
            case 'resume':
                return print(await resume({ pluginRoot, workspace, profileFile, id: positional[1] }));
            case 'add-browser':
                return print(await addBrowser({ pluginRoot, workspace, profileFile, flags }));
            case 'stop':
                return print(stop({ pluginRoot, workspace }));
            case 'status':
                return print(status(workspace));
            default:
                return print({ ok: false, error: 'Use: qa-pilot run start | reset | resume | add-browser | stop | status' });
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
    let loggedOutMarkers = DEFAULT_LOGGED_OUT_MARKERS;
    const needsLogin = flags['no-login'] !== true && Object.keys(profile.roles ?? {}).length > 0;
    if (needsLogin) {
        const { name, role } = resolveRole(profile, typeof flags.role === 'string' ? flags.role : undefined);
        roleName = name;
        loggedOutMarkers = role.check?.logged_out_if_url_contains ?? DEFAULT_LOGGED_OUT_MARKERS;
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
        headed: flags.headed === true && flags.headless !== true,
        viewport: profile.viewport ?? '1440x900',
        allowedOrigins: allowedOriginsFor(profile, environment),
        forbiddenHosts: profile.forbidden_hosts ?? [],
        startedAt: startedAt.toISOString(),
        runDirectory,
        workspace,
        storageState,
        loggedOutMarkers: needsLogin ? loggedOutMarkers : [],
        hiddenSelectors: hiddenSelectorsFor(profile),
        privacy: privacyFor(profile),
        status: 'running',
    };

    const browser = await launchExploreSession({ pluginRoot, runRecord });
    Object.assign(runRecord, browser);
    saveRun(runRecord);

    return {
        ok: true,
        ...(runRecord.headed ? { warning: HEADED_WARNING } : {}),
        ...startWarnings(browser),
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
    const closedExtraBrowsers = (runRecord.extraBrowsers ?? []).map((extra) => extra.label);
    stopBrowser(pluginRoot, runRecord);
    clearBrowserState(runRecord);
    const browser = await launchExploreSession({ pluginRoot, runRecord });
    Object.assign(runRecord, browser);
    saveRun(runRecord);
    return {
        ok: true,
        ...startWarnings(browser),
        ...(closedExtraBrowsers.length > 0 ? { closedExtraBrowsers } : {}),
        ...serverClockReminder(runRecord),
        id: runRecord.id,
        session: runRecord.session,
        pageUrl: browser.pageUrl,
        use: `playwright-cli -s=${runRecord.session} <command>`,
    };
}

/**
 * Reopens a run whose browser closed (Claude Code was quit, the computer slept) or that was
 * stopped, so its remaining scenarios can be run into the same folder.
 *
 * @param {{ pluginRoot: string, workspace: string, profileFile: string, id: string | undefined }} options
 */
async function resume({ pluginRoot, workspace, profileFile, id }) {
    const active = readActiveRun(workspace);
    if (active && isRunning(active.pid) && (!id || id === active.id)) {
        throw new RunError(`Run ${active.id} is still open; carry on with its session ${active.session}.`);
    }
    if (active && isRunning(active.pid)) {
        throw new RunError(`Another run is open (${active.id}). Finish it with: qa-pilot run stop`);
    }

    const runRecord = id ? readRun(workspace, id) : (active ?? newestExploreRun(workspace));
    if (!runRecord) {
        throw new RunError(id ? `No run called ${id} in ${join(workspace, 'runs')}.` : 'There is no run to resume.');
    }

    // Settings added since the run began come from the profile as it is now.
    const { profile } = loadProfile(profileFile);
    runRecord.loggedOutMarkers ??= runRecord.role ? DEFAULT_LOGGED_OUT_MARKERS : [];
    runRecord.hiddenSelectors ??= hiddenSelectorsFor(profile);
    runRecord.privacy = privacyFor(profile);
    runRecord.status = 'running';
    runRecord.resumedAt = [...(runRecord.resumedAt ?? []), new Date().toISOString()];
    delete runRecord.stoppedAt;
    clearBrowserState(runRecord);

    const browser = await launchExploreSession({ pluginRoot, runRecord });
    Object.assign(runRecord, browser);
    saveRun(runRecord);

    return {
        ok: true,
        ...startWarnings(browser),
        id: runRecord.id,
        runDirectory: relative(process.cwd(), runRecord.runDirectory) || '.',
        session: runRecord.session,
        pageUrl: browser.pageUrl,
        progress: scenarioProgress(runRecord),
        use: `playwright-cli -s=${runRecord.session} <command>`,
    };
}

/**
 * @param {string} workspace
 * @returns {Record<string, any> | null} the feature run (not a rerun) saved most recently
 */
function newestExploreRun(workspace) {
    const runs = join(workspace, 'runs');
    if (!existsSync(runs)) {
        return null;
    }
    const newest = readdirSync(runs)
        .filter((name) => !name.includes('-rerun-') && existsSync(join(runs, name, 'run.json')))
        .sort((a, b) => statSync(join(runs, a, 'run.json')).mtimeMs - statSync(join(runs, b, 'run.json')).mtimeMs)
        .at(-1);
    return newest ? readRun(workspace, newest) : null;
}

/**
 * @param {{ pluginRoot: string, workspace: string }} options
 */
function stop({ pluginRoot, workspace }) {
    const runRecord = requireActiveRun(workspace);
    stopBrowser(pluginRoot, runRecord);
    clearBrowserState(runRecord);
    runRecord.status = 'stopped';
    runRecord.stoppedAt = new Date().toISOString();
    saveRun(runRecord);
    writeActiveRun(workspace, null);
    saveFeatureSettings(runRecord);
    return { ok: true, id: runRecord.id, runDirectory: relative(process.cwd(), runRecord.runDirectory) || '.', ...serverClockReminder(runRecord) };
}

/**
 * Opens a second browser on the open run, so a scenario can have two people act at once:
 * two editors on one record, or an approver racing a change. It is logged in as --role (the
 * run's own role by default), on --start or the run's start page.
 *
 * @param {{ pluginRoot: string, workspace: string, profileFile: string, flags: Record<string, string | true> }} options
 */
async function addBrowser({ pluginRoot, workspace, profileFile, flags }) {
    const runRecord = requireActiveRun(workspace);
    const { profile } = loadProfile(profileFile);
    const { environment } = resolveEnvironment(profile, runRecord.environment);
    const roleName = typeof flags.role === 'string' ? flags.role : runRecord.role;
    const extra = { ...runRecord, startPath: typeof flags.start === 'string' ? flags.start : runRecord.startPath, headed: false };
    if (roleName) {
        const { role } = resolveRole(profile, roleName);
        extra.role = roleName;
        extra.storageState = sessionPath(profile.app, runRecord.environment, roleName);
        extra.loggedOutMarkers = role.check?.logged_out_if_url_contains ?? DEFAULT_LOGGED_OUT_MARKERS;
        const session = await checkSession({ pluginRoot, sessionFile: extra.storageState, environment, role, viewport: profile.viewport });
        if (session.status !== 'valid') {
            throw new RunError(`The saved login for "${roleName}" is ${session.status}. Save one with: qa-pilot login ${roleName} --env ${runRecord.environment}`);
        }
    }

    const existing = runRecord.extraBrowsers ?? [];
    const label = `${roleName ?? 'visitor'}-${existing.length + 2}`;
    const browser = await launchExploreSession({ pluginRoot, runRecord: extra, label });
    runRecord.extraBrowsers = [...existing, { label, role: roleName ?? null, session: browser.session, pid: browser.pid }];
    saveRun(runRecord);

    return {
        ok: true,
        ...startWarnings(browser),
        label,
        role: roleName ?? null,
        session: browser.session,
        pageUrl: browser.pageUrl,
        use: `playwright-cli -s=${browser.session} <command>`,
        note: 'The first browser is still open; drive each with its own -s=<session>. The next qa-pilot run reset closes this one.',
    };
}

/**
 * Forgets what lived only in the browsers that are about to close: extra browsers, a moved
 * clock and simulated network trouble. A server clock is kept, because it outlives the browser.
 *
 * @param {Record<string, any>} runRecord
 */
function clearBrowserState(runRecord) {
    runRecord.extraBrowsers = [];
    runRecord.clock = null;
    runRecord.network = [];
    runRecord.textMode = null;
}

/**
 * @param {Record<string, any>} runRecord
 * @returns {{ reminder?: string }}
 */
function serverClockReminder(runRecord) {
    return runRecord.serverClock
        ? { reminder: `The app's own clock is still set to ${runRecord.serverClock}. Put it back with: qa-pilot clock reset --server` }
        : {};
}

/**
 * @param {string} workspace
 */
function status(workspace) {
    const runRecord = readActiveRun(workspace);
    if (!runRecord) {
        return { ok: true, running: false };
    }
    return {
        ok: true,
        running: isRunning(runRecord.pid),
        id: runRecord.id,
        session: runRecord.session,
        feature: runRecord.feature,
        ...(runRecord.extraBrowsers?.length ? { extraBrowsers: runRecord.extraBrowsers.map(({ label, role, session }) => ({ label, role, session })) } : {}),
        ...(runRecord.clock ? { clock: runRecord.clock } : {}),
        ...(runRecord.serverClock ? { serverClock: runRecord.serverClock } : {}),
        ...(runRecord.network?.length ? { network: runRecord.network } : {}),
    };
}

/**
 * Runs the seed test with --debug=cli in the background, attaches playwright-cli to it and
 * lets the seed run to its pause, so the browser waits logged in on the start page.
 *
 * @param {{ pluginRoot: string, runRecord: Record<string, any>, label?: string }} options
 *   label names an extra browser, which keeps its log, start page and trace apart from the main one
 * @returns {Promise<{ session: string, pid: number, pageUrl: string | null, startStatus: number | null }>}
 */
async function launchExploreSession({ pluginRoot, runRecord, label }) {
    const suffix = label ? `-${label}` : '';
    const logFile = join(runRecord.runDirectory, `explore${suffix}.log`);
    const startFile = join(runRecord.runDirectory, `start-page${suffix}.json`);
    rmSync(startFile, { force: true });
    // The log keeps every launch of the run; only this launch's lines name its session.
    const logOffset = existsSync(logFile) ? statSync(logFile).size : 0;
    const log = openSync(logFile, 'a');
    const child = spawn(join(runRecord.workspace, 'node_modules', '.bin', 'playwright'), ['test', 'tests/seed.spec.ts', '--debug=cli'], {
        cwd: runRecord.workspace,
        detached: true,
        stdio: ['ignore', log, log],
        env: playwrightEnvironment({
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
            QA_PILOT_OUTPUT_DIR: join(runRecord.runDirectory, `test-results${suffix}`),
            QA_PILOT_HIDE_SELECTORS: JSON.stringify(runRecord.hiddenSelectors ?? []),
            QA_PILOT_START_FILE: startFile,
            QA_PILOT_PRIVACY: JSON.stringify(runRecord.privacy ?? null),
        }),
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

        const startPage = readStartPage(startFile);
        const problem = startPageProblem(runRecord, startPage, pageUrl);
        if (problem) {
            stopBrowser(pluginRoot, { ...runRecord, session, pid: child.pid });
            throw new RunError(problem);
        }
        if (runRecord.headed) {
            bringBrowserToFront();
        }

        return { session, pid: child.pid, pageUrl: startPage?.url ?? pageUrl, startStatus: startPage?.status ?? null };
    } catch (error) {
        // Never leave a browser running that no run knows about.
        killGroup(child.pid);
        throw error;
    }
}

const HEADED_WARNING =
    'The browser is visible. On a heavy app a visible browser driven this way can run out of memory and close within seconds; if it does, start again without --headed.';

/**
 * @param {string} file
 * @returns {{ status: number | null, url: string } | null}
 */
function readStartPage(file) {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/**
 * Why the browser can't be used for the run, or null when the start page is usable: the saved
 * login has expired (the app sent the browser to a login page), or the role may not open the
 * page at all (401 or 403), which is an environment problem to fix before testing.
 *
 * @param {Record<string, any>} runRecord
 * @param {{ status: number | null, url: string } | null} startPage
 * @param {string | null} pageUrl
 * @returns {string | null}
 */
export function startPageProblem(runRecord, startPage, pageUrl) {
    const landedOn = startPage?.url ?? pageUrl;
    if (landedOn && runRecord.role) {
        const path = new URL(landedOn).pathname.toLowerCase();
        const marker = (runRecord.loggedOutMarkers ?? DEFAULT_LOGGED_OUT_MARKERS).find((value) => path.includes(value.toLowerCase()));
        if (marker) {
            return (
                `The saved login for "${runRecord.role}" has expired: the app sent the browser to ${path}. ` +
                `Save a fresh one with: qa-pilot login ${runRecord.role} --env ${runRecord.environment}, then run this again.`
            );
        }
    }
    if (startPage?.status === 401 || startPage?.status === 403) {
        return (
            `The start page ${runRecord.startPath} answered ${startPage.status}: ${runRecord.role ? `"${runRecord.role}"` : 'a visitor'} isn't allowed to open it. ` +
            'This is an environment problem (a missing permission or role, or data not set up), not something to test around. Fix it, or choose another role, then run this again.'
        );
    }
    return null;
}

/**
 * @param {{ startStatus?: number | null }} browser
 * @returns {{ warnings?: string[] }}
 */
function startWarnings(browser) {
    const status = browser.startStatus;
    if (status === 404) {
        return { warnings: ['The start page answered 404 (not found). Check the --start path.'] };
    }
    if (typeof status === 'number' && status >= 500) {
        return { warnings: [`The start page answered ${status} (a server error). The environment may be down or broken; check before testing.`] };
    }
    return {};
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
    for (const browser of [runRecord, ...(runRecord.extraBrowsers ?? [])]) {
        if (browser.session) {
            spawnSync(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${browser.session}`, 'close'], { cwd: runRecord.workspace, encoding: 'utf8' });
        }
        killGroup(browser.pid);
    }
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
