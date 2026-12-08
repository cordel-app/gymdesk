// What a video upload *is*, and how a MOV or WebM becomes the MP4 Gymdesk stores
// (#4117). Pure: the bytes are judged here, the ffmpeg arguments are built here
// and ffprobe's answer is read here; `infra/videoTranscoder.ts` only runs the
// processes and moves the files.
//
// MP4 stays the one stored format: a MOV or WebM is converted to MP4 (H.264)
// before a key is built, so every key, URL, MIME type and derived preview keeps
// the `.mp4` contract of `domain/exerciseGenderMedia.ts`.

import { isMp4Brand, readMp4Metadata } from './mp4Video';

/** The containers an exercise video upload may arrive in. */
export type VideoInputContainer = 'mp4' | 'mov' | 'webm';

/** EBML's magic number, the first four bytes of every Matroska/WebM file. */
const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

/** The top-level atoms an old QuickTime file may start with when it has no `ftyp`. */
const QUICKTIME_LEADING_ATOMS = new Set(['moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

function boxType(bytes: Buffer, offset: number): string {
  return bytes.subarray(offset + 4, offset + 8).toString('latin1');
}

/**
 * Which container these bytes are, read from the file itself — never from the
 * `Content-Type` header or the file name, both of which are the client's word.
 *
 * - **mp4**: an ISO base media file whose brands put it in the MP4 family
 *   (`isMp4Brand()`, unchanged), so every file the MP4 path accepted before
 *   still takes that path untouched.
 * - **mov**: an ISO base media file branded QuickTime (`qt  `) and not MP4, or a
 *   pre-`ftyp` QuickTime file that starts with one of its own atoms.
 * - **webm**: an EBML header whose DocType is `webm` (a generic Matroska `.mkv`
 *   is not accepted).
 *
 * Anything else answers null.
 */
export function detectVideoContainer(body: unknown): VideoInputContainer | null {
  if (typeof body === 'string' || Array.isArray(body) || !Buffer.isBuffer(body)) return null;
  const bytes = body;
  if (bytes.length < 12) return null;

  if (bytes.subarray(0, 4).equals(EBML_MAGIC)) {
    // The DocType element (0x42 0x82) sits in the EBML header, inside the first bytes.
    const header = bytes.subarray(0, Math.min(bytes.length, 64));
    const docType = header.indexOf(Buffer.from([0x42, 0x82]));
    if (docType < 0) return null;
    return header.subarray(docType).includes('webm', 0, 'latin1') ? 'webm' : null;
  }

  const metadata = readMp4Metadata(bytes);
  if (metadata) {
    if (isMp4Brand(metadata)) return 'mp4';
    const brands = [metadata.majorBrand, ...metadata.compatibleBrands];
    return brands.includes('qt  ') ? 'mov' : null;
  }

  const size = bytes.readUInt32BE(0);
  return (size === 1 || size >= 8) && QUICKTIME_LEADING_ATOMS.has(boxType(bytes, 0)) ? 'mov' : null;
}

/** Whether a container has to be converted before it is stored. */
export function needsTranscode(container: VideoInputContainer): boolean {
  return container !== 'mp4';
}

// ─── Limits ───────────────────────────────────────────────────────────────────

export const EXERCISE_VIDEO_DEFAULT_MAX_DURATION_SECONDS = 180;
export const EXERCISE_VIDEO_MAX_DURATION_CEILING_SECONDS = 600;
export const EXERCISE_VIDEO_DEFAULT_TRANSCODE_TIMEOUT_SECONDS = 120;
export const EXERCISE_VIDEO_TRANSCODE_TIMEOUT_CEILING_SECONDS = 600;

function boundedSeconds(raw: string | undefined, fallback: number, ceiling: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.min(value, ceiling) : fallback;
}

/**
 * The longest clip a MOV or WebM may be (`EXERCISE_VIDEO_MAX_DURATION_SECONDS`,
 * default 180, clamped at 600). Read per call so a test sees the current value.
 * An exercise demonstration is seconds long; this is what keeps one upload from
 * holding the transcoder for minutes.
 */
export function exerciseVideoMaxDurationSeconds(): number {
  return boundedSeconds(
    process.env.EXERCISE_VIDEO_MAX_DURATION_SECONDS,
    EXERCISE_VIDEO_DEFAULT_MAX_DURATION_SECONDS,
    EXERCISE_VIDEO_MAX_DURATION_CEILING_SECONDS,
  );
}

/**
 * How long one conversion may run before it is killed
 * (`EXERCISE_VIDEO_TRANSCODE_TIMEOUT_SECONDS`, default 120, clamped at 600).
 */
export function exerciseVideoTranscodeTimeoutMs(): number {
  return boundedSeconds(
    process.env.EXERCISE_VIDEO_TRANSCODE_TIMEOUT_SECONDS,
    EXERCISE_VIDEO_DEFAULT_TRANSCODE_TIMEOUT_SECONDS,
    EXERCISE_VIDEO_TRANSCODE_TIMEOUT_CEILING_SECONDS,
  ) * 1000;
}

/** The threads one ffmpeg process may use: a conversion must not take the whole host. */
export const TRANSCODE_THREADS = 2;

/** The longest side the converted video keeps: a demonstration clip needs no 4K. */
export const TRANSCODE_MAX_WIDTH = 1920;

// ─── ffprobe ──────────────────────────────────────────────────────────────────

export interface VideoProbe {
  hasVideo: boolean;
  hasAudio: boolean;
  /** Seconds, or null when the container does not say. */
  duration: number | null;
}

/** ffprobe's arguments for `probeVideo()`: the streams' types and the duration, as JSON. */
export function ffprobeArgs(inputPath: string): string[] {
  return [
    '-v', 'error',
    '-show_entries', 'stream=codec_type:format=duration',
    '-of', 'json',
    inputPath,
  ];
}

/** Reads ffprobe's JSON answer, or null when it is not one. */
export function parseProbe(stdout: string): VideoProbe | null {
  let parsed: any;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
  const duration = Number(parsed.format?.duration);
  return {
    hasVideo: streams.some((s) => s?.codec_type === 'video'),
    hasAudio: streams.some((s) => s?.codec_type === 'audio'),
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
  };
}

// ─── ffmpeg ───────────────────────────────────────────────────────────────────

/**
 * ffmpeg's arguments to turn the input into an MP4 (H.264, `yuv420p` so every
 * browser plays it, `faststart` so it plays before it has downloaded), its width
 * capped at {@link TRANSCODE_MAX_WIDTH} and kept even, the first video track and
 * the first audio track if there is one (AAC). `-t` bounds the output even if
 * the container lied about its duration.
 */
export function ffmpegTranscodeArgs(inputPath: string, outputPath: string, maxDurationSeconds: number): string[] {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-i', inputPath,
    '-t', String(maxDurationSeconds),
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', `scale='trunc(min(${TRANSCODE_MAX_WIDTH},iw)/2)*2':-2`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    '-threads', String(TRANSCODE_THREADS),
    '-f', 'mp4',
    outputPath,
  ];
}

/**
 * Where the preview frame is taken from: not frame zero (a demonstration's
 * first frame is often black), at most one second in, a short clip's midpoint.
 * The rule the browser uses for an MP4 (`posterTimestamp()` in the admin app).
 */
export function previewFrameTimestamp(duration: number | null): number {
  if (duration == null || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, duration / 2);
}

/** ffmpeg's arguments to draw one PNG frame of the converted MP4. */
export function ffmpegFrameArgs(videoPath: string, framePath: string, atSeconds: number): string[] {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', atSeconds.toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-f', 'image2', '-c:v', 'png',
    framePath,
  ];
}

/** Why a conversion produced no MP4. */
export type TranscodeFailure =
  | 'transcoder_unavailable'
  | 'unreadable'
  | 'no_video_track'
  | 'too_long'
  | 'conversion_failed';

export const TRANSCODE_FAILURE_MESSAGES: Record<TranscodeFailure, string> = {
  transcoder_unavailable: 'Video conversion is not available on this server; upload an MP4 (H.264) instead',
  unreadable: 'Video could not be read — the file may be corrupt',
  no_video_track: 'Video contains no video track',
  too_long: 'Video is longer than this server converts',
  conversion_failed: 'Video could not be converted to MP4',
};

/** The HTTP status a conversion failure answers with. */
export function transcodeFailureStatus(failure: TranscodeFailure): number {
  if (failure === 'transcoder_unavailable') return 503;
  if (failure === 'conversion_failed') return 422;
  return 400;
}
