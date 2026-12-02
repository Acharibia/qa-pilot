import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { DEFAULT_LOGGED_OUT_MARKERS } from './profile.mjs';
import { checkSession } from './session.mjs';

const SNAPSHOT_INTERVAL_MS = 1_000;
const PROBE_INTERVAL_MS = 2_000;

/**
 * @typedef {{ reason: 'logged-in' | 'closed' | 'timeout', state: any }} LoginOutcome
 */

/**
 * Watches a browser while the tester logs in by hand, keeping the latest storage state.
 * It finishes when the tester closes the window, when time runs out, or, when `probe` is
 * given, as soon as a page outside the login pages passes the probe.
 *
 * @param {{
 *   browser: import('@playwright/test').Browser,
 *   context: import('@playwright/test').BrowserContext,
 *   timeoutMs: number,
 *   loggedOutMarkers?: string[],
 *   probe?: (state: any) => Promise<boolean>,
 * }} options
 * @returns {{ outcome: Promise<LoginOutcome>, stop: () => void }}
 */
export function watchLogin({ browser, context, timeoutMs, loggedOutMarkers = DEFAULT_LOGGED_OUT_MARKERS, probe }) {
    /** @type {any} */
    let latestState = null;
    let isFinished = false;
    let isProbing = false;
    let lastProbedUrl = '';
    /** @type {(outcome: LoginOutcome) => void} */
    let resolveOutcome;
    const outcome = new Promise((resolve) => (resolveOutcome = resolve));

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

    /** @param {LoginOutcome['reason']} reason */
    const finish = async (reason) => {
        if (isFinished) {
            return;
        }
        if (reason !== 'logged-in') {
            await snapshot();
        }
        isFinished = true;
        clearInterval(snapshotTimer);
        clearInterval(probeTimer);
        clearTimeout(deadline);
        resolveOutcome({ reason, state: latestState });
    };

    const tryProbe = async () => {
        if (!probe || isFinished || isProbing) {
            return;
        }
        const page = context.pages()[0];
        if (!page) {
            return;
        }
        const url = page.url();
        const path = safePath(url);
        if (!path || url === lastProbedUrl || loggedOutMarkers.some((marker) => path.includes(marker.toLowerCase()))) {
            return;
        }
        isProbing = true;
        lastProbedUrl = url;
        try {
            await snapshot();
            if (latestState && !isFinished && (await probe(latestState))) {
                await finish('logged-in');
            }
        } finally {
            isProbing = false;
        }
    };

    const watchPage = (page) => {
        page.on('close', () => context.pages().length === 0 && finish('closed'));
        page.on('framenavigated', (frame) => frame === page.mainFrame() && tryProbe());
    };
    context.pages().forEach(watchPage);
    context.on('page', watchPage);
    browser.on('disconnected', () => finish('closed'));

    const snapshotTimer = setInterval(snapshot, SNAPSHOT_INTERVAL_MS);
    // Single-page apps change the URL without a navigation event, so probe on a timer too.
    const probeTimer = setInterval(tryProbe, PROBE_INTERVAL_MS);
    // unref: a pending timeout must not keep the process alive once the login is saved.
    const deadline = setTimeout(() => finish('timeout'), timeoutMs);
    deadline.unref();

    return { outcome, stop: () => finish('closed') };
}

/**
 * Builds a probe that checks a storage state the same way `qa-pilot session` does, through
 * a temporary file only the tester can read.
 *
 * @param {{
 *   pluginRoot: string,
 *   probeFile: string,
 *   environment: import('./profile.mjs').Environment,
 *   role: import('./profile.mjs').Role,
 *   viewport?: string,
 * }} options
 * @returns {(state: any) => Promise<boolean>}
 */
export function createSessionProbe({ pluginRoot, probeFile, environment, role, viewport }) {
    return async (state) => {
        writeFileSync(probeFile, JSON.stringify(state), { mode: 0o600 });
        chmodSync(probeFile, 0o600);
        try {
            const status = await checkSession({ pluginRoot, sessionFile: probeFile, environment, role, viewport });
            return status.status === 'valid';
        } finally {
            rmSync(probeFile, { force: true });
        }
    };
}

/**
 * @param {string} url
 * @returns {string | null}
 */
function safePath(url) {
    try {
        const parsed = new URL(url);
        return parsed.protocol.startsWith('http') ? parsed.pathname.toLowerCase() : null;
    } catch {
        return null;
    }
}
