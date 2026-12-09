import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile } from './lib/profile.mjs';
import { loadChromium } from './lib/session.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

const DEFAULT_WIDTH = 960;
const DEFAULT_STEP_MS = 1800;

/**
 * Makes a short animated GIF of a scenario for a ticket or a chat message: a title card with
 * what went wrong, then each step's screenshot with a caption saying what was done and what
 * was seen, the failing step marked in red. It is made from the scenario's saved screenshots,
 * so it can be made at any time after the run.
 *
 * Usage: qa-pilot clip <scenario-id> [--run qa/runs/<id>] [--width 960] [--step-ms 1800]
 *   Writes evidence/<id>-clip.gif in the run folder.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const scenarioId = positional[0];
    if (!/^\d+\.\d+$/.test(scenarioId ?? '')) {
        return print({ ok: false, error: 'Use: qa-pilot clip <scenario-id>, e.g. qa-pilot clip 3.1' });
    }
    const runDirectory = typeof flags.run === 'string' ? resolve(flags.run) : defaultRun(flags.profile);
    if (!runDirectory || !existsSync(runDirectory)) {
        return print({ ok: false, error: 'No run found. Pass --run qa/runs/<id>.' });
    }
    const scenario = readScenario(runDirectory, scenarioId);
    if (!scenario) {
        return print({ ok: false, error: `Scenario ${scenarioId} isn't recorded in this run yet (scenarios/${scenarioId}.json or results.json).` });
    }

    const frames = framesFor(scenario).filter((frame) => existsSync(join(runDirectory, frame.screenshot)));
    if (frames.length === 0) {
        return print({ ok: false, error: `Scenario ${scenarioId} has no screenshots to make a clip from.` });
    }

    const width = Number(flags.width) >= 320 ? Math.min(Number(flags.width), 1600) : DEFAULT_WIDTH;
    const stepMs = Number(flags['step-ms']) >= 300 ? Number(flags['step-ms']) : DEFAULT_STEP_MS;
    const gif = await renderClip({
        pluginRoot,
        width,
        stepMs,
        title: { id: scenario.id, heading: scenario.failure?.summary ?? humanize(scenario.title), status: scenario.status },
        frames: frames.map((frame) => ({ ...frame, image: dataUrl(join(runDirectory, frame.screenshot)) })),
    });

    const target = join(runDirectory, 'evidence', `${scenarioId}-clip.gif`);
    writeFileSync(target, gif);
    return print({ ok: true, clip: `evidence/${scenarioId}-clip.gif`, frames: frames.length + 1, bytes: gif.length });
}

/**
 * One frame per step that has a screenshot, then the failure's own screenshots if they weren't
 * among them.
 *
 * @param {any} scenario
 * @returns {{ screenshot: string, caption: string, details: string[], failed: boolean }[]}
 */
export function framesFor(scenario) {
    const steps = scenario.steps ?? [];
    const frames = steps
        .filter((step) => step.screenshot)
        .map((step) => ({
            screenshot: step.screenshot,
            caption: `Step ${step.n} of ${steps.length}: ${step.action}`,
            details: step.status === 'failed' ? [`Expected: ${step.expected.join('; ')}`, `Saw: ${step.actual}`] : step.actual ? [`Saw: ${step.actual}`] : [],
            failed: step.status === 'failed',
        }));
    const shown = new Set(frames.map((frame) => frame.screenshot));
    for (const screenshot of scenario.failure?.evidence?.screenshots ?? []) {
        if (!shown.has(screenshot)) {
            frames.push({ screenshot, caption: 'What went wrong', details: [`Expected: ${scenario.failure.expected ?? ''}`, `Saw: ${scenario.failure.actual ?? ''}`], failed: true });
        }
    }
    return frames;
}

/**
 * Draws each frame on a canvas in Chromium and encodes the GIF there, with gifenc, so only the
 * finished file comes back.
 *
 * @param {{ pluginRoot: string, width: number, stepMs: number, title: { id: string, heading: string, status: string }, frames: { image: string, caption: string, details: string[], failed: boolean }[] }} options
 * @returns {Promise<Buffer>}
 */
