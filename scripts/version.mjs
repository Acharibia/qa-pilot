import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Prints the plugin's version and the versions of the Playwright packages it bundles.
 *
 * @param {{ pluginRoot: string }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot }) {
    const plugin = readJson(join(pluginRoot, '.claude-plugin', 'plugin.json'));
    console.log(`qa-pilot ${plugin?.version ?? 'unknown'}`);

    for (const name of ['@playwright/test', '@playwright/cli']) {
        const installed = readJson(join(pluginRoot, 'node_modules', ...name.split('/'), 'package.json'));
        console.log(`${name} ${installed?.version ?? 'not installed'}`);
    }

    return 0;
}

/**
 * @param {string} path
 * @returns {Record<string, any> | null}
 */
function readJson(path) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return null;
    }
}
