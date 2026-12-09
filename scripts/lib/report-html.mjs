import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { bugMarkdown, classificationLabel, failureScreenshots, humanize } from './bug-report.mjs';

const EMBED_VIDEO_LIMIT_BYTES = 8 * 1024 * 1024;
const MIME_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.webm': 'video/webm' };
const STATUS_ORDER = { failed: 0, blocked: 1, passed: 2, skipped: 3 };

/**
 * Renders a run's results as one self-contained HTML page for engineers: failures first,
 * each with what was expected and what happened, steps to reproduce and the evidence.
 * Screenshots are embedded; failed scenarios' videos are embedded when small enough, and
 * other files are linked relative to the run folder.
 *
 * @param {{ results: any, runDirectory: string }} options
 * @returns {string}
 */
export function renderReport({ results, runDirectory }) {
    const { run, summary } = results;
    const media = createMedia(runDirectory);
    const attention = results.scenarios
        .filter((scenario) => scenario.status === 'failed' || scenario.status === 'blocked')
        .sort((a, b) => Number(Boolean(a.duplicateOf)) - Number(Boolean(b.duplicateOf)) || compareIds(a.id, b.id));
    const ordered = [...results.scenarios].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || compareIds(a.id, b.id));

    const body = `
<header class="masthead">
  <p class="eyebrow">${escape(run.appName)} · QA report</p>
  <h1>${escape(run.feature)}</h1>
  <p class="meta">
    <span class="tag">${escape(run.environment)}</span>
    <a href="${escape(run.baseUrl)}">${escape(run.baseUrl)}</a>
    ${run.role ? `<span>as <strong>${escape(run.role)}</strong></span>` : ''}
    <span>${escape(formatDate(run.startedAt))}</span>
    <span>${escape(formatDuration(run.startedAt, run.finishedAt))}</span>
    <span>${results.input.depth === 'smoke' ? 'Smoke test (P0 only)' : 'Full test'}</span>
  </p>
  <div class="tally" role="list">
    ${tally('failed', summary.failed)}${tally('blocked', summary.blocked)}${tally('passed', summary.passed)}${tally('skipped', summary.skipped)}
  </div>
  <label class="toggle"><input type="checkbox" id="failures-only"> Show only failures</label>
</header>

<main>
  ${
      attention.length > 0
          ? `<section aria-labelledby="attention-heading">
    <h2 id="attention-heading">Needs attention</h2>
    ${attention.map((scenario) => attentionCard(results, scenario, media, runDirectory)).join('')}
  </section>`
          : `<section class="all-clear"><h2>Nothing failed</h2><p>Every scenario that ran passed.</p></section>`
  }

  ${
      results.otherFindings.length > 0
          ? `<section aria-labelledby="other-heading" class="hide-when-filtered">
    <h2 id="other-heading">Also noticed</h2>
    <p class="lede">Outside the planned scenarios.</p>
    <ul class="findings">${results.otherFindings
        .map(
            (finding) =>
                `<li><span class="kind">${escape(findingLabel(finding.kind))}</span>${finding.page ? ` <code>${escape(finding.page)}</code>` : ''}<p>${escape(finding.detail)}</p></li>`,
        )
        .join('')}</ul>
  </section>`
          : ''
  }

  <section aria-labelledby="scenarios-heading">
    <h2 id="scenarios-heading">All scenarios</h2>
    <div class="scenario-list">${ordered.map((scenario) => scenarioRow(scenario, media)).join('')}</div>
  </section>

  ${speedSection(runDirectory)}

  <section aria-labelledby="scope-heading" class="hide-when-filtered two-column">
    <div>
      <h2 id="scope-heading">Not covered</h2>
      ${
          results.notCovered.length > 0
              ? `<ul class="plain">${results.notCovered.map((item) => `<li><strong>${escape(item.item)}</strong>: ${escape(item.reason)}</li>`).join('')}</ul>`
              : '<p class="muted">Nothing was left out.</p>'
      }
    </div>
    <div>
      <h2>Test data</h2>
      ${
          results.createdData.length > 0
              ? `<ul class="plain">${results.createdData
                    .map(
                        (item) =>
                            `<li>${escape(item.what)}: <code>${escape(item.identifier)}</code> <span class="muted">(${item.cleanedUp ? 'removed after the run' : 'left in place'})</span></li>`,
                    )
                    .join('')}</ul>`
              : '<p class="muted">The run created no records.</p>'
      }
    </div>
  </section>

  <section aria-labelledby="about-heading" class="hide-when-filtered about">
    <h2 id="about-heading">About this run</h2>
    <dl>
      <dt>What was asked</dt><dd>${escape(results.input.description) || '<span class="muted">—</span>'}</dd>
      ${
          results.input.acceptanceCriteria.length > 0
              ? `<dt>Acceptance criteria</dt><dd><ul class="plain">${results.input.acceptanceCriteria.map((item) => `<li>${escape(item)}</li>`).join('')}</ul></dd>`
              : ''
      }
      ${results.plan ? `<dt>Test plan</dt><dd><a href="${escape(results.plan)}"><code>${escape(results.plan)}</code></a></dd>` : ''}
      <dt>Run</dt><dd><code>${escape(run.id)}</code></dd>
      ${rerunCommands(results)}
      <dt>Traces</dt><dd>Open a trace with <code>npx playwright show-trace &lt;file&gt;</code> from the run folder.</dd>
    </dl>
  </section>
</main>

<footer>Made with QA Pilot. Files are linked relative to this report's folder; keep the folder together when sharing it.</footer>

<dialog id="lightbox" aria-label="Screenshot"><form method="dialog"><button class="close" aria-label="Close">×</button></form><img alt=""></dialog>`;

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(run.feature)} · ${escape(run.appName)} QA report</title>
<style>${STYLES}</style>
</head>
<body>
${body}
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/**
 * @param {any} results
 * @param {any} scenario
 * @param {ReturnType<typeof createMedia>} media
 * @param {string} runDirectory
 * @returns {string}
 */
