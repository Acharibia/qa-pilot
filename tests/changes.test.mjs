import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { kindOf, parseNameStatus, relatedFeatures, routeHints } from '../scripts/lib/changes.mjs';
import { cleanRecording } from '../scripts/record.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));

describe('reading a change', () => {
    it('sorts changed files into kinds a tester acts on', () => {
        const kinds = [
            'routes/web.php',
            'app/Policies/DisciplinaryCasePolicy.php',
            'app/Http/Requests/Cases/OpenCaseRequest.php',
            'resources/js/pages/discipline/case.tsx',
            'app/Http/Controllers/CaseController.php',
            'database/migrations/2026_12_01_create_cases.php',
            'tests/Feature/Policies/CasePolicyTest.php',
            'resources/css/app.css',
            'composer.json',
            'README.md',
        ].map(kindOf);
        assert.deepEqual(kinds, ['routes', 'permissions', 'validation', 'screens', 'server', 'data', 'tests', 'styles', 'config', 'other']);
    });

    it('reads git name-status output, renames included', () => {
        assert.deepEqual(parseNameStatus('M\tapp/a.php\nA\tb.tsx\nR087\told.ts\tnew.ts\nD\tgone.php\n'), [
            { path: 'app/a.php', status: 'changed' },
            { path: 'b.tsx', status: 'added' },
            { path: 'new.ts', status: 'renamed' },
            { path: 'gone.php', status: 'deleted' },
        ]);
    });

    it('finds the URLs that added route lines define, and the saved tests on those pages', () => {
        const patch = [
            "+        Route::get('discipline/cases/{case}/appeal', [AppealController::class, 'show'])->name('cases.appeal');",
            "+    path('invoices/<int:id>/refund/', views.refund),",
            "-        Route::get('old/page', OldController::class);",
            '+use App\\Http\\Controllers\\AppealController;',
        ].join('\n');
        const hints = routeHints(patch);
        assert.deepEqual(hints, ['/discipline/cases/{case}/appeal', '/invoices/<int:id>/refund/']);
        assert.deepEqual(
            relatedFeatures(
                [
                    { feature: 'discipline-cases', startPath: '/app/accra-amateur-fa/discipline/cases' },
                    { feature: 'clubs-list', startPath: '/app/accra-amateur-fa/clubs' },
                ],
                hints,
            ),
            ['discipline-cases'],
        );
    });

    it("lists a branch's changes, uncommitted work included, from the app's code", () => {
        const app = mkdtempSync(join(tmpdir(), 'qa-pilot-changes-'));
        const repo = join(app, 'code');
        mkdirSync(join(repo, 'routes'), { recursive: true });
        const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
        git('init', '-q', '-b', 'main');
        git('config', 'user.email', 'qa@example.test');
        git('config', 'user.name', 'QA');
        writeFileSync(join(repo, 'routes', 'web.php'), "<?php\nRoute::get('clubs', ClubController::class);\n");
        git('add', '.');
        git('commit', '-qm', 'start');
        git('checkout', '-qb', 'appeals');
        writeFileSync(join(repo, 'routes', 'web.php'), "<?php\nRoute::get('clubs', ClubController::class);\nRoute::get('cases/{case}/appeal', AppealController::class);\n");
        git('commit', '-qam', 'appeal route');
        mkdirSync(join(repo, 'app', 'Policies'), { recursive: true });
        writeFileSync(join(repo, 'app', 'Policies', 'AppealPolicy.php'), '<?php\n');

        writeFileSync(join(app, 'qa-pilot.yml'), 'app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:9\nsource:\n  repo: code\n');
        mkdirSync(join(app, 'qa', 'tests', 'cases'), { recursive: true });
        writeFileSync(join(app, 'qa', 'tests', 'cases', 'qa-pilot.json'), JSON.stringify({ feature: 'Cases', startPath: '/app/demo/cases' }));

        const result = spawnSync(join(pluginRoot, 'bin', 'qa-pilot'), ['changes'], { cwd: app, encoding: 'utf8' });
        const json = JSON.parse(result.stdout);
        assert.equal(result.status, 0, result.stdout);
        assert.equal(json.branch, 'appeals');
        assert.equal(json.base, 'main');
        assert.equal(json.includesUncommitted, true);
        assert.deepEqual(json.files.map((file) => `${file.status} ${file.path} ${file.kind}`).sort(), [
            'added app/Policies/AppealPolicy.php permissions',
            'changed routes/web.php routes',
        ]);
        assert.deepEqual(json.routeHints, ['/cases/{case}/appeal']);
        assert.deepEqual(json.relatedSavedTests, ['cases']);
        assert.equal(json.kinds[0].kind, 'routes');
    });
});

describe('cleanRecording', () => {
    it('drops the saved login and redacts typed passwords', () => {
        const savedLogin = ['', 'Users', 'me', 'saved-logins', 'owner.json'].join('/');
        const recording = [
            "import { test, expect } from '@playwright/test';",
            '',
            'test.use({',
            `  storageState: '${savedLogin}'`,
            '});',
            '',
            "test('test', async ({ page }) => {",
            "  await page.getByRole('link', { name: 'Cases' }).click();",
            "  await page.getByLabel('Confirm your password').fill('hunter2');",
            "  await page.getByRole('textbox', { name: 'Summary' }).fill('QA case');",
            '});',
        ].join('\n');
        const cleaned = cleanRecording(recording);

        assert.doesNotMatch(cleaned.text, /saved-logins|hunter2|test\.use/);
        assert.match(cleaned.text, /fill\('\[redacted\]'\)/);
        assert.match(cleaned.text, /fill\('QA case'\)/);
        assert.equal(cleaned.redacted, 1);
        assert.equal(cleaned.actions, 3);
    });
});
