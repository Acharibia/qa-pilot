import { spawnSync } from 'node:child_process';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile, loadProfile, ProfileError } from './lib/profile.mjs';
import { searchQuery, similarity } from './lib/similarity.mjs';

/** Below this, a ticket is too different to mention. */
const MIN_SCORE = 0.3;

/**
 * Looks for tickets that may already describe a bug, before it is written up or filed:
 * open and closed issues in the profile's GitHub tracker, ranked by how much of the bug's
 * wording they share.
 *
 * Usage: qa-pilot similar-bugs "<bug summary>" [--repo owner/name]
 *   The repository is --repo or tracker.github in qa-pilot.yml. Needs the gh command, logged in.
 *   For Jira, Linear and other trackers, Claude searches them through the tester's connectors.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { positional, flags } = parseArgs(args);
    const summary = positional.join(' ').trim();
    if (!summary) {
        return print({ ok: false, error: 'Use: qa-pilot similar-bugs "<bug summary>"' });
    }

    let repo = typeof flags.repo === 'string' ? flags.repo : null;
    if (!repo) {
        try {
            repo = loadProfile(findProfileFile(flags.profile)).profile.tracker?.github ?? null;
        } catch (error) {
            if (!(error instanceof ProfileError)) {
                throw error;
            }
        }
    }
    if (!repo) {
        return print({
            ok: false,
            error: 'No tracker to search. Add tracker.github (owner/name) to qa-pilot.yml, or pass --repo. For Jira or Linear, search it through a connector instead.',
        });
    }

    const query = searchQuery(summary);
    if (!query) {
        return print({ ok: false, error: 'The summary has no distinctive words to search for.' });
    }
    const result = spawnSync('gh', ['issue', 'list', '--repo', repo, '--state', 'all', '--search', query, '--limit', '30', '--json', 'number,title,url,state,updatedAt,labels'], {
        encoding: 'utf8',
    });
    if (result.error || result.status !== 0) {
        return print({ ok: false, error: `Could not search ${repo} with gh: ${(result.stderr || result.error?.message || '').trim()}` });
    }

    const tickets = JSON.parse(result.stdout || '[]')
        .map((issue) => ({
            number: issue.number,
            title: issue.title,
            url: issue.url,
            state: issue.state.toLowerCase(),
            updated: issue.updatedAt?.slice(0, 10) ?? null,
            score: similarity(summary, `${issue.title} ${(issue.labels ?? []).map((label) => label.name).join(' ')}`),
        }))
        .filter((ticket) => ticket.score >= MIN_SCORE)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

    return print({
        ok: true,
        repo,
        searched: query,
        tickets,
        note:
            tickets.length > 0
                ? 'Read each before deciding: the same bug means adding this evidence to it instead of a new write-up; a closed one may mean it came back.'
                : 'Nothing similar found.',
    });
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
