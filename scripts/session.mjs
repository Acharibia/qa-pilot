import { parseArgs } from './lib/args.mjs';
import { loadProfile, ProfileError, resolveEnvironment, resolveRole, sessionPath } from './lib/profile.mjs';
import { checkSession } from './lib/session.mjs';

/**
 * Reports whether the saved sessions still work.
 *
 * Usage: qa-pilot session [role] [--all] [--env name] [--profile path] [--json]
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>} 0 when every checked session is valid
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const asJson = flags.json === true;

    let profile;
    let environmentName;
    let environment;
    /** @type {string[]} */
    let roleNames;
    try {
        ({ profile } = loadProfile(flags.profile));
        ({ name: environmentName, environment } = resolveEnvironment(profile, flags.env));
        roleNames = flags.all === true ? Object.keys(profile.roles ?? {}) : [resolveRole(profile, positional[0]).name];
    } catch (error) {
        if (!(error instanceof ProfileError)) {
            throw error;
        }
        console.log(asJson ? JSON.stringify({ error: error.message }) : `✗ ${error.message}`);
        return 1;
    }

    const results = [];
    for (const roleName of roleNames) {
        const status = await checkSession({
            pluginRoot,
            sessionFile: sessionPath(profile.app, environmentName, roleName),
            environment,
            role: profile.roles[roleName],
            viewport: profile.viewport,
        });
        results.push({ role: roleName, ...status });
    }

    if (asJson) {
        console.log(JSON.stringify({ app: profile.app, environment: environmentName, sessions: results }));
    } else {
        for (const result of results) {
            console.log(describe(result, environmentName));
        }
    }

    return results.every((result) => result.status === 'valid') ? 0 : 1;
}

/**
 * @param {{ role: string } & import('./lib/session.mjs').SessionStatus} result
 * @param {string} environmentName
 * @returns {string}
 */
function describe(result, environmentName) {
    const label = `"${result.role}" on ${environmentName}`;
    switch (result.status) {
        case 'missing':
            return `✗ ${label}: no saved login (run: qa-pilot login ${result.role})`;
        case 'valid':
            return `✓ ${label}: logged in (saved ${result.ageHours} h ago)`;
        case 'expired':
            return `✗ ${label}: expired, ${result.reason} (run: qa-pilot login ${result.role})`;
        default:
            return `✗ ${label}: could not check, ${result.reason}`;
    }
}
