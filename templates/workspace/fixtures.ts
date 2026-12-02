// Managed by QA Pilot: rewritten at the start of every run, so changes here are lost.
import { appendFileSync } from 'node:fs';
import { test as base, expect, type Request } from '@playwright/test';

export { expect };

const list = (value: string | undefined) => (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
const allowedOrigins = list(process.env.QA_PILOT_ALLOWED_ORIGINS);
const forbiddenHosts = list(process.env.QA_PILOT_FORBIDDEN_HOSTS).map((host) => host.toLowerCase().replace(/^\*\./, ''));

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
 * Every test starts on its start page, already logged in through the saved session.
 * The browser never opens a forbidden host (such as production), and the page never
 * navigates away from the app's allowed origins.
 */
export const test = base.extend<{ startPath: string }>({
    // Each generated test file sets its feature's start page with test.use({ startPath: '…' }).
    startPath: [process.env.QA_PILOT_START_PATH ?? '/', { option: true }],

    page: async ({ page, startPath }, use) => {
        await page.context().route('**/*', async (route) => {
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

        await page.goto(startPath);
        await use(page);
    },
});