function attentionCard(results, scenario, media, runDirectory) {
    const failure = scenario.failure;
    const chips = [
        statusPill(scenario.status),
        scenario.severity ? `<span class="chip severity-${scenario.severity}">${escape(capitalize(scenario.severity))}</span>` : '',
        scenario.classification ? `<span class="chip">${escape(classificationLabel(scenario.classification))}</span>` : '',
        scenario.reproducibility ? `<span class="chip">Reproduces ${escape(scenario.reproducibility)}</span>` : '',
        `<span class="chip">${escape(scenario.priority)}</span>`,
        ...scenario.covers.map((criterion) => `<span class="chip">${escape(criterion)}</span>`),
        testChip(scenario),
    ].join('');

    if (!failure) {
        return `<article class="card card-${escape(scenario.status)}">
  <header><p class="scenario-id">${escape(scenario.id)}</p><h3>${escape(humanize(scenario.title))}</h3><div class="chips">${chips}</div></header>
  <p>${escape(scenario.blockedReason ?? 'The scenario could not be finished.')}</p>
</article>`;
    }

    if (scenario.duplicateOf) {
        return `<article class="card card-duplicate" id="scenario-${escape(scenario.id)}">
  <header>
    <p class="scenario-id">${escape(scenario.id)} · ${escape(humanize(scenario.title))}</p>
    <h3>Same cause as <a href="#scenario-${escape(scenario.duplicateOf)}">${escape(scenario.duplicateOf)}</a></h3>
    <div class="chips">${chips}</div>
  </header>
  <p>${escape(failure.summary)}</p>
  <p class="muted">${escape(failure.actual)}</p>
</article>`;
    }

    const screenshots = failureScreenshots(scenario);
    const markdown = bugMarkdown(results, scenario, { clip: existsSync(join(runDirectory, 'evidence', `${scenario.id}-clip.gif`)) ? `evidence/${scenario.id}-clip.gif` : null });
    return `<article class="card" id="scenario-${escape(scenario.id)}">
  <header>
    <p class="scenario-id">${escape(scenario.id)} · ${escape(humanize(scenario.title))}</p>
    <h3>${escape(failure.summary)}</h3>
    <div class="chips">${chips}</div>
  </header>
  <div class="compare">
    <div><h4>Expected</h4><p>${escape(failure.expected)}</p></div>
    <div class="actual"><h4>Actual</h4><p>${escape(failure.actual)}</p></div>
  </div>
  <h4>Steps to reproduce</h4>
  <ol class="repro">${failure.stepsToReproduce.map((step) => `<li>${escape(step)}</li>`).join('')}</ol>
  ${screenshots.length > 0 ? `<div class="shots">${screenshots.map((path) => media.image(path, 'large')).join('')}</div>` : ''}
  ${
      failure.evidence.network.length > 0
          ? `<h4>Network</h4><table class="network"><thead><tr><th>Request</th><th>Status</th><th>Time</th><th>Response</th></tr></thead><tbody>${failure.evidence.network
                .map(
                    (entry) =>
                        `<tr><td><code>${escape(entry.method)} ${escape(entry.url)}</code></td><td class="${(entry.status ?? 0) >= 400 || entry.status === null ? 'bad' : ''}">${escape(String(entry.status ?? 'none'))}</td><td>${entry.durationMs != null ? `${Math.round(entry.durationMs)} ms` : '—'}</td><td>${entry.excerpt ? `<code>${escape(entry.excerpt)}</code>` : '—'}</td></tr>`,
                )
                .join('')}</tbody></table>`
          : ''
  }
  ${failure.evidence.console.length > 0 ? `<h4>Console</h4><pre class="console">${failure.evidence.console.map(escape).join('\n')}</pre>` : ''}
  ${failure.suspectedCause ? `<aside class="guess"><h4>Suspected cause <span class="muted">(a guess)</span></h4><p>${escape(failure.suspectedCause)}</p></aside>` : ''}
  ${failure.alsoAffects ? `<aside class="wider"><h4>May also affect</h4><p>${escape(failure.alsoAffects)}</p></aside>` : ''}
  ${
      failure.relatedTickets?.length
          ? `<aside class="wider"><h4>Possibly reported already</h4><ul class="plain">${failure.relatedTickets
                .map((ticket) => `<li><a href="${escape(ticket.url)}">${escape(ticket.title)}</a>${ticket.state ? ` <span class="muted">(${escape(ticket.state)})</span>` : ''}</li>`)
                .join('')}</ul></aside>`
          : ''
  }
  <div class="actions">
    ${scenario.video ? media.video(scenario.video, true) : ''}
    ${existsSync(join(runDirectory, 'evidence', `${scenario.id}-clip.gif`)) ? `<p class="trace">Clip for a ticket: <a href="evidence/${escape(scenario.id)}-clip.gif"><code>evidence/${escape(scenario.id)}-clip.gif</code></a></p>` : ''}
    ${scenario.trace ? `<p class="trace">Trace: <a href="${escape(scenario.trace)}"><code>${escape(scenario.trace)}</code></a>, open with <code>npx playwright show-trace ${escape(scenario.trace)}</code></p>` : ''}
    <button type="button" class="copy" data-copy="bug-${escape(scenario.id)}">Copy bug report</button>
    <textarea hidden id="bug-${escape(scenario.id)}">${escape(markdown)}</textarea>
  </div>
</article>`;
}

