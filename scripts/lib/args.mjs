/**
 * Splits command-line arguments into positional values and --flags.
 * `--name value` and `--name=value` set a value; a bare `--name` is true.
 *
 * @param {string[]} args
 * @returns {{ positional: string[], flags: Record<string, string | true> }}
 */
export function parseArgs(args) {
    /** @type {string[]} */
    const positional = [];
    /** @type {Record<string, string | true>} */
    const flags = {};

    for (let index = 0; index < args.length; index++) {
        const argument = args[index];
        if (!argument.startsWith('--')) {
            positional.push(argument);
            continue;
        }
        const [name, inlineValue] = argument.slice(2).split(/=(.*)/s, 2);
        if (inlineValue !== undefined) {
            flags[name] = inlineValue;
        } else if (args[index + 1] !== undefined && !args[index + 1].startsWith('--')) {
            flags[name] = args[++index];
        } else {
            flags[name] = true;
        }
    }

    return { positional, flags };
}
