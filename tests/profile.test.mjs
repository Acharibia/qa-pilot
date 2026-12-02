import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isForbiddenHost, loadProfile, ProfileError, resolveEnvironment, resolveRole, validateProfile } from '../scripts/lib/profile.mjs';

const validProfile = () => ({
    app: 'agorro',
    environments: {
        local: { url: 'http://league.test' },
        staging: { url: 'https://staging.agorro.dev', default: true },
    },
    forbidden_hosts: ['agorro.com'],
    roles: { admin: { login_url: '/login' }, member: {} },
    default_role: 'admin',
});

describe('validateProfile', () => {
    it('accepts a complete profile', () => {
        assert.deepEqual(validateProfile(validProfile()), []);
    });

    it('refuses environments marked production or on a forbidden host', () => {
        const profile = validProfile();
        profile.environments.live = { url: 'https://app.agorro.com' };
        profile.environments.prod = { url: 'https://other.example', production: true };

        const problems = validateProfile(profile);

        assert.ok(problems.some((problem) => problem.includes('app.agorro.com, which is in forbidden_hosts')));
        assert.ok(problems.some((problem) => problem.includes('environments.prod is marked production')));
    });

    it('lists missing and malformed fields', () => {
        const problems = validateProfile({ app: 'My App', environments: { staging: { url: 'staging.example' } }, default_role: 'x', roles: {} });

        assert.ok(problems.some((problem) => problem.startsWith('app must be')));
        assert.ok(problems.some((problem) => problem.includes('environments.staging.url must be a full http(s) URL')));
        assert.ok(problems.some((problem) => problem.includes('default_role "x"')));
    });
});

describe('isForbiddenHost', () => {
    it('matches the host and its subdomains but not look-alikes', () => {
        assert.equal(isForbiddenHost('agorro.com', ['agorro.com']), true);
        assert.equal(isForbiddenHost('www.AGORRO.com', ['agorro.com']), true);
        assert.equal(isForbiddenHost('notagorro.com', ['agorro.com']), false);
    });
});

describe('resolving environments and roles', () => {
    it('falls back to the default environment and role', () => {
        const profile = validProfile();

        assert.equal(resolveEnvironment(profile, undefined).name, 'staging');
        assert.equal(resolveEnvironment(profile, 'default').name, 'staging', '"default" means the default environment');
        assert.equal(resolveRole(profile, undefined).name, 'admin');
    });

    it('names the known choices when one is unknown', () => {
        assert.throws(() => resolveEnvironment(validProfile(), 'uat'), /Known: local, staging/);
        assert.throws(() => resolveRole(validProfile(), 'owner'), /Known: admin, member/);
    });
});

describe('loadProfile', () => {
    it('reports every problem in the file', () => {
        const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-profile-'));
        const path = join(folder, 'qa-pilot.yml');
        writeFileSync(path, 'app: Bad Name\nenvironments: {}\n');

        assert.throws(() => loadProfile(path), (error) => error instanceof ProfileError && /app must be/.test(error.message) && /environments must list/.test(error.message));
    });
});
