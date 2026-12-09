import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Google's "needs improvement" and "poor" lines for each figure (milliseconds, or a score for cls). */
export const THRESHOLDS = {
    ttfb: { slow: 800, poor: 1800 },
    fcp: { slow: 1800, poor: 3000 },
    lcp: { slow: 2500, poor: 4000 },
    cls: { slow: 0.1, poor: 0.25 },
};

/**
 * A page's path with ids taken out, so /cases/12 and /cases/40 count as one page.
 *
 * @param {string} path
 * @returns {string}
 */
export function pagePattern(path) {
    return String(path)
        .split('?')[0]
        .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:id')
        .replace(/\/\d+(?=\/|$)/g, '/:id');
}

/**
 * How slow a set of figures is: null, "slow" or "poor", with the figures that are.
 *
 * @param {{ ttfb?: number | null, fcp?: number | null, lcp?: number | null, cls?: number | null }} figures
 * @returns {{ rating: 'good' | 'slow' | 'poor', because: string[] }}
 */
export function rate(figures) {
    const because = [];
    let rating = 'good';
    for (const [name, { slow, poor }] of Object.entries(THRESHOLDS)) {
        const value = figures[name];
        if (typeof value !== 'number') {
            continue;
        }
        if (value > poor) {
            rating = 'poor';
            because.push(`${name} ${format(name, value)}`);
        } else if (value > slow) {
            rating = rating === 'poor' ? 'poor' : 'slow';
            because.push(`${name} ${format(name, value)}`);
        }
    }
    return { rating, because };
}

/**
 * Every page load a run measured, grouped by page, with the median of each figure.
 *
 * @param {string} runDirectory
 * @returns {{ page: string, loads: number, ttfb: number | null, fcp: number | null, lcp: number | null, cls: number | null, rating: string, because: string[] }[]}
 */
export function summarizeRun(runDirectory) {
    const evidence = join(runDirectory, 'evidence');
    if (!existsSync(evidence)) {
        return [];
    }
    const byPage = new Map();
    for (const file of readdirSync(evidence).filter((name) => name.endsWith('-speed.json'))) {
        let loads = [];
        try {
            loads = JSON.parse(readFileSync(join(evidence, file), 'utf8'));
        } catch {
            continue;
        }
        for (const load of loads) {
            const page = pagePattern(load.path);
            byPage.set(page, [...(byPage.get(page) ?? []), load]);
        }
    }
    return [...byPage.entries()]
        .map(([page, loads]) => {
            const figures = Object.fromEntries(Object.keys(THRESHOLDS).map((name) => [name, median(loads.map((load) => load[name]))]));
            return { page, loads: loads.length, ...figures, ...rate(figures) };
        })
        .sort((a, b) => (b.lcp ?? 0) - (a.lcp ?? 0));
}

/**
 * Pages that got slower since an earlier run: by more than a fifth and more than 300 ms of
 * largest paint or time to first byte, or by more than 0.05 of layout shift.
 *
 * @param {ReturnType<typeof summarizeRun>} now
 * @param {ReturnType<typeof summarizeRun>} before
 * @returns {{ page: string, figure: string, before: number, now: number }[]}
 */
export function slowerSince(now, before) {
    const earlier = new Map(before.map((entry) => [entry.page, entry]));
    const changes = [];
    for (const entry of now) {
        const old = earlier.get(entry.page);
        if (!old) {
            continue;
        }
        for (const figure of ['lcp', 'ttfb']) {
            if (typeof entry[figure] === 'number' && typeof old[figure] === 'number' && entry[figure] > old[figure] * 1.2 && entry[figure] - old[figure] > 300) {
                changes.push({ page: entry.page, figure, before: old[figure], now: entry[figure] });
            }
        }
        if (typeof entry.cls === 'number' && typeof old.cls === 'number' && entry.cls - old.cls > 0.05) {
            changes.push({ page: entry.page, figure: 'cls', before: old.cls, now: entry.cls });
        }
    }
    return changes;
}

/**
 * @param {(number | null | undefined)[]} values
 * @returns {number | null}
 */
function median(values) {
    const numbers = values.filter((value) => typeof value === 'number').sort((a, b) => a - b);
    if (numbers.length === 0) {
        return null;
    }
    const middle = Math.floor(numbers.length / 2);
    const value = numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
    return Math.round(value * 1000) / 1000;
}

/**
 * @param {string} name
 * @param {number} value
 * @returns {string}
 */
function format(name, value) {
    return name === 'cls' ? String(value) : `${(value / 1000).toFixed(1)} s`;
}
