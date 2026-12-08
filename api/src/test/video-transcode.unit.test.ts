// #4117 — what a video upload is, and the limits of converting a MOV or WebM.
import { afterEach, describe, expect, it } from 'vitest';
import { buildMp4, ftypBox } from './mp4-fixtures';
import {
  EXERCISE_VIDEO_DEFAULT_MAX_DURATION_SECONDS,
  detectVideoContainer,
  exerciseVideoMaxDurationSeconds,
  exerciseVideoTranscodeTimeoutMs,
  ffmpegTranscodeArgs,
  needsTranscode,
  parseProbe,
  previewFrameTimestamp,
  transcodeFailureStatus,
} from '../domain/videoTranscode';

const ebml = (docType: string) => Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x80 | docType.length]),
  Buffer.from(docType, 'latin1'),
  Buffer.alloc(32),
]);

describe('detectVideoContainer', () => {
  it('reads an MP4 as mp4, so the MP4 path is unchanged', () => {
    expect(detectVideoContainer(buildMp4({ mdatBytes: 64 }))).toBe('mp4');
    expect(needsTranscode('mp4')).toBe(false);
  });

  it('reads a QuickTime-branded file, or one that starts with a QuickTime atom, as mov', () => {
    expect(detectVideoContainer(Buffer.concat([ftypBox('qt  ', ['qt  ']), Buffer.alloc(16)]))).toBe('mov');
    const wide = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('wide'), Buffer.alloc(16)]);
    expect(detectVideoContainer(wide)).toBe('mov');
    expect(needsTranscode('mov')).toBe(true);
  });

  it('reads an EBML file whose DocType is webm as webm, and refuses matroska', () => {
    expect(detectVideoContainer(ebml('webm'))).toBe('webm');
    expect(detectVideoContainer(ebml('matroska'))).toBeNull();
  });

  it('refuses anything else, judged from the bytes and never a string', () => {
    expect(detectVideoContainer(Buffer.alloc(64))).toBeNull();
    expect(detectVideoContainer(Buffer.from('not a video at all, just text'))).toBeNull();
    expect(detectVideoContainer(Buffer.concat([ftypBox('3gp4', ['3gp4']), Buffer.alloc(16)]))).toBeNull();
    expect(detectVideoContainer('webm'.repeat(10))).toBeNull();
  });
});

describe('parseProbe', () => {
  it('reads the streams and the duration', () => {
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: 'video' }, { codec_type: 'audio' }], format: { duration: '2.04' } })))
      .toEqual({ hasVideo: true, hasAudio: true, duration: 2.04 });
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: 'audio' }], format: {} })))
      .toEqual({ hasVideo: false, hasAudio: true, duration: null });
  });

  it('answers null for something that is not ffprobe JSON', () => {
    expect(parseProbe('')).toBeNull();
    expect(parseProbe('nope')).toBeNull();
  });
});

describe('limits', () => {
  afterEach(() => {
    delete process.env.EXERCISE_VIDEO_MAX_DURATION_SECONDS;
    delete process.env.EXERCISE_VIDEO_TRANSCODE_TIMEOUT_SECONDS;
  });

  it('defaults, configures and clamps the duration and the timeout', () => {
    expect(exerciseVideoMaxDurationSeconds()).toBe(EXERCISE_VIDEO_DEFAULT_MAX_DURATION_SECONDS);
    process.env.EXERCISE_VIDEO_MAX_DURATION_SECONDS = '30';
    expect(exerciseVideoMaxDurationSeconds()).toBe(30);
    process.env.EXERCISE_VIDEO_MAX_DURATION_SECONDS = '99999';
    expect(exerciseVideoMaxDurationSeconds()).toBe(600);
    process.env.EXERCISE_VIDEO_MAX_DURATION_SECONDS = 'abc';
    expect(exerciseVideoMaxDurationSeconds()).toBe(EXERCISE_VIDEO_DEFAULT_MAX_DURATION_SECONDS);
    expect(exerciseVideoTranscodeTimeoutMs()).toBe(120_000);
    process.env.EXERCISE_VIDEO_TRANSCODE_TIMEOUT_SECONDS = '5000';
    expect(exerciseVideoTranscodeTimeoutMs()).toBe(600_000);
  });

  it('bounds the output length and the threads, and encodes H.264 with faststart', () => {
    const args = ffmpegTranscodeArgs('/in.mov', '/out.mp4', 45);
    expect(args.join(' ')).toContain('-t 45');
    expect(args.join(' ')).toContain('-c:v libx264');
    expect(args.join(' ')).toContain('-pix_fmt yuv420p');
    expect(args.join(' ')).toContain('-movflags +faststart');
    expect(args.join(' ')).toContain('-threads 2');
    expect(args[args.length - 1]).toBe('/out.mp4');
  });

  it('takes the preview at most one second in', () => {
    expect(previewFrameTimestamp(10)).toBe(1);
    expect(previewFrameTimestamp(1)).toBe(0.5);
    expect(previewFrameTimestamp(null)).toBe(0);
  });

  it('answers 503 for no transcoder, 422 for a failed conversion and 400 for a bad file', () => {
    expect(transcodeFailureStatus('transcoder_unavailable')).toBe(503);
    expect(transcodeFailureStatus('conversion_failed')).toBe(422);
    expect(transcodeFailureStatus('no_video_track')).toBe(400);
    expect(transcodeFailureStatus('too_long')).toBe(400);
  });
});
