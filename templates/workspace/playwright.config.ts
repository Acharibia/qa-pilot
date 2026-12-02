// Managed by QA Pilot: rewritten at the start of every run, so changes here are lost.
// QA Pilot sets the QA_PILOT_* variables; to run these tests yourself, see README.md in this folder.
import { defineConfig, devices } from '@playwright/test';

const [width, height] = (process.env.QA_PILOT_VIEWPORT ?? '1440x900').split('x').map(Number);
const isExploring = process.env.QA_PILOT_EXPLORE === '1';

export default defineConfig({
    testDir: './tests',
    outputDir: process.env.QA_PILOT_OUTPUT_DIR ?? './test-results',
    timeout: isExploring ? 0 : 60_000,
    // One test at a time: QA tests share one logged-in account and real data, so running them
    // in parallel can make them interfere and slow a shared environment down.
    fullyParallel: false,
    workers: Number(process.env.QA_PILOT_WORKERS ?? 1),
    reporter: [['list']],
    use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env.QA_PILOT_BASE_URL,
        storageState: process.env.QA_PILOT_STORAGE_STATE || undefined,
        headless: process.env.QA_PILOT_HEADED !== '1',
        viewport: { width, height },
        // While exploring, each scenario is one run of the seed test, so its trace is the scenario's evidence.
        trace: isExploring ? 'on' : 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
});
