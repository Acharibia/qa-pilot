import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DEFAULT_LOGGED_OUT_MARKERS, environmentUrl } from './profile.mjs';

/**
 * Loads Playwright's Chromium from the plugin's own node_modules.
 *
 * @param {string} pluginRoot
 * @returns {import('@playwright/test').BrowserType}
 */
export function loadChromium(pluginRoot) {
    const require = createRequire(join(pluginRoot, 'package.json'));
    return require('@playwright/test').chromium;
}

/** What the browser Playwright installs is called on screen. */
export const BROWSER_APP_NAME = 'Google Chrome for Testing';

/**
 * Brings the visible test browser in front of other windows, so the tester doesn't have
 * to hunt for it (macOS opens it behind the terminal, and Stage Manager tucks it aside).
 */
export function bringBrowserToFront() {
    if (process.platform === 'darwin') {
        spawnSync('osascript', ['-e', `tell application "${BROWSER_APP_NAME}" to activate`], { timeout: 5_000 });
    }
}

/**
 * @param {string | undefined} viewport e.g. "1440x900"
 * @returns {{ width: number, height: number }}
 */
export function parseViewport(viewport) {
    const [width, height] = String(viewport ?? '1440x900').split('x').map(Number);
    return { width, height };
}

/**
 * @typedef {{
 *   status: 'missing' | 'valid' | 'expired' | 'error',
 *   savedAt?: string,
 *   ageHours?: number,
 *   checkedUrl?: string,
 *   landedOn?: string,
 *   reason?: string,
 * }} SessionStatus
 */

/**
 * Opens the role's check page headlessly with the saved session and decides whether the
 * session still works: it is expired when the app sends the browser to a login page, or
 * when the role's logged-in text is not on the page.
 *
 * @param {{
 *   pluginRoot: string,
 *   sessionFile: string,
 *   environment: import('./profile.mjs').Environment,
 *   role: import('./profile.mjs').Role,
 *   viewport?: string,
 * }} options
 * @returns {Promise<SessionStatus>}
 */
export async function checkSession({ pluginRoot, sessionFile, environment, role, viewport }) {
    if (!existsSync(sessionFile)) {
        return { status: 'missing' };
    }

    const savedAt = statSync(sessionFile).mtime;
    const ageHours = Math.round(((Date.now() - savedAt.getTime()) / 36e5) * 10) / 10;
    const checkedUrl = environmentUrl(environment, role.check?.url ?? '/');
    const markers = role.check?.logged_out_if_url_contains ?? DEFAULT_LOGGED_OUT_MARKERS;

    const browser = await loadChromium(pluginRoot).launch({ headless: true });
    try {
        const context = await browser.newContext({ storageState: sessionFile, viewport: parseViewport(viewport) });
        const page = await context.newPage();
        await page.goto(checkedUrl, { waitUntil: 'load', timeout: 30_000 });
        const isOnLoginPage = (url) => markers.some((value) => url.pathname.toLowerCase().includes(value.toLowerCase()));
        // Single-page apps may redirect to the login page after the page has loaded, so give
        // them a moment (Playwright advises against waiting for network idle).
        await page.waitForURL(isOnLoginPage, { timeout: 2_000 }).catch(() => {});

        const landedOn = page.url();
        const landedPath = new URL(landedOn).pathname.toLowerCase();
        const marker = markers.find((value) => landedPath.includes(value.toLowerCase()));
        const base = { savedAt: savedAt.toISOString(), ageHours, checkedUrl, landedOn };

        if (marker) {
            return { ...base, status: 'expired', reason: `the app sent the browser to a login page (${landedPath})` };
        }
        if (role.check?.logged_in_text) {
            const isVisible = await page
                .getByText(role.check.logged_in_text, { exact: false })
                .first()
                .isVisible()
                .catch(() => false);
            if (!isVisible) {
                return { ...base, status: 'expired', reason: `"${role.check.logged_in_text}" is not on the page` };
            }
        }
        return { ...base, status: 'valid' };
    } catch (error) {
        return { status: 'error', savedAt: savedAt.toISOString(), ageHours, checkedUrl, reason: error.message.split('\n')[0] };
    } finally {
        await browser.close();
    }
}
