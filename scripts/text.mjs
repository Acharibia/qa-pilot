import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { chooseBrowsers, openRunBrowsers } from './lib/browser.mjs';

/**
 * Changes the test browser's text to check the app copes with translations, without the app
 * having any: "pseudo" makes every text about 40% longer and accented, between ⟦ and ⟧, so text
 * that is cut off, overflows, or never goes through translation stands out; "rtl" lays the page
 * out right to left. Locators by visible name stop matching while it is on, so use it for
 * looking (screenshots), then qa-pilot run reset to go back.
 *
 * Usage: qa-pilot text pseudo | rtl [--all | --browser <label>]
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const mode = positional[0];
    const run = openRunBrowsers(pluginRoot, flags.profile);
    if (!run) {
        return print({ ok: false, error: 'No run is open. Start one with qa-pilot run start.' });
    }
    if (mode === 'off') {
        return print({ ok: false, error: 'The text change lasts until the browser restarts: run qa-pilot run reset.' });
    }
    if (mode !== 'pseudo' && mode !== 'rtl') {
        return print({ ok: false, error: 'Use: qa-pilot text pseudo | rtl' });
    }
    const browsers = chooseBrowsers(run.sessions, flags);
    if (typeof browsers === 'string') {
        return print({ ok: false, error: browsers });
    }

    const { textScript } = createRequire(import.meta.url)(join(pluginRoot, 'templates', 'workspace', 'page-scripts.cjs'));
    const script = `(${textScript.toString()})(${JSON.stringify({ mode })});`;
    const results = browsers.map((browser) => ({
        browser: browser.label,
        ...run.runCode(browser.session, `async page => { await page.context().addInitScript({ content: ${JSON.stringify(script)} }); await page.reload({ waitUntil: 'load' }); return 'ok'; }`),
    }));
    const failed = results.find((result) => !result.ok);
    if (failed) {
        return print({ ok: false, error: failed.error });
    }
    run.runRecord.textMode = mode;
    run.save();
    return print({
        ok: true,
        mode,
        browsers: results.map((result) => result.browser),
        note: 'Look for text that is cut off, overlaps or overflows its box, and for text without ⟦ ⟧ (it never goes through translation). Names in locators have changed; take screenshots, then qa-pilot run reset.',
    });
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
