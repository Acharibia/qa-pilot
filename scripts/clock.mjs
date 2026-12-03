import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { chooseBrowsers, openRunBrowsers } from './lib/browser.mjs';
import { loadProfile, ProfileError, sourceRepositoryFor } from './lib/profile.mjs';

/**
 * Moves time, to test deadlines, expiry and "after N days" rules without waiting.
 *
 * Usage:
 *   qa-pilot clock set <date-time> [--frozen] [--no-reload] [--all | --browser <label>] [--server]
 *   qa-pilot clock forward <duration> [--all | --browser <label>] [--server]    e.g. 90m, 2h, 3d, 1w
 *   qa-pilot clock reset --server                                               put the app's clock back
 *   qa-pilot clock status
 *
 * The browser's clock (Date, timers) only changes what the page's own scripts think the time is:
 * date pickers, countdowns, "today" defaults. Rules the server checks (a deadline that passed, an
 * expired invite) need the app's clock moved too, which only works if the app has a way to do it
 * on test environments: server_clock in qa-pilot.yml names the commands. --server runs them.
 * A browser's clock goes back to normal with the next qa-pilot run reset.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const [action, value] = positional;
    const run = openRunBrowsers(pluginRoot, flags.profile);
    if (!run) {
        return print({ ok: false, error: 'No run is open. Start one with qa-pilot run start.' });
    }
    const { runRecord } = run;

    if (action === 'status') {
        return print({ ok: true, clock: runRecord.clock ?? null, serverClock: runRecord.serverClock ?? null });
    }

    let profile;
    try {
        ({ profile } = loadProfile(run.profileFile));
    } catch (error) {
        if (error instanceof ProfileError) {
            return print({ ok: false, error: error.message });
        }
        throw error;
    }

    if (action === 'reset') {
        if (flags.server !== true) {
            return print({ ok: false, error: "A browser's clock goes back to normal with qa-pilot run reset. To put the app's own clock back: qa-pilot clock reset --server" });
        }
        const ran = runServerCommand(profile, run.profileFile, 'reset', null);
        if (!ran.ok) {
            return print(ran);
        }
        runRecord.serverClock = null;
        run.save();
        return print({ ok: true, serverClock: null, output: ran.output });
    }

    if (action !== 'set' && action !== 'forward') {
        return print({ ok: false, error: 'Use: qa-pilot clock set <date-time> | forward <duration> | reset --server | status' });
    }
    const browsers = chooseBrowsers(run.sessions, flags);
    if (typeof browsers === 'string') {
        return print({ ok: false, error: browsers });
    }

    let target;
    if (action === 'set') {
        target = new Date(value ?? '');
        if (Number.isNaN(target.getTime())) {
            return print({ ok: false, error: 'Give a date and time, e.g. 2027-01-31T23:59 (local time) or 2027-01-31T23:59:00Z' });
        }
    } else {
        const milliseconds = parseDuration(value);
        if (milliseconds === null) {
            return print({ ok: false, error: 'Give a duration, e.g. 90m, 2h, 3d, 1w or 00:30:00' });
        }
        const from = runRecord.clock?.time ? new Date(runRecord.clock.time) : new Date();
        target = new Date(from.getTime() + milliseconds);
    }

    const frozen = flags.frozen === true || (action === 'forward' && runRecord.clock?.frozen === true);
    const reload = flags['no-reload'] !== true;
    const results = [];
    for (const browser of browsers) {
        const isInstalled = Boolean(runRecord.clock?.sessions?.includes(browser.session));
        const code = clockCode({ action, target, frozen, reload, isInstalled, milliseconds: action === 'forward' ? parseDuration(value) : null });
        const result = run.runCode(browser.session, code);
        results.push({ browser: browser.label, ...(result.ok ? { now: result.value } : { error: result.error }) });
    }
    const failed = results.filter((result) => result.error);
    if (failed.length === results.length) {
        return print({ ok: false, error: `Could not move the clock: ${failed[0].error}` });
    }

    runRecord.clock = {
        time: target.toISOString(),
        frozen,
        sessions: [...new Set([...(runRecord.clock?.sessions ?? []), ...browsers.map((browser) => browser.session)])],
    };

    let server = null;
    if (flags.server === true) {
        server = runServerCommand(profile, run.profileFile, 'set', target);
        if (server.ok) {
            runRecord.serverClock = target.toISOString();
        }
    }
    run.save();

    return print({
        ok: true,
        time: target.toISOString(),
        frozen,
        browsers: results,
        ...(server ? { server } : { note: "Only the browser's clock moved. Rules the server checks need --server (see server_clock in qa-pilot.yml)." }),
    });
}

/**
 * The run-code that moves one browser's clock. Installing Playwright's fake clock replaces Date
 * and timers for this page and every page it opens next.
 *
 * @param {{ action: string, target: Date, frozen: boolean, reload: boolean, isInstalled: boolean, milliseconds: number | null }} options
 * @returns {string}
 */
function clockCode({ action, target, frozen, reload, isInstalled, milliseconds }) {
    const time = JSON.stringify(target.toISOString());
    const steps = [];
    if (action === 'forward' && isInstalled && !frozen) {
        // Runs the timers that fall due on the way, as real waiting would.
        steps.push(`await page.clock.fastForward(${milliseconds});`);
    } else {
        if (!isInstalled) {
            steps.push(`await page.clock.install({ time: new Date(${time}) });`);
        }
        steps.push(frozen ? `await page.clock.setFixedTime(new Date(${time}));` : `await page.clock.setSystemTime(new Date(${time}));`);
    }
    if (reload) {
        steps.push("await page.reload({ waitUntil: 'load' });");
    }
    steps.push('return await page.evaluate(() => new Date().toString());');
    return `async page => { ${steps.join(' ')} }`;
}

/**
 * Runs the profile's command to set or reset the app's own clock.
 *
 * @param {Record<string, any>} profile
 * @param {string} profileFile
 * @param {'set' | 'reset'} which
 * @param {Date | null} target
 * @returns {{ ok: boolean, output?: string, error?: string, command?: string }}
 */
function runServerCommand(profile, profileFile, which, target) {
    const template = profile.server_clock?.[which];
    if (typeof template !== 'string' || template.trim() === '') {
        return {
            ok: false,
            error:
                `qa-pilot.yml has no server_clock.${which} command, so the app's own clock can't be moved. ` +
                "The app needs a way to fake its time on test environments; ask its developers, then add the commands to server_clock.",
        };
    }
    const command = target ? template.replaceAll('{time}', target.toISOString()) : template;
    const cwd = profile.server_clock.cwd ? sourceRepositoryFor({ source: { repo: profile.server_clock.cwd } }, profileFile) : (sourceRepositoryFor(profile, profileFile) ?? dirname(profileFile));
    const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: 60_000 });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-5).join('\n');
    if (result.error || result.status !== 0) {
        return { ok: false, command, error: `The command failed: ${result.error?.message ?? output}` };
    }
    return { ok: true, command, output };
}

/**
 * @param {string | undefined} text e.g. 90m, 2h, 3d, 1w, 45s or 00:30:00
 * @returns {number | null} milliseconds
 */
export function parseDuration(text) {
    const value = String(text ?? '').trim();
    const clock = /^(\d+):(\d{2}):(\d{2})$/.exec(value);
    if (clock) {
        return ((Number(clock[1]) * 60 + Number(clock[2])) * 60 + Number(clock[3])) * 1000;
    }
    const units = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
    const match = /^(\d+(?:\.\d+)?)\s*([smhdw])$/i.exec(value);
    return match ? Math.round(Number(match[1]) * units[match[2].toLowerCase()]) : null;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
