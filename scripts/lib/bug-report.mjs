/**
 * Turns a kebab-case scenario name into words: "add-valid-invoice" → "Add valid invoice".
 *
 * @param {string} title
 * @returns {string}
 */
export function humanize(title) {
    const words = title.replace(/[-_]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * @param {string} classification
 * @returns {string}
 */
export function classificationLabel(classification) {
    return (
        {
            'app-bug': 'App bug',
            'test-problem': 'Test problem',
            environment: 'Environment',
            'spec-unclear': 'Spec unclear',
        }[classification] ?? classification
    );
}

/**
 * A ticket-ready Markdown write-up for one failed scenario. App bugs read as bug reports;
 * unclear specs read as questions for the product owner.
 *
 * @param {any} results
 * @param {any} scenario
 * @param {{ clip?: string | null }} [options] the scenario's clip, when one was made
 * @returns {string}
 */
export function bugMarkdown(results, scenario, options = {}) {
    const { run } = results;
    const failure = scenario.failure;
    const isQuestion = scenario.classification === 'spec-unclear';
    const severity = scenario.severity ? `[${capitalize(scenario.severity)}] ` : '';
    const lines = [
        isQuestion ? `# Question: ${failure.summary}` : `# ${severity}${failure.summary}`,
        '',
        `**Feature:** ${run.feature} · **App:** ${run.appName} · **Environment:** ${run.environment} (${run.baseUrl})` +
            (run.role ? ` · **Role:** ${run.role}` : ''),
        `**Scenario:** ${scenario.id} ${humanize(scenario.title)} · **Priority:** ${scenario.priority}` +
            (scenario.covers.length ? ` · **Covers:** ${scenario.covers.join(', ')}` : ''),
        `**Classification:** ${classificationLabel(scenario.classification)}` +
            (scenario.reproducibility ? ` · **Reproduces:** ${scenario.reproducibility}` : '') +
            ` · **Found:** ${run.finishedAt.slice(0, 10)} (QA Pilot run ${run.id})`,
        '',
        '## Steps to reproduce',
        '',
        ...failure.stepsToReproduce.map((step, index) => `${index + 1}. ${step}`),
        '',
        isQuestion ? '## What the criteria leave open' : '## Expected',
        '',
        failure.expected,
        '',
        isQuestion ? '## What the app does today' : '## Actual',
        '',
        failure.actual,
        '',
        '## Evidence',
        '',
        ...failureScreenshots(scenario).map((path) => `- Screenshot: \`${path}\``),
        ...(scenario.video ? [`- Video: \`${scenario.video}\``] : []),
        ...(options.clip ? [`- Clip (GIF): \`${options.clip}\``] : []),
        ...(scenario.trace ? [`- Trace: \`${scenario.trace}\` (open with \`npx playwright show-trace ${scenario.trace}\`)`] : []),
        ...failure.evidence.network.map(
            (entry) =>
                `- Network: ${entry.method} ${entry.url} → ${entry.status ?? 'no response'}` +
                (entry.durationMs != null ? ` (${Math.round(entry.durationMs)} ms)` : '') +
                (entry.excerpt ? ` \`${entry.excerpt.replaceAll('`', "'")}\`` : ''),
        ),
        ...failure.evidence.console.map((line) => `- Console: \`${line.replaceAll('`', "'")}\``),
        '',
    ];
    if (failure.suspectedCause) {
        lines.push('## Suspected cause (a guess)', '', failure.suspectedCause, '');
    }
    if (failure.alsoAffects) {
        lines.push('## May also affect', '', failure.alsoAffects, '');
    }
    if (failure.relatedTickets?.length) {
        lines.push('## Possibly reported already', '', ...failure.relatedTickets.map((ticket) => `- [${ticket.title}](${ticket.url})${ticket.state ? ` (${ticket.state})` : ''}`), '');
    }
    lines.push('_Paths are relative to the QA Pilot run folder._', '');
    return lines.join('\n');
}

/**
 * The screenshots that show a failure: the ones named as evidence, or else the failing
 * step's (or the last step's) screenshot.
 *
 * @param {any} scenario
 * @returns {string[]}
 */
export function failureScreenshots(scenario) {
    if (scenario.failure?.evidence.screenshots.length > 0) {
        return scenario.failure.evidence.screenshots;
    }
    const withShots = scenario.steps.filter((step) => step.screenshot);
    const step = withShots.find((candidate) => candidate.status === 'failed') ?? withShots.at(-1);
    return step ? [step.screenshot] : [];
}

/**
 * @param {string} value
 * @returns {string}
 */
function capitalize(value) {
    return value.charAt(0).toUpperCase() + value.slice(1);
}
