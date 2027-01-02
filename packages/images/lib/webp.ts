import { stat } from "node:fs/promises";
import type { ImageOrientation } from "./dimensions";
import { checkImageFile, type ImageLimits } from "./limits";
import { ProcessLimitError, runLimited } from "./process";
import type { Slots } from "./slots";

/** Formats `cwebp` reads. */
const CWEBP_INPUT_FORMATS = new Set(["png", "jpeg"]);

/** The ffmpeg filters that turn the stored pixels the way each EXIF
 * orientation says to show them. */
const ORIENTATION_FILTERS: Record<Exclude<ImageOrientation, 1>, string> = {
    2: "hflip",
    3: "hflip,vflip",
    4: "vflip",
    5: "transpose=cclock_flip",
    6: "transpose=clock",
    7: "transpose=clock_flip",
    8: "transpose=cclock",
};

/**
 * ffmpeg's arguments to turn a JPEG upright and write it as WebP. `cwebp`
 * can't turn an image and drops its EXIF, so it would leave the photo on its
 * side. Both encode with libwebp at the same quality.
 *
 * The orientation is applied here, not by ffmpeg, whose own handling depends
 * on its version. Errors are fatal because the WebP replaces the original:
 * ffmpeg would otherwise fill the missing part of a broken file with grey.
 */
function uprightArgs(
    input: string,
    output: string,
    quality: number,
    orientation: Exclude<ImageOrientation, 1>,
): string[] {
    return [
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-xerror",
        "-err_detect",
        "explode",
        // One thread each: threads count against the memory limit.
        "-filter_threads",
        "1",
        "-threads",
        "1",
        "-noautorotate",
        "-protocol_whitelist",
        "file",
        "-f",
        "jpeg_pipe",
        "-i",
        input,
        "-frames:v",
        "1",
        "-filter:v",
        `${ORIENTATION_FILTERS[orientation]},format=yuv420p`,
        "-threads",
        "1",
        "-c:v",
        "libwebp",
        "-quality",
        String(quality),
        "-f",
        "image2",
        "-update",
        "1",
        output,
    ];
}

export type WebpResult =
    | { status: "converted"; size: number }
    /** Not attempted: the original is kept, and that's expected. */
    | {
          status: "skipped";
          reason: "busy" | "too_large" | "too_many_pixels";
          message: string;
      }
    /** Attempted and failed: the original is kept. */
    | { status: "failed"; reason: "timeout" | "failed"; message: string };

export interface ConvertToWebpOptions {
    /** `cwebp -q`, 0 to 100. */
    quality: number;
    limits: ImageLimits;
    /** The process's conversion slots, sized `limits.concurrency`. */
    slots: Slots;
    /** Aborts the wait for a slot and kills a running conversion. An abort
     * rejects with a `ProcessLimitError` whose reason is `aborted`. */
    signal?: AbortSignal;
    /** Called once if `prlimit` isn't installed. */
    onNoPrlimit?: () => void;
}

function abortedError(): ProcessLimitError {
    return new ProcessLimitError("The conversion was aborted", "aborted");
}

/**
 * Converts a local PNG or JPEG file to WebP at `output`, within `limits`:
 *
 * 1. Inputs over `maxInputBytes`, or whose header declares more than
 *    `maxPixels` pixels, are skipped. The header is read without decoding.
 * 2. It waits up to `queueWaitMs` for one of `slots`, and is skipped as
 *    `busy` if none frees up.
 * 3. `cwebp`, or `ffmpeg` for a photo whose EXIF says to turn it, runs
 *    without a shell, in its own process group, under `prlimit --as` of
 *    `maxMemoryMb`. After `timeoutMs` the whole group is killed.
 *
 * Never throws for a bad or oversized image: the result says what happened.
 * Throws only when `signal` aborts it.
 */
export async function convertToWebp(
    input: string,
    output: string,
    options: ConvertToWebpOptions,
): Promise<WebpResult> {
    const { limits, slots, signal } = options;
    if (signal?.aborted) throw abortedError();

    const check = await checkImageFile(input, limits);
    if (!check.ok) {
        if (check.reason === "unreadable") {
            return {
                status: "failed",
                reason: "failed",
                message: check.message,
            };
        }
        return {
            status: "skipped",
            reason: check.reason,
            message: check.message,
        };
    }
    if (!CWEBP_INPUT_FORMATS.has(check.info.format)) {
        return {
            status: "failed",
            reason: "failed",
            message: `Can't convert ${check.info.format} images to WebP`,
        };
    }

    const release = await slots.acquire(limits.queueWaitMs, signal);
    if (signal?.aborted) {
        release?.();
        throw abortedError();
    }
    if (!release) {
        return {
            status: "skipped",
            reason: "busy",
            message: `No free conversion slot within ${limits.queueWaitMs} ms`,
        };
    }
    try {
        const quality = Math.min(100, Math.max(0, Math.round(options.quality)));
        const { orientation = 1 } = check.info;
        const [command, args] =
            orientation === 1
                ? [
                      "cwebp",
                      ["-quiet", "-q", String(quality), input, "-o", output],
                  ]
                : ["ffmpeg", uprightArgs(input, output, quality, orientation)];
        await runLimited(command, args, {
            timeoutMs: limits.timeoutMs,
            memoryMb: limits.maxMemoryMb,
            signal,
            onNoPrlimit: options.onNoPrlimit,
        });
        return { status: "converted", size: (await stat(output)).size };
    } catch (err) {
        if (err instanceof ProcessLimitError) {
            if (err.reason === "aborted") throw err;
            return {
                status: "failed",
                reason: err.reason,
                message: err.message,
            };
        }
        return {
            status: "failed",
            reason: "failed",
            message: (err as Error)?.message || "The conversion failed",
        };
    } finally {
        release();
    }
}
