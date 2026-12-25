// Runs ffmpeg/ffprobe to turn an uploaded MOV or WebM into the MP4 Gymdesk
// stores, plus one preview frame taken from that MP4 (#4117). Every decision —
// the arguments, the limits, reading ffprobe's answer — is `domain/
// videoTranscode.ts`'s; this module only spawns processes and moves files.
//
// ffmpeg needs a seekable input (a MOV usually keeps its index at the end), so
// the upload is written to a private temporary directory and the whole directory
// is removed in a `finally`, whatever happens: a failed or timed-out conversion
// leaves no file behind. One conversion runs at a time in the process, with a
// thread cap and a timeout, so a burst of uploads cannot take the host.

import { spawn } from 'node:child_process';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  TranscodeFailure,
  VideoInputContainer,
  exerciseVideoMaxDurationSeconds,
  exerciseVideoTranscodeTimeoutMs,
  ffmpegFrameArgs,
  ffmpegTranscodeArgs,
  ffprobeArgs,
  parseProbe,
  previewFrameTimestamp,
} from '../domain/videoTranscode';
import { logger } from '../lib/logger';

/** The binaries, overridable for a host that keeps them off `PATH`. */
const ffmpegBin = () => process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobeBin = () => process.env.FFPROBE_PATH || 'ffprobe';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  missing: boolean;
}

function run(bin: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (result: Omit<RunResult, 'stdout' | 'stderr' | 'timedOut'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout, stderr: stderr.slice(-2000), timedOut });
    };
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { if (stdout.length < 1_000_000) stdout += chunk; });
    child.stderr.on('data', (chunk) => { if (stderr.length < 100_000) stderr += chunk; });
    child.on('error', (err: NodeJS.ErrnoException) => finish({ code: null, missing: err.code === 'ENOENT' }));
    child.on('close', (code) => finish({ code, missing: false }));
  });
}

let active = false;
const waiting: Array<() => void> = [];

async function withTranscodeSlot<T>(task: () => Promise<T>): Promise<T> {
  if (active) await new Promise<void>((resolve) => waiting.push(resolve));
  active = true;
  try {
    return await task();
  } finally {
    active = false;
    waiting.shift()?.();
  }
}

export type TranscodeResult =
  | { ok: true; video: Buffer; frame: Buffer }
  | { ok: false; failure: TranscodeFailure };

const INPUT_EXTENSION: Record<Exclude<VideoInputContainer, 'mp4'>, string> = { mov: '.mov', webm: '.webm' };

/**
 * The MP4 (H.264) a MOV or WebM converts to, and a PNG frame drawn from that MP4,
 * or why there is none. Never throws for a bad file; nothing is left on disk.
 */
export async function transcodeToMp4(
  input: Buffer,
  container: Exclude<VideoInputContainer, 'mp4'>,
): Promise<TranscodeResult> {
  return withTranscodeSlot(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gymdesk-video-'));
    const deadline = Date.now() + exerciseVideoTranscodeTimeoutMs();
    const remaining = () => Math.max(1000, deadline - Date.now());
    try {
      const inputPath = path.join(dir, `input${INPUT_EXTENSION[container]}`);
      const outputPath = path.join(dir, 'output.mp4');
      const framePath = path.join(dir, 'frame.png');
      // `wx`: the file is always a new one, never something already at that path.
      const inputFile = await open(inputPath, 'wx', 0o600);
      try {
        await inputFile.writeFile(input);
      } finally {
        await inputFile.close();
      }

      const probed = await run(ffprobeBin(), ffprobeArgs(inputPath), remaining());
      if (probed.missing) return { ok: false, failure: 'transcoder_unavailable' };
      if (probed.timedOut) return { ok: false, failure: 'conversion_failed' };
      const probe = probed.code === 0 ? parseProbe(probed.stdout) : null;
      if (!probe) return { ok: false, failure: 'unreadable' };
      if (!probe.hasVideo) return { ok: false, failure: 'no_video_track' };
      const maxDuration = exerciseVideoMaxDurationSeconds();
      if (probe.duration != null && probe.duration > maxDuration) return { ok: false, failure: 'too_long' };

      const converted = await run(ffmpegBin(), ffmpegTranscodeArgs(inputPath, outputPath, maxDuration), remaining());
      if (converted.missing) return { ok: false, failure: 'transcoder_unavailable' };
      if (converted.timedOut || converted.code !== 0) {
        logger.warn({ container, code: converted.code, timedOut: converted.timedOut, stderr: converted.stderr }, 'Exercise video conversion failed');
        return { ok: false, failure: 'conversion_failed' };
      }

      const drawn = await run(ffmpegBin(), ffmpegFrameArgs(outputPath, framePath, previewFrameTimestamp(probe.duration)), remaining());
      if (drawn.timedOut || drawn.code !== 0) {
        logger.warn({ container, code: drawn.code, stderr: drawn.stderr }, 'Exercise video preview frame extraction failed');
        return { ok: false, failure: 'conversion_failed' };
      }

      const [video, frame] = await Promise.all([readFile(outputPath), readFile(framePath)]);
      if (video.length === 0 || frame.length === 0) return { ok: false, failure: 'conversion_failed' };
      return { ok: true, video, frame };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((err) => {
        logger.warn({ err, dir }, 'Could not remove a video conversion temporary directory');
      });
    }
  });
}
