import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cdTargets, evaluate } from '../scripts/guard.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const cwd = mkdtempSync(join(tmpdir(), 'qa-pilot-guard-'));
mkdirSync(join(cwd, 'qa'));
writeFileSync(
    join(cwd, 'qa', '.active-run.json'),
    JSON.stringify({ allowedOrigins: ['https://staging.agorro.dev', 'https://sso.example.com'], forbiddenHosts: ['agorro.com'] }),
);
const authDirectories = ['/data/qa-pilot/auth'];
const bash = (command) => evaluate({ tool_name: 'Bash', tool_input: { command }, cwd }, { authDirectories });

describe('guard', () => {
    it('lets ordinary commands and in-app navigation through', () => {
        assert.equal(bash('git status'), null);
        assert.equal(bash('playwright-cli -s=tw-1 click e5'), null);
        assert.equal(bash('playwright-cli -s=tw-1 goto https://staging.agorro.dev/app/clubs'), null);
        assert.equal(bash('playwright-cli -s=tw-1 goto https://sso.example.com/login'), null);
    });

    it('blocks navigation outside the app and to forbidden hosts', () => {
        assert.match(bash('playwright-cli -s=tw-1 goto https://evil.example/'), /outside the app/);
        assert.match(bash('playwright-cli -s=tw-1 tab-new "https://www.agorro.com/"'), /never-test list/);
    });

    it('blocks commands that would expose the session', () => {
        assert.match(bash('playwright-cli -s=tw-1 cookie-list'), /expose the tester's session/);
        assert.match(bash('playwright-cli -s=tw-1 state-save mine.json'), /expose the tester's session/);
        assert.match(bash('cat /data/qa-pilot/auth/agorro/local/owner.json'), /saved logins private/);
    });

    it('blocks reading session files with the file tools', () => {
        const reason = evaluate({ tool_name: 'Read', tool_input: { file_path: '/data/qa-pilot/auth/agorro/local/owner.json' } }, { authDirectories });
        assert.match(reason, /saved logins private/);
        assert.equal(evaluate({ tool_name: 'Read', tool_input: { file_path: '/tmp/notes.md' } }, { authDirectories }), null);
    });

    it('denies through the hook protocol and stays silent otherwise', () => {
        const runHook = (input) =>
            spawnSync('node', [join(pluginRoot, 'scripts', 'guard.mjs')], {
                input: JSON.stringify(input),
                encoding: 'utf8',
                env: { ...process.env, CLAUDE_PLUGIN_DATA: '/data/qa-pilot' },
            });

        const denied = runHook({ tool_name: 'Bash', tool_input: { command: 'playwright-cli -s=tw-1 goto https://evil.example/' }, cwd });
        const output = JSON.parse(denied.stdout);
        assert.equal(denied.status, 0);
        assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');

        const allowed = runHook({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd });
        assert.equal(allowed.stdout, '');
        assert.equal(runHook('not json').status, 0, 'bad input fails open');
    });
});

describe('guard: finding the open run', () => {
    it('follows a cd in the command when Claude Code runs in another folder', () => {
        const elsewhere = mkdtempSync(join(tmpdir(), 'qa-pilot-elsewhere-'));
        const command = `cd ${join(cwd, 'qa')} && playwright-cli -s=tw-1 goto https://evil.example.com/`;
        const reason = evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: elsewhere }, { authDirectories });
        assert.match(reason ?? '', /outside the app/);
    });

    it('reads cd targets, quoted or with ~', () => {
        assert.deepEqual(cdTargets('cd "/tmp/a b" && cd ~/qa && ls', '/'), [join(process.env.HOME, 'qa'), '/tmp/a b']);
    });
});
