/** Words that say nothing about which bug it is. */
const STOP_WORDS = new Set(
    'a an the and or but if then than of in on at to for from by with without into onto is are was were be been being it its this that these those as not no can cannot cant does doesnt do dont when after before while every any all some only also still again so too very just more most less least there their they them we our you your he she his her i me my has have had will would should could may might must shows show see seen page button click clicked user users get gets got make makes made'.split(
        ' ',
    ),
);

/**
 * The words of a bug summary that tell it apart: lowercase, no punctuation or common words.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function keywords(text) {
    return [
        ...new Set(
            String(text)
                .toLowerCase()
                .normalize('NFKD')
                .replace(/[̀-ͯ]/g, '')
                .replace(/[^a-z0-9\s-]/g, ' ')
                .split(/[\s-]+/)
                .filter((word) => word.length > 2 && !STOP_WORDS.has(word))
                .map((word) => word.replace(/(ies)$/, 'y').replace(/(?<=[a-z]{3})(es|s)$/, '')),
        ),
    ];
}

/**
 * How much two texts are about the same thing, from 0 to 1: the share of the bug's
 * distinctive words that the ticket also has.
 *
 * @param {string} bug
 * @param {string} ticket
 * @returns {number}
 */
export function similarity(bug, ticket) {
    const bugWords = keywords(bug);
    if (bugWords.length === 0) {
        return 0;
    }
    const ticketWords = new Set(keywords(ticket));
    const shared = bugWords.filter((word) => ticketWords.has(word)).length;
    return Math.round((shared / bugWords.length) * 100) / 100;
}

/**
 * The search to send the tracker: the bug's most distinctive words joined with OR, so a
 * ticket worded differently still comes back to be scored.
 *
 * @param {string} summary
 * @returns {string}
 */
export function searchQuery(summary) {
    return keywords(summary)
        .sort((a, b) => b.length - a.length)
        .slice(0, 5)
        .join(' OR ');
}
