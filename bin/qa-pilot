#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pluginRoot = dirname(dirname(realpathSync(fileURLToPath(import.meta.url))));

/** @type {Record<string, { script: string, summary: string }>} */
const commands = {
    doctor: { script: 'doctor.mjs', summary: 'Check Node, dependencies and Chromium; --fix installs what is missing' },
    profile: { script: 'profile.mjs', summary: 'init | validate | show the app profile (qa-pilot.yml)' },
    login: { script: 'login.mjs', summary: 'Log in by hand in a visible browser and save the session for a role' },
    session: { script: 'session.mjs', summary: 'Check whether saved logins still work (--all for every role)' },
    run: { script: 'run.mjs', summary: 'start | reset | resume | add-browser | stop | status the browser a test run drives' },
    clock: { script: 'clock.mjs', summary: "set | forward | reset | status: move the browser's (and, with --server, the app's) clock" },
    network: { script: 'network.mjs', summary: 'offline | online | fail | slow | reset | status: simulate network trouble in the test browser' },
    evidence: { script: 'evidence.mjs', summary: "start | finish <scenario-id>: record a scenario's video, console, requests and trace; upload-check" },
    clip: { script: 'clip.mjs', summary: "Make an animated GIF of a scenario's steps with captions, for a ticket or chat" },
    inspect: { script: 'inspect.mjs', summary: "Read a downloaded file: a PDF's text, a CSV's rows, a picture's size, and anything that looks wrong" },
    'similar-bugs': { script: 'similar.mjs', summary: 'Look for existing tickets (GitHub issues) that may already describe a bug' },
    speed: { script: 'speed.mjs', summary: "How fast a run's pages loaded, the slow ones, and what got slower since the feature's last run" },
    text: { script: 'text.mjs', summary: "pseudo | rtl: stretch and accent the page's text, or lay it out right to left, to check translations fit" },
    results: { script: 'results.mjs', summary: 'status | build: which scenarios are recorded, and results.json from them' },
    fixtures: { script: 'fixtures.mjs', summary: 'List the sample upload files; large --mb N makes an oversized one' },
    clean: { script: 'clean.mjs', summary: 'List (and with --yes remove) abandoned and old run folders' },
    changes: { script: 'changes.mjs', summary: 'What a branch or pull request (--pr N) changed, by kind, with the pages and saved tests it touches' },
    record: { script: 'record.mjs', summary: 'Open the recorder, logged in, so the tester can show a flow; saves it as Playwright code' },
    rerun: { script: 'rerun.mjs', summary: "Run a feature's generated tests again and compare with its QA run (--repeat 3 to check stability)" },
    release: { script: 'release.mjs', summary: "One page for a release decision from every feature's latest rerun: broken, known bugs, fixed, verdict" },
    report: { script: 'report.mjs', summary: 'Check results.json and make report.html and bug write-ups (--check to only check)' },
    version: { script: 'version.mjs', summary: 'Print the qa-pilot, Playwright and playwright-cli versions' },
};

const [name, ...args] = process.argv.slice(2);

if (!name || name === 'help' || name === '--help' || name === '-h') {
    console.log('Usage: qa-pilot <command> [options]\n');
    for (const [command, { summary }] of Object.entries(commands)) {
        console.log(`  ${command.padEnd(13)} ${summary}`);
    }
    process.exit(0);
}

const command = commands[name];

if (!command) {
    console.error(`Unknown command "${name}". Run "qa-pilot help" for the list.`);
    process.exit(2);
}

const module = await import(pathToFileURL(join(pluginRoot, 'scripts', command.script)).href);
process.exitCode = await module.run({ pluginRoot, args });
