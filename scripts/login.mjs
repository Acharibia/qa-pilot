import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { createSessionProbe, watchLogin } from './lib/login-watch.mjs';
import {
    DEFAULT_LOGGED_OUT_MARKERS,
    environmentUrl,
    loadProfile,
    ProfileError,
    resolveEnvironment,
    resolveRole,
    sessionPath,
} from './lib/profile.mjs';
import { BROWSER_APP_NAME, bringBrowserToFront, checkSession, loadChromium, parseViewport } from './lib/session.mjs';

const DEFAULT_TIMEOUT_MINUTES = 10;

/**
 * Opens a visible Chromium window on the role's login page and lets the tester log in by
 * hand (SSO and MFA included). When the role has a check page, the window closes by itself
 * once the tester is logged in; otherwise, or as a fallback, closing the window saves the
 * session. The session's contents are never printed.
 *
 * Usage: qa-pilot login [role] [--env name] [--profile path] [--timeout minutes] [--json]
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const output = createOutput(flags.json === true);

    let profile;
    let environmentName;
    let environment;
    let roleName;
    let role;
    try {
        ({ profile } = loadProfile(flags.profile));
        ({ name: environmentName, environment } = resolveEnvironment(profile, flags.env));
        ({ name: roleName, role } = resolveRole(profile, positional[0]));
    } catch (error) {
        if (error instanceof ProfileError) {
            return output.fail(error.message);
        }
        throw error;
    }

    const timeoutMinutes = Number(flags.timeout) > 0 ? Number(flags.timeout) : DEFAULT_TIMEOUT_MINUTES;
    const sessionFile = sessionPath(profile.app, environmentName, roleName);
    const loginUrl = environmentUrl(environment, role.login_url ?? '/');
    // Without an explicit check page, "logged in" can't be told apart from a public page,
    // so the tester closes the window themselves.
    const canAutoClose = Boolean(role.check?.url);

    output.progress(
        `A browser window ("${BROWSER_APP_NAME}") is opening on ${loginUrl}.\n` +
            (canAutoClose
                ? `Log in as "${roleName}" on ${environmentName}; the window closes by itself once you're in.`
                : `Log in as "${roleName}" on ${environmentName}, then close the window to save the session.`) +
            ` (Waiting up to ${timeoutMinutes} minutes.)`,
    );

    mkdirSync(dirname(sessionFile), { recursive: true, mode: 0o700 });
    const browser = await loadChromium(pluginRoot).launch({ headless: false });
    const context = await browser.newContext({ viewport: parseViewport(profile.viewport) });
    const page = await context.newPage();

    const watcher = watchLogin({
        browser,
        context,
        timeoutMs: timeoutMinutes * 60_000,
        loggedOutMarkers: role.check?.logged_out_if_url_contains ?? DEFAULT_LOGGED_OUT_MARKERS,
        probe: canAutoClose
            ? createSessionProbe({ pluginRoot, probeFile: `${sessionFile}.probe`, environment, role, viewport: profile.viewport })
            : undefined,
    });

    await page.goto(loginUrl, { waitUntil: 'domcontentloaded' }).catch((error) => {
        output.progress(`Could not open ${loginUrl}: ${error.message.split('\n')[0]}. Navigate there in the window.`);
    });
    bringBrowserToFront();

    const { reason, state } = await watcher.outcome;
    if (reason === 'logged-in') {
        output.progress('✓ Logged in; closing the window.');
    }
    await browser.close().catch(() => {});

    if (!state || (state.cookies.length === 0 && state.origins.length === 0)) {
        return output.fail(
            reason === 'timeout'
                ? `Nothing was saved: the window was open for ${timeoutMinutes} minutes without a login.`
                : 'Nothing was saved: the browser held no cookies or storage when it closed.',
        );
    }

    const candidateFile = `${sessionFile}.new`;
    writeFileSync(candidateFile, JSON.stringify(state), { mode: 0o600 });
    chmodSync(candidateFile, 0o600);

    const status = await checkSession({ pluginRoot, sessionFile: candidateFile, environment, role, viewport: profile.viewport });
    const hadSession = existsSync(sessionFile);
    const isSaved = status.status === 'valid' || !hadSession;

    // A login that didn't work never replaces one that may still work. With nothing saved
    // before, it is kept so the tester can fix the profile's check and recheck without logging in again.
    if (isSaved) {
        renameSync(candidateFile, sessionFile);
    } else {
        rmSync(candidateFile, { force: true });
    }

    return output.done({
        app: profile.app,
        environment: environmentName,
        role: roleName,
        saved: isSaved,
        keptPrevious: !isSaved,
        endedBy: reason,
        check: status,
    });
}

/**
 * @param {boolean} asJson
 */
function createOutput(asJson) {
    return {
        /** @param {string} message */
        progress(message) {
            if (!asJson) {
                console.log(message);
            }
        },
        /** @param {string} message */
        fail(message) {
            if (asJson) {
                console.log(JSON.stringify({ saved: false, error: message }));
            } else {
                console.error(`✗ ${message}`);
            }
            return 1;
        },
        /** @param {Record<string, any>} result */
        done(result) {
            if (asJson) {
                console.log(JSON.stringify(result));
                return result.check.status === 'valid' ? 0 : 1;
            }
            if (result.check.status === 'valid') {
                console.log(`✓ Session saved for "${result.role}" on ${result.environment}.`);
                console.log(`✓ Checked: logged in at ${result.check.landedOn}`);
                return 0;
            }
            const why = result.endedBy === 'timeout' ? 'time ran out before you logged in; ' : '';
            console.log(`✗ The login didn't work: ${why}${result.check.reason ?? result.check.status}.`);
            console.log(
                result.keptPrevious
                    ? '  The login saved earlier was kept.'
                    : '  It was saved anyway, so if the profile check is wrong you can fix it and run: qa-pilot session',
            );
            return 1;
        },
    };
}
