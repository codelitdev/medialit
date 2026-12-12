import { createRequire } from "node:module";
import { parseCliArgs } from "./args";
import * as commands from "./commands";
import { sync } from "./sync";

const HELP = `Usage: medialit <command> [options]

Commands:
  login                   Log in with your browser and choose an app
  logout                  Log out of the server
  whoami                  Show the server, account, app and storage used
  upload <files...>       Upload and seal files, then print their URLs
  ls                      List sealed files, newest first
  folders [folder]        Show the folders and files in a folder (default /)
  get <id>                Print a file's URL (a fresh one for private files)
  seal <id>               Keep a temporary upload
  update <id>             Move, rename or re-caption a file; its URL stays
  rm <id>                 Move a file to the trash
  trash                   List deleted files; they are kept 30 days
  trash restore <id>      Bring a file back from the trash
  trash rm <id>           Permanently delete a file in the trash
  trash empty --yes       Permanently delete everything in the trash
  webhooks ls             List webhook endpoints
  webhooks create <url>   Add an endpoint and print its signing secret
  webhooks update <id>    Change an endpoint (--url, --events, --enable, --disable)
  webhooks rotate <id>    Replace an endpoint's signing secret and print it
  webhooks secret <id>    Print an endpoint's signing secret
  webhooks test <id>      Send a signed test event to an endpoint
  webhooks rm <id>        Delete an endpoint
  settings                Show the app's media settings
  settings set            Change media settings (options below)
  sync <folder>           Keep a folder in two-way sync with the app

Options:
  --endpoint <url>      MediaLit server, for self-hosted instances
                        (default: the server you last logged in to,
                        or https://api.medialit.cloud)
  --json                Print JSON (sync: one JSON object per event)
  --public              upload: make files public. ls: only public files
  --private             ls: only private files
  --caption <text>      upload, update: caption for the files
  --group <name>        upload: put files in a group. ls: only that group.
                        update: the file's new group
  --path <path>         upload: one file's unique path, such as
                        /photos/beach.jpg (group /photos, name beach.jpg).
                        Fails if a file is already there (ignoring case).
                        update: move the file there
  --dir <folder>        upload: put each file at <folder>/<file name>, as
                        a unique path. ls: files in that folder and below.
                        update: move the file to that folder.
                        sync: the MediaLit folder to sync with
                        (default: the whole app)
  --temp                upload: don't seal, so unused files are deleted
  --replace <id>        upload: replace that file's content with the one
                        file given (same extension). It keeps its ID, URL,
                        path, caption and access
  --if-version <n>      upload --replace, update, rm: only if the file is
                        still at version n (its "version" in --json
                        output). Fails if someone changed it since
  --name <name>         update: the file's new name, same extension
  --page <n>, --limit <n>   ls, trash: page through files
  --yes                 trash empty: confirm permanently deleting
  --once                sync: sync once, print a summary and exit
  --ignore <pattern>    sync: skip matching files, such as '*.psd' or
                        'drafts/**'. Repeat for more patterns
  --no-browser          login: print the URL instead of opening it
  --url <url>           webhooks update: new receiving URL
  --events <list>       webhooks create/update: comma-separated events,
                        media.processing.ready, media.processing.failed,
                        media.captions.ready and media.updated
                        (default: the two processing events)
  --enable, --disable   webhooks create/update: turn sending on or off
  --video-streaming <off|hls|mp4>
                        settings set: how sealed videos are prepared for
                        playback (apps start off). upload, seal: override
                        the app's setting for these files only
  --hls-renditions <list>
                        settings set: comma-separated HLS sizes from 1080p,
                        720p, 480p and 360p, or default
  --webp <on|off>       settings set: convert JPEG and PNG images to WebP at
                        seal. upload, seal: override for these files only;
                        off keeps them exactly as uploaded
  --webp-quality <n>    settings set: WebP quality, 1 to 100 (default 80)
  --captions <on|off>   settings set: make captions for sealed videos and
                        audio. upload, seal: override for these files only
  -h, --help            Show this help
  -v, --version         Show the version

Environment:
  MEDIALIT_API_KEY      Use an API key instead of logging in, for CI
  MEDIALIT_ENDPOINT     Same as --endpoint
`;

async function main(argv: string[]): Promise<void> {
    const { values, positionals } = parseCliArgs(argv);
    const flags: commands.Flags = {
        ...values,
        browser: !values["no-browser"],
        videoStreaming: values["video-streaming"],
        hlsRenditions: values["hls-renditions"],
        webpQuality: values["webp-quality"],
        ifVersion: values["if-version"],
    };
    const [command, ...args] = positionals;

    if (values.version) {
        const require = createRequire(import.meta.url);
        console.log(require("../package.json").version);
        return;
    }
    if (values.help || !command) {
        console.log(HELP);
        return;
    }

    switch (command) {
        case "login":
            return commands.login(flags);
        case "logout":
            return commands.logout(flags);
        case "whoami":
            return commands.whoami(flags);
        case "upload":
            return commands.upload(args, flags);
        case "ls":
        case "list":
            return commands.list(flags);
        case "folders":
            return commands.folders(args, flags);
        case "get":
            return commands.get(args, flags);
        case "seal":
            return commands.seal(args, flags);
        case "update":
            return commands.update(args, flags);
        case "rm":
        case "delete":
            return commands.remove(args, flags);
        case "trash":
            return commands.trash(args, flags);
        case "webhooks":
            return commands.webhooks(args, flags);
        case "settings":
            return commands.settings(args, flags);
        case "sync":
            return sync(args, {
                endpoint: values.endpoint,
                json: values.json,
                once: values.once,
                dir: values.dir,
                ignore: values.ignore,
            });
        default:
            throw new Error(
                `Unknown command "${command}". Run \`medialit --help\`.`,
            );
    }
}

main(process.argv.slice(2)).catch((err: Error) => {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
});
