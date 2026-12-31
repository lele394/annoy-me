// On-device video compression, used before EVERY video upload (Send pictures/videos, Trips, Chat,
// Spicy): the clip is played through a canvas fitted into the 1080p/FHD box (shortest side ≤ 1080,
// longest side ≤ 1920) and re-encoded in real time with MediaRecorder at a resolution-scaled
// bitrate target, capped to the destination's byte budget. A fresh poster frame is captured from
// the compressed result. When the browser cannot re-encode (no MediaRecorder / canvas capture), the
// original bytes are kept and only the poster/geometry come from the source; every other error is
// reported to the caller as a user-facing message.

import { createVideoPoster } from '#lib/client/images.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import { videoExtension, videoMimeForFile } from '#lib/shared/media.ts';
import { planVideoCompression, type VideoCompressionPlan } from '#lib/shared/video-compress.ts';

export interface VideoCompressOptions {
	/** Output byte budget (defaults to LIMITS.maxVideoUploadBytes). */
	maxBytes?: number;
	/** 0…1 progress of the encode; 1 when the compressed video is ready. */
	onProgress?: (fraction: number) => void;
	signal?: AbortSignal;
}

export interface PreparedVideoUpload {
	/** Bytes to upload / encrypt (the compressed video, or the original when re-encoding is unsupported). */
	blob: Blob;
	mime: string;
	fileName: string;
	/** Output pixel dimensions (compressed result, or the source dimensions on fallback). */
	width: number;
	height: number;
	sourceWidth: number;
	sourceHeight: number;
	durationSec: number | null;
	/** Clean JPEG poster frame captured from the (compressed) video. */
	poster: Blob;
	posterWidth: number;
	posterHeight: number;
	/** True when the returned blob is the re-encoded 1080p-bounded result. */
	compressed: boolean;
	originalBytes: number;
}

interface VideoProbe {
	width: number;
	height: number;
	durationSec: number | null;
}

interface RecorderCandidate {
	recorderMime: string;
	mime: 'video/mp4' | 'video/webm';
}

const RECORDER_CANDIDATES: readonly RecorderCandidate[] = [
	{ recorderMime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', mime: 'video/mp4' },
	{ recorderMime: 'video/mp4;codecs=avc1.4D401E,mp4a.40.2', mime: 'video/mp4' },
	{ recorderMime: 'video/mp4;codecs=avc1,mp4a.40.2', mime: 'video/mp4' },
	{ recorderMime: 'video/mp4', mime: 'video/mp4' },
	{ recorderMime: 'video/webm;codecs=vp9,opus', mime: 'video/webm' },
	{ recorderMime: 'video/webm;codecs=vp8,opus', mime: 'video/webm' },
	{ recorderMime: 'video/webm', mime: 'video/webm' }
];

/** Recording candidates this browser claims to support (MP4 first for iPhone playback). */
function supportedRecorderCandidates(): RecorderCandidate[] {
	if (typeof MediaRecorder === 'undefined') return [];
	const out: RecorderCandidate[] = [];
	for (const candidate of RECORDER_CANDIDATES) {
		try {
			if (MediaRecorder.isTypeSupported(candidate.recorderMime)) out.push(candidate);
		} catch {
			// ignore unsupported queries
		}
	}
	return out;
}

/** Load a video element just long enough to read its displayed dimensions + duration. */
async function probeVideo(file: Blob): Promise<VideoProbe> {
	const url = URL.createObjectURL(file);
	const video = document.createElement('video');
	video.preload = 'metadata';
	video.muted = true;
	video.playsInline = true;
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error('video load timed out')), 15_000);
			video.onloadedmetadata = () => {
				window.clearTimeout(timer);
				resolve();
			};
			video.onerror = () => {
				window.clearTimeout(timer);
				reject(new Error('video decode failed'));
			};
			video.src = url;
			video.load();
		});
		const w = video.videoWidth;
		const h = video.videoHeight;
		if (!w || !h) throw new Error('missing video dimensions');
		let duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
		if (duration === null) {
			// MediaRecorder WebM clips often report `Infinity` until the browser seeks once.
			duration = await new Promise<number | null>((resolve) => {
				let settled = false;
				const finish = (value: number | null) => {
					if (settled) return;
					settled = true;
					window.clearTimeout(timer);
					video.ondurationchange = null;
					video.onseeked = null;
					resolve(value);
				};
				const timer = window.setTimeout(() => finish(null), 2000);
				const check = () => {
					if (Number.isFinite(video.duration) && video.duration > 0) finish(video.duration);
				};
				video.ondurationchange = check;
				video.onseeked = () => (Number.isFinite(video.duration) && video.duration > 0 ? finish(video.duration) : finish(null));
				try {
					video.currentTime = 1e7;
				} catch {
					finish(null);
				}
			});
		}
		return { width: w, height: h, durationSec: duration };
	} finally {
		video.onloadedmetadata = null;
		video.onerror = null;
		video.removeAttribute('src');
		try {
			video.load();
		} catch {
			// ignore
		}
		URL.revokeObjectURL(url);
	}
}