/**
 * @param {any} scenario
 * @param {ReturnType<typeof createMedia>} media
 * @returns {string}
 */
function scenarioRow(scenario, media) {
    const isProblem = scenario.status === 'failed' || scenario.status === 'blocked';
    return `<details class="scenario${isProblem ? ' problem' : ''}">
  <summary>
    ${statusPill(scenario.status)}
    <span class="scenario-id">${escape(scenario.id)}</span>
    <span class="scenario-title">${escape(humanize(scenario.title))}</span>
    <span class="muted small">${escape(scenario.priority)} · ${escape(scenario.kind)}${scenario.covers.length ? ` · ${escape(scenario.covers.join(', '))}` : ''}${scenario.test ? ` · ${escape(TEST_STATUS_LABELS[scenario.test.status])}` : ''}</span>
  </summary>
  ${
      scenario.steps.length > 0
          ? `<ol class="steps">${scenario.steps
                .map(
                    (step) => `<li class="step step-${step.status}">
      <div class="step-text">
        <p class="action">${escape(step.action)}${step.byTester ? ' <span class="chip">done by the tester</span>' : ''}${step.status === 'not-reached' ? ' <span class="chip">not reached</span>' : ''}</p>
        ${step.expected.length ? `<ul class="expects">${step.expected.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>` : ''}
        ${step.actual ? `<p class="actual-line"><span class="muted">Saw:</span> ${escape(step.actual)}</p>` : ''}
      </div>
      ${step.screenshot ? media.image(step.screenshot, 'thumb') : ''}
    </li>`,
                )
                .join('')}</ol>`
          : `<p class="muted pad">${scenario.status === 'skipped' ? 'Not run at this depth.' : 'No steps recorded.'}</p>`
  }
  <p class="files small">
    ${scenario.video && !isProblem ? media.link(scenario.video, 'Video') : ''}
    ${scenario.trace ? media.link(scenario.trace, 'Trace') : ''}
    ${scenario.console ? media.link(scenario.console, 'Console log') : ''}
    ${scenario.network ? media.link(scenario.network, 'Network log') : ''}
    ${scenario.test ? `<span>Test: <code>qa/${escape(scenario.test.file)}</code></span>` : ''}
  </p>
</details>`;
}

/**
 * @param {string} runDirectory
 */
function createMedia(runDirectory) {
    const dataUri = (path) => {
        const file = join(runDirectory, path);
        if (!existsSync(file)) {
            return null;
        }
        const mime = MIME_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
        return `data:${mime};base64,${readFileSync(file).toString('base64')}`;
    };
    const missing = (path) => `<span class="missing">Missing file: <code>${escape(path)}</code></span>`;

    return {
        /**
         * @param {string} path
         * @param {'thumb' | 'large'} size
         */
        image(path, size) {
            const source = dataUri(path);
            if (!source) {
                return missing(path);
            }
            return `<button type="button" class="shot shot-${size}" aria-label="Enlarge screenshot ${escape(path)}"><img src="${source}" alt="Screenshot ${escape(path)}" loading="lazy"></button>`;
        },
        /**
         * @param {string} path
         * @param {boolean} embedIfSmall
         */
        video(path, embedIfSmall) {
            const file = join(runDirectory, path);
            if (!existsSync(file)) {
                return missing(path);
            }
            const source = embedIfSmall && statSync(file).size <= EMBED_VIDEO_LIMIT_BYTES ? dataUri(path) : escape(path);
            return `<video controls preload="metadata" src="${source}"></video>`;
        },
        /**
         * @param {string} path
         * @param {string} label
         */
        link(path, label) {
            return `<a href="${escape(path)}">${escape(label)}</a>`;
        },
    };
}

const TEST_STATUS_LABELS = {
    stable: 'Test: stable',
    flaky: 'Test: flaky',
    failing: "Test: doesn't pass yet",
    'known-bug': 'Test: tracks the bug',
};

/**
 * @param {any} scenario
 */
function testChip(scenario) {
    return scenario.test ? `<span class="chip">${escape(TEST_STATUS_LABELS[scenario.test.status])}</span>` : '';
}

/**
 * How to rerun the generated tests, for each feature folder they're in.
 *
 * @param {any} results
 */
function rerunCommands(results) {
    const features = [...new Set(results.scenarios.filter((scenario) => scenario.test).map((scenario) => scenario.test.file.split('/')[1]))];
    if (features.length === 0) {
        return '';
    }
    return `<dt>Rerun the tests</dt><dd>${features
        .map((feature) => `<code>qa-pilot rerun ${escape(feature)}</code>`)
        .join('<br>')}<br><span class="muted small">Or ask Claude: "rerun the ${escape(features[0])} tests". Each test starts fresh, logged in, and needs no exploring.</span></dd>`;
}

/**
 * @param {string} status
 * @param {number} count
 */
function tally(status, count) {
    return `<div class="tally-item tally-${status}${count === 0 ? ' zero' : ''}" role="listitem"><span class="count">${count}</span><span class="label">${capitalize(status)}</span></div>`;
}

/**
 * @param {string} status
 */
function statusPill(status) {
    return `<span class="pill pill-${status}">${capitalize(status)}</span>`;
}

/**
 * The run's page speed, from speed.json (qa-pilot speed), when it was measured.
 *
 * @param {string} runDirectory
 * @returns {string}
 */
function speedSection(runDirectory) {
    let speed;
    try {
        speed = JSON.parse(readFileSync(join(runDirectory, 'speed.json'), 'utf8'));
    } catch {
        return '';
    }
    const seconds = (value) => (typeof value === 'number' ? `${(value / 1000).toFixed(1)} s` : '—');
    const rows = speed.pages
        .slice(0, 15)
        .map(
            (page) =>
                `<tr><td><code>${escape(page.page)}</code></td><td>${page.loads}</td><td>${seconds(page.ttfb)}</td><td class="${page.rating === 'good' ? '' : 'bad'}">${seconds(page.lcp)}</td><td>${page.cls ?? '—'}</td><td>${page.rating === 'good' ? 'Good' : escape(`${capitalize(page.rating)}: ${page.because.join(', ')}`)}</td></tr>`,
        )
        .join('');
    const slower = speed.slowerSince
        .map((change) => `<li><code>${escape(change.page)}</code>: ${escape(change.figure)} ${change.figure === 'cls' ? `${change.before} → ${change.now}` : `${seconds(change.before)} → ${seconds(change.now)}`}</li>`)
        .join('');
    return `<section aria-labelledby="speed-heading" class="hide-when-filtered">
    <h2 id="speed-heading">Page speed</h2>
    <p class="lede">Median of each page's loads in this run: time to first byte, largest paint and layout shift.${speed.comparedWith ? ` Compared with ${escape(speed.comparedWith)}.` : ''}</p>
    ${slower ? `<h4>Slower than last time</h4><ul class="plain">${slower}</ul>` : ''}
    <table class="network"><thead><tr><th>Page</th><th>Loads</th><th>First byte</th><th>Largest paint</th><th>Layout shift</th><th></th></tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

/**
 * @param {string} kind
 */
function findingLabel(kind) {
    return (
        {
            'console-error': 'Console error',
            'failed-request': 'Failed request',
            'slow-request': 'Slow request',
            'blocked-navigation': 'Blocked navigation',
            performance: 'Page speed',
            accessibility: 'Accessibility',
            other: 'Other',
        }[kind] ?? kind
    );
}

/**
 * @param {string} a
 * @param {string} b
 */
function compareIds(a, b) {
    const [groupA, caseA] = a.split('.').map(Number);
    const [groupB, caseB] = b.split('.').map(Number);
    return groupA - groupB || caseA - caseB;
}

/**
 * @param {string} iso
 */
function formatDate(iso) {
    return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * @param {string} start
 * @param {string} end
 */
function formatDuration(start, end) {
    const minutes = Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000));
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * @param {string} value
 */
function capitalize(value) {
    return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function escape(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f6f6f3; --surface: #ffffff; --text: #1c1c1a; --muted: #6a6a64; --border: #e3e2dd; --code: #f1f0ec;
  --failed: #b42318; --failed-bg: #fdeceb; --blocked: #9a5b00; --blocked-bg: #fff3dd;
  --passed: #1d7a43; --passed-bg: #e7f4ec; --skipped: #626259; --skipped-bg: #eeeeea; --accent: #2457c5;
  --radius: 10px; --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #131312; --surface: #1c1c1b; --text: #ececea; --muted: #a2a29b; --border: #2f2f2c; --code: #262624;
    --failed: #ff8a80; --failed-bg: #3a1714; --blocked: #f5b74e; --blocked-bg: #372708;
    --passed: #6fd39b; --passed-bg: #11301e; --skipped: #b3b3ab; --skipped-bg: #2a2a27; --accent: #8ab4ff;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
a { color: var(--accent); }
code, pre { font-family: var(--mono); font-size: 0.88em; }
code { background: var(--code); padding: 0.1em 0.35em; border-radius: 4px; overflow-wrap: anywhere; }
.masthead, main, footer { max-width: 1100px; margin: 0 auto; padding: 0 24px; }
.masthead { padding-top: 40px; padding-bottom: 8px; }
.eyebrow { margin: 0; color: var(--muted); font-size: 13px; letter-spacing: 0.04em; text-transform: uppercase; }
h1 { margin: 4px 0 10px; font-size: 32px; line-height: 1.15; letter-spacing: -0.01em; }
h2 { font-size: 20px; margin: 40px 0 12px; }
h3 { margin: 4px 0 8px; font-size: 18px; line-height: 1.3; }
h4 { margin: 18px 0 6px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
.meta { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; color: var(--muted); margin: 0 0 20px; }
.tag { background: var(--text); color: var(--bg); border-radius: 999px; padding: 1px 10px; font-size: 13px; font-weight: 600; }
.tally { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.tally-item { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; border-top: 4px solid var(--status); }
.tally-item .count { display: block; font-size: 30px; font-weight: 700; line-height: 1; color: var(--status); font-variant-numeric: tabular-nums; }
.tally-item .label { color: var(--muted); font-size: 14px; }
.tally-item.zero { opacity: 0.55; }
.tally-failed { --status: var(--failed); } .tally-blocked { --status: var(--blocked); } .tally-passed { --status: var(--passed); } .tally-skipped { --status: var(--skipped); }
.toggle { display: inline-flex; gap: 8px; align-items: center; margin-top: 16px; color: var(--muted); cursor: pointer; }
.lede { margin-top: -6px; color: var(--muted); }
.muted { color: var(--muted); } .small { font-size: 13px; } .pad { padding: 0 16px 12px; }
.card { background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--failed); border-radius: var(--radius); padding: 20px 24px; margin-bottom: 18px; }
.card header { margin-bottom: 4px; }
.card-blocked { border-left-color: var(--blocked); }
.card-duplicate { border-left-color: var(--border); padding-top: 14px; padding-bottom: 6px; }
.card-duplicate h3 { font-size: 16px; }
.scenario-id { margin: 0; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-block; border: 1px solid var(--border); border-radius: 999px; padding: 0 9px; font-size: 12.5px; color: var(--muted); }
.severity-blocker, .severity-major { color: var(--failed); border-color: currentColor; font-weight: 600; }
.severity-minor { color: var(--blocked); border-color: currentColor; }
.pill { display: inline-block; min-width: 64px; text-align: center; border-radius: 999px; padding: 1px 10px; font-size: 12.5px; font-weight: 600; color: var(--status); background: var(--status-bg); }
.pill-failed { --status: var(--failed); --status-bg: var(--failed-bg); } .pill-blocked { --status: var(--blocked); --status-bg: var(--blocked-bg); }
.pill-passed { --status: var(--passed); --status-bg: var(--passed-bg); } .pill-skipped { --status: var(--skipped); --status-bg: var(--skipped-bg); }
.compare { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 12px; }
.compare > div { background: var(--bg); border-radius: 8px; padding: 2px 14px 10px; }
.compare .actual { background: var(--failed-bg); }
.compare p { margin: 0; }
.repro { margin: 0; padding-left: 22px; }
.shots { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 16px; }
.shot { padding: 0; border: 1px solid var(--border); border-radius: 8px; background: none; cursor: zoom-in; overflow: hidden; }
.shot img { display: block; width: 100%; height: auto; }
.shot-large { width: min(100%, 640px); }
.shot-thumb { width: 168px; flex: none; align-self: start; }
table.network { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.network th, .network td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
.network th { color: var(--muted); font-weight: 600; }
.network td.bad { color: var(--failed); font-weight: 700; }
pre.console { background: var(--code); border-radius: 8px; padding: 10px 12px; overflow-x: auto; white-space: pre-wrap; margin: 0; }
.guess { margin-top: 18px; border: 1px dashed var(--border); border-radius: 8px; padding: 0 14px 10px; }
.guess p { margin: 0; }
.wider { margin-top: 12px; border-left: 3px solid var(--blocked); border-radius: 0 8px 8px 0; padding: 2px 14px 10px; background: var(--blocked-bg); }
.wider p { margin: 0; }
.actions { margin-top: 18px; display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.actions video { width: min(100%, 640px); border-radius: 8px; border: 1px solid var(--border); background: #000; }
.trace { margin: 0; font-size: 13.5px; }
button.copy { font: inherit; font-weight: 600; border: 1px solid var(--border); background: var(--text); color: var(--bg); border-radius: 8px; padding: 7px 14px; cursor: pointer; }
button.copy.done { background: var(--passed); border-color: var(--passed); }
.findings { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
.findings li { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 14px; }
.findings p { margin: 4px 0 0; }
.kind { font-weight: 600; }
.scenario-list { display: grid; gap: 8px; }
.scenario { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); }
.scenario summary { display: grid; grid-template-columns: auto auto 1fr auto; gap: 12px; align-items: center; padding: 10px 16px; cursor: pointer; list-style: none; }
.scenario summary::-webkit-details-marker { display: none; }
.scenario summary:hover { background: var(--bg); border-radius: var(--radius); }
.scenario-title { font-weight: 600; }
.steps { margin: 0; padding: 4px 16px 8px 40px; }
.step { padding: 10px 0; border-top: 1px solid var(--border); display: flex; gap: 16px; justify-content: space-between; }
.step-text { min-width: 0; }
.step p { margin: 0; }
.step-failed .action { color: var(--failed); font-weight: 600; }
.step-not-reached .action, .step-not-reached .expects { color: var(--muted); }
.expects { margin: 4px 0; padding-left: 18px; color: var(--muted); font-size: 14px; }
.actual-line { font-size: 14px; }
.files { display: flex; gap: 14px; padding: 0 16px 12px; margin: 0; }
.two-column { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; }
.plain { margin: 0; padding-left: 18px; }
.about dl { display: grid; grid-template-columns: 180px 1fr; gap: 8px 16px; margin: 0; }
.about dt { color: var(--muted); }
.about dd { margin: 0; }
.all-clear { background: var(--passed-bg); border-radius: var(--radius); padding: 4px 20px 12px; margin-top: 28px; }
.all-clear h2 { color: var(--passed); margin-top: 16px; }
.missing { color: var(--failed); font-size: 13px; }
footer { color: var(--muted); font-size: 13px; padding-top: 40px; padding-bottom: 48px; }
dialog { border: none; padding: 0; background: transparent; max-width: 96vw; max-height: 96vh; }
dialog::backdrop { background: rgb(0 0 0 / 0.8); }
dialog img { max-width: 96vw; max-height: 92vh; display: block; border-radius: 6px; }
dialog .close { position: fixed; top: 16px; right: 20px; font-size: 32px; line-height: 1; color: #fff; background: none; border: none; cursor: pointer; }
body.failures-only .scenario:not(.problem), body.failures-only .hide-when-filtered { display: none; }
@media (max-width: 760px) {
  .tally { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .compare, .two-column { grid-template-columns: 1fr; }
  .scenario summary { grid-template-columns: auto 1fr; }
  .scenario summary .small { grid-column: 1 / -1; }
  .step { flex-direction: column; }
  .about dl { grid-template-columns: 1fr; }
}
@media print { .toggle, button.copy, dialog { display: none; } }
`;

const SCRIPT = `
document.getElementById('failures-only').addEventListener('change', (event) => {
  document.body.classList.toggle('failures-only', event.target.checked);
});
const lightbox = document.getElementById('lightbox');
document.addEventListener('click', (event) => {
  const shot = event.target.closest('.shot');
  if (shot) { lightbox.querySelector('img').src = shot.querySelector('img').src; lightbox.showModal(); return; }
  if (event.target === lightbox) { lightbox.close(); }
  const copy = event.target.closest('button.copy');
  if (copy) {
    const text = document.getElementById(copy.dataset.copy).value;
    navigator.clipboard.writeText(text).then(() => {
      const label = copy.textContent; copy.textContent = 'Copied'; copy.classList.add('done');
      setTimeout(() => { copy.textContent = label; copy.classList.remove('done'); }, 1600);
    });
  }
});
`;
