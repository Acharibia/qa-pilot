// Managed by QA Pilot: rewritten at the start of every run, so changes here are lost.
import { appendFileSync, writeFileSync } from 'node:fs';
import { test as base, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { privacyScript, speedScript, textScript } from './page-scripts.cjs';

export { expect };

const list = (value: string | undefined) => (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
const allowedOrigins = list(process.env.QA_PILOT_ALLOWED_ORIGINS);
const forbiddenHosts = list(process.env.QA_PILOT_FORBIDDEN_HOSTS).map((host) => host.toLowerCase().replace(/^\*\./, ''));
const hiddenSelectors: string[] = JSON.parse(process.env.QA_PILOT_HIDE_SELECTORS || '[]');
const privacy: { selectors: string[] } | null = JSON.parse(process.env.QA_PILOT_PRIVACY || 'null');
const textMode = process.env.QA_PILOT_TEXT_MODE as 'pseudo' | 'rtl' | undefined;

function isForbiddenHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    return forbiddenHosts.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

function isTopLevelNavigation(request: Request): boolean {
    try {
        return request.isNavigationRequest() && request.frame().parentFrame() === null;
    } catch {
        // Service-worker requests have no frame.
        return false;
    }
}

function recordBlocked(reason: string, url: string): void {
    const line = JSON.stringify({ at: new Date().toISOString(), reason, url });
    if (process.env.QA_PILOT_BLOCKED_LOG) {
        appendFileSync(process.env.QA_PILOT_BLOCKED_LOG, `${line}\n`);
    }
    console.warn(`[qa-pilot] blocked ${reason}: ${url}`);
}

/**
 * Keeps a browser context inside the app (no forbidden hosts, no navigation away from the
 * allowed origins) and hides development overlays.
 */
async function prepareContext(context: BrowserContext): Promise<void> {
    // How fast each page loads, read by qa-pilot evidence finish.
    await context.addInitScript(speedScript);
    if (privacy) {
        // Email addresses, phone numbers and the profile's private elements are covered in screenshots and videos.
        await context.addInitScript(privacyScript, privacy);
    }
    if (textMode) {
        await context.addInitScript(textScript, { mode: textMode });
    }

    await context.route('**/*', async (route) => {
        const request = route.request();
        let url: URL;
        try {
            url = new URL(request.url());
        } catch {
            return route.fallback();
        }
        if (!url.protocol.startsWith('http')) {
            return route.fallback();
        }
        if (isForbiddenHost(url.hostname)) {
            recordBlocked('request to a forbidden host', url.href);
            return route.abort('blockedbyclient');
        }
        if (allowedOrigins.length > 0 && isTopLevelNavigation(request) && !allowedOrigins.includes(url.origin)) {
            recordBlocked('navigation outside the app', url.href);
            return route.abort('blockedbyclient');
        }
        return route.fallback();
    });

    if (hiddenSelectors.length > 0) {
        // Development overlays (such as Herd's badge) cover the app's buttons and clash with its names; tests never see them.
        await context.addInitScript((css: string) => {
            const add = () => {
                if (document.getElementById('qa-pilot-hidden')) {
                    return;
                }
                const style = document.createElement('style');
                style.id = 'qa-pilot-hidden';
                style.textContent = css;
                (document.head ?? document.documentElement).appendChild(style);
            };
            if (document.documentElement) {
                add();
            } else {
                document.addEventListener('DOMContentLoaded', add);
            }
        }, `${hiddenSelectors.join(',\n')} { display: none !important; }`);
    }
}

/** Saved logins by role, for tests where a second person acts at the same time. */
const savedLogins: Record<string, string> = JSON.parse(process.env.QA_PILOT_SESSIONS || '{}');

type QaPilotFixtures = {
    startPath: string;
    /** Opens another browser, logged in as the role (the same role works too), on a page of the app. */
    asRole: (role: string, path?: string) => Promise<Page>;
};

/**
 * Every test starts on its start page, already logged in through the saved session.
 * The browser never opens a forbidden host (such as production), and the page never
 * navigates away from the app's allowed origins.
 */
export const test = base.extend<QaPilotFixtures>({
    // Each generated test file sets its feature's start page with test.use({ startPath: '…' }).
    startPath: [process.env.QA_PILOT_START_PATH ?? '/', { option: true }],

    page: async ({ page, startPath }, use) => {
        await prepareContext(page.context());
        const response = await page.goto(startPath);
        if (process.env.QA_PILOT_START_FILE) {
            // QA Pilot reads this to tell a missing permission or an expired login from a working start page.
            writeFileSync(process.env.QA_PILOT_START_FILE, JSON.stringify({ status: response?.status() ?? null, url: page.url() }));
        }
        await use(page);
    },

    asRole: async ({ browser, baseURL, viewport, startPath }, use) => {
        const contexts: BrowserContext[] = [];
        await use(async (role: string, path?: string) => {
            const storageState = savedLogins[role];
            if (!storageState) {
                throw new Error(`No saved login for "${role}" on this environment. Save one with: qa-pilot login ${role}`);
            }
            const context = await browser.newContext({ baseURL, viewport, storageState });
            contexts.push(context);
            await prepareContext(context);
            const page = await context.newPage();
            await page.goto(path ?? startPath);
            return page;
        });
        await Promise.all(contexts.map((context) => context.close()));
    },
});