/** Real-time re-encode of one clip with a specific recorder MIME. Resolves with the video blob. */
async function recordVideoOnce(
	file: Blob,
	candidate: RecorderCandidate,
	plan: VideoCompressionPlan,
	durationSec: number | null,
	onProgress: ((fraction: number) => void) | undefined,
	signal: AbortSignal | undefined
): Promise<Blob> {
	const url = URL.createObjectURL(file);
	const video = document.createElement('video');
	video.preload = 'auto';
	video.playsInline = true;
	let audioCtx: AudioContext | null = null;
	let stream: MediaStream | null = null;
	let recorder: MediaRecorder | null = null;
	let raf = 0;
	let interval = 0;
	let ended = false;
	let aborted = false;
	let mediaDone: () => void = () => {};
	const onAbort = () => {
		aborted = true;
		try {
			video.pause();
		} catch {
			// ignore
		}
		try {
			if (recorder && recorder.state !== 'inactive') recorder.stop();
		} catch {
			// ignore
		}
		mediaDone();
	};
	const drawFrame = (ctx: CanvasRenderingContext2D) => {
		if (video.readyState >= 2) ctx.drawImage(video, 0, 0, plan.width, plan.height);
		if (durationSec && durationSec > 0 && Number.isFinite(video.currentTime)) {
			onProgress?.(Math.min(0.99, Math.max(0, video.currentTime / durationSec)));
		}
	};
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error('video load timed out')), 15_000);
			video.onloadeddata = () => {
				window.clearTimeout(timer);
				resolve();
			};
			video.onerror = () => {
				window.clearTimeout(timer);
				reject(new Error('video decode failed'));
			};
			video.src = url;
			video.load();
		});
		if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
		const canvas = document.createElement('canvas');
		canvas.width = plan.width;
		canvas.height = plan.height;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('canvas unavailable');
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		const capture = canvas as HTMLCanvasElement & {
			captureStream?: (frameRate?: number) => MediaStream;
			webkitCaptureStream?: (frameRate?: number) => MediaStream;
		};
		const captureFn = capture.captureStream?.bind(canvas) ?? capture.webkitCaptureStream?.bind(canvas);
		if (!captureFn) throw new Error('canvas capture unsupported');
		stream = captureFn(30);
		// Audio: route the element through Web Audio into the recording stream (speakers stay silent).
		try {
			const AudioCtor =
				window.AudioContext ??
				(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
			if (AudioCtor) {
				audioCtx = new AudioCtor();
				const source = audioCtx.createMediaElementSource(video);
				const destination = audioCtx.createMediaStreamDestination();
				source.connect(destination);
				for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
				if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
			}
		} catch {
			// Fallback: some browsers expose audio tracks on the element's own capture stream.
			try {
				const el = video as HTMLVideoElement & {
					captureStream?: () => MediaStream;
					mozCaptureStream?: () => MediaStream;
				};
				const elStream = (el.captureStream ?? el.mozCaptureStream)?.call(video);
				for (const track of elStream?.getAudioTracks() ?? []) stream.addTrack(track);
			} catch {
				// Video-only encode (the clip has no usable audio in this browser).
			}
		}
		recorder = new MediaRecorder(stream, {
			mimeType: candidate.recorderMime,
			videoBitsPerSecond: plan.videoBitsPerSecond,
			audioBitsPerSecond: plan.audioBitsPerSecond
		});
		const chunks: Blob[] = [];
		recorder.ondataavailable = (event) => {
			if (event.data && event.data.size > 0) chunks.push(event.data);
		};
		const stopped = new Promise<void>((resolve) => {
			recorder!.onstop = () => resolve();
		});
		const done = new Promise<void>((resolve) => {
			mediaDone = resolve;
		});
		video.onended = () => {
			ended = true;
			mediaDone();
		};
		signal?.addEventListener('abort', onAbort, { once: true });
		recorder.start(500);
		const tick = () => {
			if (ended || aborted) return;
			drawFrame(ctx);
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		// Timers keep drawing even when requestAnimationFrame is throttled (tab in background).
		interval = window.setInterval(() => {
			if (!ended && !aborted) drawFrame(ctx);
		}, 100);
		try {
			await video.play();
		} catch (playErr) {
			// Autoplay with sound can be blocked after an await; retry muted (video only) before failing.
			video.muted = true;
			try {
				await video.play();
			} catch {
				throw playErr;
			}
		}
		const timeoutMs = (durationSec && durationSec > 0 ? durationSec * 1000 : 300_000) + 60_000;
		await Promise.race([
			done,
			new Promise<void>((_, reject) =>
				window.setTimeout(() => reject(new Error('video encode timed out')), timeoutMs)
			)
		]);
		drawFrame(ctx);
		onProgress?.(1);
		if (recorder.state !== 'inactive') recorder.stop();
		await stopped;
		if (aborted) throw new DOMException('Aborted', 'AbortError');
		if (chunks.length === 0) throw new Error('empty recording');
		return new Blob(chunks, { type: candidate.mime });
	} finally {
		signal?.removeEventListener('abort', onAbort);
		if (raf) cancelAnimationFrame(raf);
		if (interval) window.clearInterval(interval);
		video.onended = null;
		try {
			video.pause();
		} catch {
			// ignore
		}
		try {
			if (recorder && recorder.state !== 'inactive') recorder.stop();
		} catch {
			// ignore
		}
		for (const track of stream?.getTracks() ?? []) {
			try {
				track.stop();
			} catch {
				// ignore
			}
		}
		if (audioCtx) {
			try {
				await audioCtx.close();
			} catch {
				// ignore
			}
		}
		video.removeAttribute('src');
		try {
			video.load();
		} catch {
			// ignore
		}
		URL.revokeObjectURL(url);
	}
}

