import { parseArgs } from './lib/args.mjs';
import { chooseBrowsers, openRunBrowsers, parseResult } from './lib/browser.mjs';

/** Roughly a slow mobile connection (Chrome's "Slow 3G"). */
const SLOW_CONNECTION = { latency: 400, downloadThroughput: Math.round((500 * 1024) / 8), uploadThroughput: Math.round((500 * 1024) / 8) };

/**
 * Simulates network trouble in the open run's browser, to check the app copes: says so, keeps
 * what was typed, doesn't save twice. Only for scenarios the tester approved.
 *
 * Usage:
 *   qa-pilot network offline | online
 *   qa-pilot network fail <url pattern> [--status 500] [--body "<response>"]   answer matching requests with an error
 *   qa-pilot network slow [<url pattern>] [--ms 3000]   delay matching requests, or slow the whole connection
 *   qa-pilot network reset                              undo all of it
 *   qa-pilot network status
 * Add --browser <label> or --all for extra browsers. URL patterns use globs such as "**\/api/cases*".
 * The next qa-pilot run reset also undoes everything.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const [action, pattern] = positional;
    const run = openRunBrowsers(pluginRoot, flags.profile);
    if (!run) {
        return print({ ok: false, error: 'No run is open. Start one with qa-pilot run start.' });
    }
    const { runRecord } = run;
    runRecord.network ??= [];

    if (action === 'status') {
        return print({ ok: true, network: runRecord.network });
    }
    const browsers = chooseBrowsers(run.sessions, flags);
    if (typeof browsers === 'string') {
        return print({ ok: false, error: browsers });
    }

    const results = [];
    for (const browser of browsers) {
        const outcome = simulate({ run, browser, action, pattern, flags });
        if (typeof outcome === 'string') {
            return print({ ok: false, error: outcome });
        }
        results.push({ browser: browser.label, ...outcome });
    }

    const failed = results.filter((result) => result.error);
    if (failed.length > 0) {
        return print({ ok: false, error: failed.map((result) => `${result.browser}: ${result.error}`).join('; ') });
    }
    run.save();
    return print({ ok: true, action, network: runRecord.network });
}

/**
 * @param {{ run: NonNullable<ReturnType<typeof openRunBrowsers>>, browser: { label: string, session: string }, action: string, pattern: string | undefined, flags: Record<string, string | true> }} options
 * @returns {{ error?: string } | string} an error string for wrong usage
 */
function simulate({ run, browser, action, pattern, flags }) {
    const { runRecord } = run;
    const remember = (entry) => runRecord.network.push({ browser: browser.label, ...entry });
    const errorOf = (output) => (parseResult(output).ok ? {} : { error: parseResult(output).error });

    switch (action) {
        case 'offline':
        case 'online': {
            const outcome = errorOf(run.cli(browser.session, 'network-state-set', action));
            runRecord.network = runRecord.network.filter((entry) => !(entry.kind === 'offline' && entry.browser === browser.label));
            if (action === 'offline' && !outcome.error) {
                remember({ kind: 'offline' });
            }
            return outcome;
        }
        case 'fail': {
            if (!pattern) {
                return 'Name the requests to fail: qa-pilot network fail "**/api/cases*" --status 500';
            }
            const status = typeof flags.status === 'string' ? flags.status : '500';
            const body = typeof flags.body === 'string' ? flags.body : JSON.stringify({ message: 'Simulated failure (QA Pilot)' });
            const outcome = errorOf(run.cli(browser.session, 'route', pattern, '--status', status, '--body', body, '--content-type', 'application/json'));
            if (!outcome.error) {
                remember({ kind: 'fail', pattern, status: Number(status) });
            }
            return outcome;
        }
        case 'slow': {
            const ms = Number(flags.ms) > 0 ? Number(flags.ms) : 3000;
            const code = pattern
                ? `async page => { await page.route(${JSON.stringify(pattern)}, async (route) => { await new Promise((done) => setTimeout(done, ${ms})); await route.fallback(); }); return 'ok'; }`
                : `async page => { const cdp = await page.context().newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, ...${JSON.stringify(SLOW_CONNECTION)} }); return 'ok'; }`;
            const outcome = run.runCode(browser.session, code);
            if (outcome.ok) {
                remember(pattern ? { kind: 'slow', pattern, ms } : { kind: 'slow-connection' });
            }
            return outcome.ok ? {} : { error: outcome.error };
        }
        case 'reset': {
            const mine = runRecord.network.filter((entry) => entry.browser === browser.label);
            for (const entry of mine.filter((item) => item.kind === 'fail')) {
                run.cli(browser.session, 'unroute', entry.pattern);
            }
            const outcome = run.runCode(
                browser.session,
                "async page => { await page.unrouteAll({ behavior: 'ignoreErrors' }); const cdp = await page.context().newCDPSession(page); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); return 'ok'; }",
            );
            run.cli(browser.session, 'network-state-set', 'online');
            runRecord.network = runRecord.network.filter((entry) => entry.browser !== browser.label);
            return outcome.ok ? {} : { error: outcome.error };
        }
        default:
            return 'Use: qa-pilot network offline | online | fail <pattern> | slow [<pattern>] | reset | status';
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
