/** Downloads the transcription model into its cache, if it isn't there yet,
 * and prints its directory. The worker does the same when it starts; run
 * this to fill a volume ahead of time:
 *
 *   bun apps/api/scripts/transcribe-model.ts
 */
import { ensureModel, modelSourceFromEnv } from "../src/transcription/model";

async function main() {
    const source = modelSourceFromEnv();
    if (!source) {
        console.log(process.env.TRANSCRIBE_MODEL_DIR);
        return;
    }
    console.error(`Checking ${source.repo}@${source.revision}`);
    const result = await ensureModel(source);
    console.error(result.downloaded ? "Downloaded" : "Found in the cache");
    console.log(result.dir);
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
