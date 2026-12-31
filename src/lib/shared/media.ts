// Shared helpers for media kinds (photos vs videos) — safe on the client and the server.

/** True for video media (MP4 / MOV / WebM); trip and Picture-message videos keep their video mime type. */
export function isVideoMime(mime: string | null | undefined): boolean {
	return typeof mime === 'string' && mime.toLowerCase().startsWith('video/');
}

/** True for voice-message recordings (audio/webm, audio/mp4, audio/ogg). */
export function isAudioMime(mime: string | null | undefined): boolean {
	return typeof mime === 'string' && mime.toLowerCase().startsWith('audio/');
}

/** File extension for a voice recording mime type ("webm" | "m4a" | "ogg"). */
export function audioExtension(mime: string | null | undefined): 'webm' | 'm4a' | 'ogg' {
	const value = (mime ?? '').toLowerCase();
	if (value === 'audio/mp4' || value === 'audio/x-m4a' || value === 'audio/m4a') return 'm4a';
	if (value === 'audio/ogg') return 'ogg';
	return 'webm';
}

/** "photo" or "video" for a media mime type. */
export function mediaNoun(mime: string | null | undefined): 'photo' | 'video' {
	return isVideoMime(mime) ? 'video' : 'photo';
}

/** Playable MIME for a chosen video file: trust the declared video type, else the extension. */
export function videoMimeForFile(file: { name?: string; type?: string }): string {
	const declared = (file.type || '').toLowerCase();
	if (declared === 'video/mp4' || declared === 'video/quicktime' || declared === 'video/webm') {
		return declared;
	}
	const ext = (file.name || '').toLowerCase().split('.').pop() ?? '';
	if (ext === 'mov' || ext === 'qt') return 'video/quicktime';
	if (ext === 'webm') return 'video/webm';
	return 'video/mp4';
}

/** File extension for a video mime type ("mp4" | "mov" | "webm"). */
export function videoExtension(mime: string | null | undefined): 'mp4' | 'mov' | 'webm' {
	const value = (mime ?? '').toLowerCase();
	if (value === 'video/quicktime') return 'mov';
	if (value === 'video/webm') return 'webm';
	return 'mp4';
}

/**
 * File extension of the stored original picture: new uploads are JPEG ("jpg"); older rows are
 * WebP ("webp"). Used for the "Save image" download filename.
 */
export function imageExtension(mime: string | null | undefined): 'jpg' | 'webp' {
	return (mime ?? '').toLowerCase() === 'image/webp' ? 'webp' : 'jpg';
}

/**
 * Parse a single `Range: bytes=…` header against a file size.
 * Returns null (no usable range header), `{ start, end }` (inclusive), or `'invalid'` (416).
 */
export function parseByteRange(
	header: string | null,
	size: number
): { start: number; end: number } | 'invalid' | null {
	if (!header) return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match) return 'invalid';
	const [, rawStart, rawEnd] = match;
	if (rawStart === '' && rawEnd === '') return 'invalid';
	let start: number;
	let end: number;
	if (rawStart === '') {
		const suffix = Number(rawEnd);
		if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else {
		start = Number(rawStart);
		end = rawEnd === '' ? size - 1 : Number(rawEnd);
	}
	if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid';
	return { start, end: Math.min(end, size - 1) };
}

/**
 * Natural count label for a trip's photos + videos:
 *   3 photos · 0 videos → "3 photos"
 *   0 photos · 2 videos → "2 videos"
 *   4 photos · 1 video  → "4 photos · 1 video"
 */
export function mediaCountLabel(total: number, videos: number): string {
	const count = Math.max(0, Math.round(total));
	const videoCount = Math.min(count, Math.max(0, Math.round(videos)));
	if (count === 0) return '0 photos';
	if (videoCount === 0) return `${count} photo${count === 1 ? '' : 's'}`;
	const photos = count - videoCount;
	if (photos === 0) return `${videoCount} video${videoCount === 1 ? '' : 's'}`;
	return `${photos} photo${photos === 1 ? '' : 's'} · ${videoCount} video${videoCount === 1 ? '' : 's'}`;
}