function videoFileNameFor(originalName: string, mime: string): string {
	const base = (originalName || 'video').replace(/\.[^.]+$/, '') || 'video';
	return `${base}.${videoExtension(mime)}`;
}

/**
 * Compress a chosen video into the 1080p/FHD box (≤ 1920×1080) within `maxBytes` and capture a
 * poster frame. Falls back to the original bytes only when the browser lacks MediaRecorder/canvas
 * capture; throws a user-facing error when the video cannot be decoded at all.
 */
export async function prepareVideoForUpload(
	file: File,
	options: VideoCompressOptions = {}
): Promise<PreparedVideoUpload> {
	const maxBytes = options.maxBytes ?? LIMITS.maxVideoUploadBytes;
	if (file.size <= 0) throw new Error('That video file is empty — try another one.');
	let probe: VideoProbe;
	try {
		probe = await probeVideo(file);
	} catch {
		throw new Error("Couldn't read that video — try another one (MP4, MOV or WebM).");
	}

	let plan = planVideoCompression({
		width: probe.width,
		height: probe.height,
		durationSec: probe.durationSec,
		originalBytes: file.size,
		maxBytes
	});
	const candidates = supportedRecorderCandidates();
	let compressedBlob: Blob | null = null;
	let outputMime = videoMimeForFile(file);
	/** Plan that produced `compressedBlob` (may be smaller than the initial 1080p box). */
	let chosenPlan: VideoCompressionPlan | null = null;
	/** Last attempt that finished but overshot `maxBytes` (its plan is shrunk for the next try). */
	let overshoot: { size: number; plan: VideoCompressionPlan } | null = null;
	const MAX_ATTEMPTS = 3;
	for (
		let attempt = 0;
		attempt < MAX_ATTEMPTS && !compressedBlob && candidates.length > 0;
		attempt += 1
	) {
		let produced = false;
		for (const candidate of candidates) {
			if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
			try {
				const blob = await recordVideoOnce(
					file,
					candidate,
					plan,
					probe.durationSec,
					options.onProgress,
					options.signal
				);
				produced = true;
				if (blob.size <= maxBytes) {
					compressedBlob = blob;
					outputMime = candidate.mime;
					chosenPlan = plan;
					break;
				}
				// The encoder overshot the budget (detailed/noisy frames, or the bitrate hint was not
				// honoured closely): remember it and retry with a smaller frame box + scaled bitrate.
				overshoot = { size: blob.size, plan };
				break;
			} catch (err) {
				if ((err as Error)?.name === 'AbortError' || options.signal?.aborted) throw err;
				// Try the next recorder MIME candidate; if none works we fall back to the original.
			}
		}
		if (compressedBlob || !produced || !overshoot) break;
		if (attempt === MAX_ATTEMPTS - 1) {
			throw new Error('That video is still too large after compression — try a shorter clip.');
		}
		// Output size roughly scales with pixel count: shrink both dimensions by the needed factor
		// (15% safety margin) and scale the bitrate target by the new area (even dims for H.264).
		const ratio = Math.max(0.2, Math.min(0.85, Math.sqrt((maxBytes / overshoot.size) * 0.85)));
		const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
		const width = even(overshoot.plan.width * ratio);
		const height = even(overshoot.plan.height * ratio);
		if (width < 160 || height < 120) {
			throw new Error('That video is still too large after compression — try a shorter clip.');
		}
		const areaRatio = (width * height) / Math.max(1, overshoot.plan.width * overshoot.plan.height);
		plan = {
			...overshoot.plan,
			width,
			height,
			videoBitsPerSecond: Math.max(100_000, Math.round(overshoot.plan.videoBitsPerSecond * areaRatio))
		};
	}

	let width = probe.width;
	let height = probe.height;
	const sourceWidth = probe.width;
	const sourceHeight = probe.height;
	if (compressedBlob && chosenPlan) {
		width = chosenPlan.width;
		height = chosenPlan.height;
	} else if (!compressedBlob) {
		options.onProgress?.(1);
	}

	const blob = compressedBlob ?? file;
	const mime = compressedBlob ? outputMime : videoMimeForFile(file);
	const fileName = compressedBlob ? videoFileNameFor(file.name, mime) : file.name || `video.${videoExtension(mime)}`;

	let poster: { blob: Blob; width: number; height: number } | null = null;
	try {
		const captured = await createVideoPoster(new File([blob], fileName, { type: mime }));
		poster = { blob: captured.blob, width: captured.width, height: captured.height };
	} catch {
		poster = null;
	}
	if (!poster) {
		try {
			const captured = await createVideoPoster(file);
			poster = { blob: captured.blob, width: captured.width, height: captured.height };
		} catch {
			throw new Error("Couldn't read that video — try another one (MP4, MOV or WebM).");
		}
	}
	return {
		blob,
		mime,
		fileName,
		width,
		height,
		sourceWidth,
		sourceHeight,
		durationSec: probe.durationSec,
		poster: poster.blob,
		posterWidth: poster.width,
		posterHeight: poster.height,
		compressed: compressedBlob !== null,
		originalBytes: file.size
	};
}
