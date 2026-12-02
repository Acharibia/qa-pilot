import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { environmentUrl, loadProfile, ProfileError, resolveEnvironment, resolveRole, sessionPath } from './lib/profile.mjs';
import { checkSession, loadChromium, parseViewport } from './lib/session.mjs';

const DEFAULT_TIMEOUT_MINUTES = 10;
const SNAPSHOT_INTERVAL_MS = 1_000;

/**
 * Opens a visible Chromium window on the role's login page, lets the tester log in by hand
 * (SSO and MFA included), and saves the session when they close the window. The session's
 * contents are never printed.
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

    output.progress(
        `A Chromium window is opening on ${loginUrl}.\n` +
            `Log in as "${roleName}" on ${environmentName}, then close the window to save the session ` +
            `(waiting up to ${timeoutMinutes} minutes).`,
    );

    const browser = await loadChromium(pluginRoot).launch({ headless: false });
    const context = await browser.newContext({ viewport: parseViewport(profile.viewport) });
    const page = await context.newPage();

    /** @type {any} */
    let latestState = null;
    let isFinished = false;
    const snapshot = async () => {
        if (isFinished) {
            return;
        }
        try {
            latestState = await context.storageState({ indexedDB: true });
        } catch {
            // The window is closing; keep the last good snapshot.
        }
    };

    const finished = new Promise((resolveFinished) => {
        const finish = async (reason) => {
            if (isFinished) {
                return;
            }
            await snapshot();
            isFinished = true;
            resolveFinished(reason);
        };
        context.on('page', (newPage) => newPage.on('close', () => context.pages().length === 0 && finish('closed')));
        page.on('close', () => context.pages().length === 0 && finish('closed'));
        browser.on('disconnected', () => finish('closed'));
        // unref: a pending timeout must not keep the process alive once the login is saved.
        setTimeout(() => finish('timeout'), timeoutMinutes * 60_000).unref();
    });

    const ticker = setInterval(snapshot, SNAPSHOT_INTERVAL_MS);
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded' }).catch((error) => {
        output.progress(`Could not open ${loginUrl}: ${error.message.split('\n')[0]}. Navigate there in the window.`);
    });

    const reason = await finished;
    clearInterval(ticker);
    await browser.close().catch(() => {});

    if (!latestState || (latestState.cookies.length === 0 && latestState.origins.length === 0)) {
        return output.fail(
            reason === 'timeout'
                ? `Nothing was saved: the window was open for ${timeoutMinutes} minutes without a login.`
                : 'Nothing was saved: the browser held no cookies or storage when it closed.',
        );
    }

    mkdirSync(dirname(sessionFile), { recursive: true, mode: 0o700 });
    const candidateFile = `${sessionFile}.new`;
    writeFileSync(candidateFile, JSON.stringify(latestState), { mode: 0o600 });
    chmodSync(candidateFile, 0o600);

    const status = await checkSession({ pluginRoot, sessionFile: candidateFile, environment, role, viewport: profile.viewport });
    const hadSession = existsSync(sessionFile);

    // A login that didn't work never replaces one that may still work. With nothing saved
    // before, it is kept so the tester can fix the profile's check and recheck without logging in again.
    if (status.status === 'valid' || !hadSession) {
        renameSync(candidateFile, sessionFile);
    } else {
        rmSync(candidateFile, { force: true });
    }

    return output.done({
        app: profile.app,
        environment: environmentName,
        role: roleName,
        saved: status.status === 'valid' || !hadSession,
        keptPrevious: status.status !== 'valid' && hadSession,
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
            const why = result.endedBy === 'timeout' ? 'time ran out before the window was closed; ' : '';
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
