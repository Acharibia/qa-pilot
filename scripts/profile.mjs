import { copyFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { DEFAULT_PROFILE_FILE, hiddenSelectorsFor, loadProfile, ProfileError, sessionPath } from './lib/profile.mjs';

/**
 * Usage:
 *   qa-pilot profile init [--profile path]      copy the template to ./qa-pilot.yml
 *   qa-pilot profile validate [--profile path]  check the profile and list problems
 *   qa-pilot profile show [--profile path]      summarise environments, roles and saved logins
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const action = positional[0] ?? 'show';

    if (action === 'init') {
        const target = resolve(typeof flags.profile === 'string' ? flags.profile : DEFAULT_PROFILE_FILE);
        if (existsSync(target)) {
            console.error(`✗ ${target} already exists; edit it instead.`);
            return 1;
        }
        copyFileSync(join(pluginRoot, 'templates', 'qa-pilot.yml'), target);
        console.log(`✓ Created ${target}`);
        return 0;
    }

    let loaded;
    try {
        loaded = loadProfile(flags.profile);
    } catch (error) {
        if (error instanceof ProfileError) {
            console.error(`✗ ${error.message}`);
            return 1;
        }
        throw error;
    }

    if (action === 'validate') {
        console.log(`✓ ${loaded.path} is valid`);
        return 0;
    }

    if (action !== 'show') {
        console.error(`Unknown action "${action}". Use init, validate or show.`);
        return 2;
    }

    const { profile } = loaded;
    console.log(`${profile.name ?? profile.app} (${profile.app}) from ${loaded.path}\n`);
    console.log('Environments:');
    for (const [name, environment] of Object.entries(profile.environments)) {
        console.log(`  ${name.padEnd(10)} ${environment.url}${environment.default ? '  (default)' : ''}`);
    }
    if (profile.forbidden_hosts?.length) {
        console.log(`  never tested: ${profile.forbidden_hosts.join(', ')}`);
    }

    console.log('\nRoles and saved logins:');
    const roles = Object.entries(profile.roles ?? {});
    if (roles.length === 0) {
        console.log('  none: the app is tested without logging in');
    } else if (roles.length === 1) {
        console.log('  (only one role: permission checks need a second login, for a role that should NOT have access)');
    }
    for (const [roleName, role] of roles) {
        const saved = Object.keys(profile.environments)
            .map((environmentName) => {
                const file = sessionPath(profile.app, environmentName, roleName);
                if (!existsSync(file)) {
                    return null;
                }
                const ageHours = Math.round((Date.now() - statSync(file).mtimeMs) / 36e5);
                return `${environmentName} (saved ${ageHours} h ago)`;
            })
            .filter(Boolean);
        const isDefault = roleName === profile.default_role ? ' (default)' : '';
        console.log(`  ${roleName}${isDefault}: ${role.description ?? ''}`);
        console.log(`    logins: ${saved.length > 0 ? saved.join(', ') : 'none saved yet'}`);
    }

    for (const [label, items] of [
        ['Do not touch', profile.do_not_touch],
        ['Known quirks', profile.quirks],
        ['Allowed without asking', profile.allow_without_asking],
        ['Hidden in the test browser', hiddenSelectorsFor(profile)],
        ['Requests left out of the evidence (besides development tooling)', profile.ignore_requests],
    ]) {
        if (items?.length) {
            console.log(`\n${label}:\n${items.map((item) => `  - ${item}`).join('\n')}`);
        }
    }
    return 0;
}