async function renderClip({ pluginRoot, width, stepMs, title, frames }) {
    const require = createRequire(join(pluginRoot, 'package.json'));
    const gifencSource = readFileSync(join(dirname(require.resolve('gifenc')), 'gifenc.esm.js'), 'utf8').replace(/\/\/# sourceMappingURL=.*$/m, '');
    const browser = await loadChromium(pluginRoot).launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.setContent('<!doctype html><html><body></body></html>');
        await page.addScriptTag({ type: 'module', content: exposeExports(gifencSource, '__gifenc') });
        await page.waitForFunction(() => Boolean(window.__gifenc));
        const base64 = await page.evaluate(
            async ({ width, stepMs, title, frames }) => {
                const { GIFEncoder, quantize, applyPalette } = window.__gifenc;
                const load = (source) =>
                    new Promise((done, fail) => {
                        const image = new Image();
                        image.onload = () => done(image);
                        image.onerror = fail;
                        image.src = source;
                    });
                const images = await Promise.all(frames.map((frame) => load(frame.image)));
                const imageHeight = Math.round(width * (images[0].naturalHeight / images[0].naturalWidth));
                const captionHeight = 48 + 26 * Math.max(1, ...frames.map((frame) => frame.details.length));
                const height = imageHeight + captionHeight;
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext('2d');
                const fit = (text, maxWidth) => {
                    if (context.measureText(text).width <= maxWidth) {
                        return text;
                    }
                    let cut = text;
                    while (cut.length > 1 && context.measureText(`${cut}…`).width > maxWidth) {
                        cut = cut.slice(0, -1);
                    }
                    return `${cut}…`;
                };
                const encoder = GIFEncoder();
                const add = (delay) => {
                    const { data } = context.getImageData(0, 0, width, height);
                    const palette = quantize(data, 256);
                    encoder.writeFrame(applyPalette(data, palette), width, height, { palette, delay });
                };

                // Title card.
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, width, height);
                context.fillStyle = title.status === 'failed' ? '#b42318' : '#1d7a43';
                context.fillRect(0, 0, 12, height);
                context.fillStyle = '#6a6a64';
                context.font = '600 22px system-ui, sans-serif';
                context.fillText(`Scenario ${title.id} · ${title.status}`, 48, height / 2 - 40);
                context.fillStyle = '#1c1c1a';
                context.font = '700 32px system-ui, sans-serif';
                const words = title.heading.split(' ');
                let line = '';
                let y = height / 2 + 6;
                for (const word of words) {
                    if (context.measureText(`${line} ${word}`).width > width - 96 && line) {
                        context.fillText(line, 48, y);
                        line = word;
                        y += 42;
                    } else {
                        line = line ? `${line} ${word}` : word;
                    }
                }
                context.fillText(line, 48, y);
                add(Math.max(1500, stepMs));

                frames.forEach((frame, index) => {
                    context.fillStyle = '#ffffff';
                    context.fillRect(0, 0, width, height);
                    context.drawImage(images[index], 0, 0, width, imageHeight);
                    context.fillStyle = frame.failed ? '#b42318' : '#1c1c1a';
                    context.fillRect(0, imageHeight, width, captionHeight);
                    if (frame.failed) {
                        context.strokeStyle = '#b42318';
                        context.lineWidth = 8;
                        context.strokeRect(4, 4, width - 8, imageHeight - 8);
                    }
                    context.fillStyle = '#ffffff';
                    context.font = '600 20px system-ui, sans-serif';
                    context.fillText(fit(frame.caption, width - 40), 20, imageHeight + 34);
                    context.font = '16px system-ui, sans-serif';
                    context.fillStyle = frame.failed ? '#ffe4e1' : '#d6d6d0';
                    frame.details.forEach((detail, line) => context.fillText(fit(detail, width - 40), 20, imageHeight + 62 + line * 26));
                    add(frame.failed ? stepMs * 2 : stepMs);
                });

                encoder.finish();
                const bytes = encoder.bytes();
                let binary = '';
                for (let offset = 0; offset < bytes.length; offset += 0x8000) {
                    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
                }
                return btoa(binary);
            },
            { width, stepMs, title, frames },
        );
        return Buffer.from(base64, 'base64');
    } finally {
        await browser.close();
    }
}

/**
 * Turns an ES module's closing `export { a as B, … }` into `window[name] = { B: a, … }`, so a
 * bundled (minified) library can be used from page.evaluate.
 *
 * @param {string} source
 * @param {string} name
 * @returns {string}
 */
export function exposeExports(source, name) {
    return source.replace(/export\s*\{([^}]*)\};?/, (_, list) => {
        const entries = list
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
            .map((item) => {
                const [local, exported = local] = item.split(/\s+as\s+/);
                return `${JSON.stringify(exported)}: ${local}`;
            });
        return `window[${JSON.stringify(name)}] = { ${entries.join(', ')} };`;
    });
}

/**
 * @param {string} runDirectory
 * @param {string} scenarioId
 * @returns {any | null}
 */
function readScenario(runDirectory, scenarioId) {
    for (const file of [join(runDirectory, 'scenarios', `${scenarioId}.json`), join(runDirectory, 'results.json')]) {
        try {
            const value = JSON.parse(readFileSync(file, 'utf8'));
            const scenario = value.scenarios ? value.scenarios.find((item) => item.id === scenarioId) : value;
            if (scenario?.id === scenarioId) {
                return scenario;
            }
        } catch {
            // Try the next place.
        }
    }
    return null;
}

/**
 * @param {string} file
 * @returns {string}
 */
function dataUrl(file) {
    const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file).toLowerCase()] ?? 'image/png';
    return `data:${type};base64,${readFileSync(file).toString('base64')}`;
}

/**
 * @param {string} title
 * @returns {string}
 */
function humanize(title) {
    const words = String(title).replace(/[-_]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * @param {string | true | undefined} profileFlag
 * @returns {string | null}
 */
function defaultRun(profileFlag) {
    const workspace = join(dirname(findProfileFile(profileFlag)), WORKSPACE_FOLDER);
    return readActiveRun(workspace)?.runDirectory ?? null;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
