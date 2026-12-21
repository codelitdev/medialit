import { parseArgs } from "node:util";

/** Every option the CLI takes. */
export const CLI_OPTIONS = {
    endpoint: { type: "string" },
    json: { type: "boolean" },
    public: { type: "boolean" },
    private: { type: "boolean" },
    caption: { type: "string" },
    group: { type: "string" },
    path: { type: "string" },
    dir: { type: "string" },
    temp: { type: "boolean" },
    page: { type: "string" },
    limit: { type: "string" },
    "no-browser": { type: "boolean" },
    url: { type: "string" },
    events: { type: "string" },
    enable: { type: "boolean" },
    disable: { type: "boolean" },
    "video-streaming": { type: "string" },
    "hls-renditions": { type: "string" },
    webp: { type: "string" },
    "webp-quality": { type: "string" },
    captions: { type: "string" },
    replace: { type: "string" },
    "if-version": { type: "string" },
    name: { type: "string" },
    yes: { type: "boolean" },
    once: { type: "boolean" },
    ignore: { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
} as const;

type Options = Record<
    string,
    { type: "string" | "boolean"; short?: string; multiple?: boolean }
>;

/** An ID's characters: media IDs are 40 of them, app IDs 21. */
const ID_LIKE = /^-[A-Za-z0-9_-]{15,}$/;

/** The option an argument names, as `--name`, `--name=value` or `-h`. */
function optionOf(arg: string, options: Options): string | undefined {
    if (arg.startsWith("--")) {
        const name = arg.slice(2).split("=")[0];
        return name in options ? name : undefined;
    }
    if (/^-[A-Za-z]$/.test(arg)) {
        return Object.keys(options).find(
            (name) => options[name].short === arg[1],
        );
    }
    return undefined;
}

/**
 * IDs can start with "-", and `parseArgs` reads such an ID as an option:
 * after an option that takes a value (`--replace -P4v…`) it refuses the
 * value as ambiguous, and as a command argument (`get -P4v…`) it is an
 * unknown option. This rewrites both so they read as values: the option
 * as `--replace=-P4v…`, and command arguments after `--`, in order. Only
 * arguments shaped like an ID are touched, so a mistyped option is still
 * refused.
 */
export function protectIdArgs(argv: string[], options: Options): string[] {
    const out: string[] = [];
    const positionals: string[] = [];
    let moved = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--") {
            positionals.push(...argv.slice(i + 1));
            moved = true;
            break;
        }
        const option = optionOf(arg, options);
        if (option) {
            const next = argv[i + 1];
            if (
                options[option].type === "string" &&
                !arg.includes("=") &&
                next !== undefined &&
                ID_LIKE.test(next) &&
                !optionOf(next, options)
            ) {
                out.push(`--${option}=${next}`);
                i++;
                continue;
            }
            out.push(arg);
            if (
                options[option].type === "string" &&
                !arg.includes("=") &&
                next !== undefined
            ) {
                // The option's value, whatever it looks like.
                out.push(next);
                i++;
            }
            continue;
        }
        if (ID_LIKE.test(arg)) {
            positionals.push(arg);
            moved = true;
            continue;
        }
        if (arg.startsWith("-")) {
            // An unknown option: parseArgs refuses it.
            out.push(arg);
            continue;
        }
        // Once an argument moved after "--", the ones after it follow, so
        // the command sees them in order.
        if (moved) positionals.push(arg);
        else out.push(arg);
    }
    return moved ? [...out, "--", ...positionals] : out;
}

/** Parses the CLI's arguments. */
export function parseCliArgs(argv: string[]) {
    return parseArgs({
        args: protectIdArgs(argv, CLI_OPTIONS),
        allowPositionals: true,
        options: CLI_OPTIONS,
    });
}
