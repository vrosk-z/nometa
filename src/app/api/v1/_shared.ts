import { CoreError } from "@nometa/core";

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
/** Per-key request cap within the sliding window. */
const RATE_LIMIT = 20;
/** Hard cap on total requests within the window, across every key. */
const GLOBAL_RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;
/** Prune idle keys from `rateWindows` once it grows past this many entries. */
const RATE_MAP_MAX_ENTRIES = 1000;

const BASE_HEADERS = {
	"Access-Control-Allow-Headers": "Content-Type",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Expose-Headers": "X-NoMeta-Verified, X-NoMeta-Removed-Count",
	// Responses carry per-request file metadata or cleaned files; never cache.
	"Cache-Control": "no-store",
	// JSON and binary API responses must never be sniffed into HTML/script.
	"X-Content-Type-Options": "nosniff",
};

const MAX_ATTACHMENT_NAME_LENGTH = 150;

function stripControlChars(value: string): string {
	let result = "";
	for (const char of value) {
		const code = char.codePointAt(0) ?? 0;
		// Drop controls and lone surrogates: encodeURIComponent throws URIError
		// on unpaired surrogates, and for...of only yields genuine pairs here.
		if (code < 0x20 || code === 0x7f) continue;
		if (code >= 0xd800 && code <= 0xdfff) continue;
		result += char;
	}
	return result;
}

/**
 * Build a safe Content-Disposition value for an untrusted uploaded filename.
 * The quoted ASCII fallback cannot terminate the quoted-string or inject a
 * header (no quotes, backslashes, path separators, CR/LF, or control bytes);
 * `filename*` carries the original UTF-8 name percent-encoded per RFC 5987.
 */
export function attachmentContentDisposition(filename: string): string {
	const base = filename.split(/[\\/]/).pop() ?? "";
	const stripped = stripControlChars(base).trim();
	const candidate =
		stripped.length > 0 && !/^\.+$/.test(stripped)
			? Array.from(stripped).slice(0, MAX_ATTACHMENT_NAME_LENGTH).join("")
			: "download";
	const ascii = candidate
		.replace(/[^\x20-\x7e]/g, "_")
		.replace(/["\\;]/g, "_")
		.replace(/^\.+/, "")
		.trim();
	const safeAscii = /[A-Za-z0-9]/.test(ascii) ? ascii : "download";
	const encoded = encodeURIComponent(candidate).replace(
		/['()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

const FILE_TOO_LARGE_MESSAGE =
	"Files must be 4 MB or smaller on the hosted API. Self-host to remove this limit.";

const rateWindows = new Map<string, number[]>();
/** Timestamps of every request in the window, regardless of key. */
let globalWindow: number[] = [];

type ErrorBody = {
	error: string;
	message: string;
};

class ApiError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.code = code;
	}
}

export function corsHeaders(extra?: HeadersInit): Headers {
	const headers = new Headers(BASE_HEADERS);
	if (extra) {
		for (const [name, value] of new Headers(extra)) headers.set(name, value);
	}
	return headers;
}

export function optionsResponse(): Response {
	return new Response(null, { status: 204, headers: corsHeaders() });
}

export function methodNotAllowedResponse(): Response {
	return errorResponse(
		405,
		"METHOD_NOT_ALLOWED",
		"Use POST for this endpoint.",
		{
			Allow: "POST, OPTIONS",
		},
	);
}

export function errorResponse(
	status: number,
	error: string,
	message: string,
	extraHeaders?: HeadersInit,
): Response {
	return Response.json({ error, message } satisfies ErrorBody, {
		status,
		headers: corsHeaders(extraHeaders),
	});
}

// X-Forwarded-For (and X-Real-IP) are client-supplied and trivially spoofed
// without a trusted reverse proxy terminating them in front of this service.
// The per-IP window below is therefore advisory only: useful when a proxy
// IS trusted, worthless against an attacker who rotates the header. The
// global window in `enforceRateLimit` is the hard backstop: it counts every
// request regardless of key, so XFF rotation cannot buy unlimited buckets.
function requestIp(request: Request): string {
	const forwarded = request.headers.get("x-forwarded-for")?.split(",", 1)[0];
	return forwarded?.trim() || request.headers.get("x-real-ip") || "unknown";
}

/** Drop keys whose entire timestamp history has aged out of the window, once
 * the map has grown large enough to bother. Runs inline (no timers) so it
 * only costs anything on the request that happens to cross the threshold. */
function pruneRateWindows(cutoff: number): void {
	if (rateWindows.size <= RATE_MAP_MAX_ENTRIES) {
		return;
	}
	for (const [key, timestamps] of rateWindows) {
		if (timestamps.every((timestamp) => timestamp <= cutoff)) {
			rateWindows.delete(key);
		}
	}
}

function enforceRateLimit(request: Request): void {
	const now = Date.now();
	const cutoff = now - RATE_WINDOW_MS;
	const ip = requestIp(request);
	const active = (rateWindows.get(ip) ?? []).filter(
		(timestamp) => timestamp > cutoff,
	);
	const activeGlobal = globalWindow.filter((timestamp) => timestamp > cutoff);

	if (active.length >= RATE_LIMIT || activeGlobal.length >= GLOBAL_RATE_LIMIT) {
		rateWindows.set(ip, active);
		globalWindow = activeGlobal;
		throw new ApiError(
			429,
			"RATE_LIMITED",
			"Too many requests. Try again in a minute.",
		);
	}

	active.push(now);
	activeGlobal.push(now);
	rateWindows.set(ip, active);
	globalWindow = activeGlobal;
	pruneRateWindows(cutoff);
}

function enforceDeclaredSize(request: Request): void {
	const contentLength = request.headers.get("content-length");
	if (contentLength !== null && Number(contentLength) > MAX_REQUEST_BYTES) {
		throw new ApiError(413, "FILE_TOO_LARGE", FILE_TOO_LARGE_MESSAGE);
	}
}

async function readBoundedBody(request: Request): Promise<ArrayBuffer> {
	if (!request.body) {
		throw new ApiError(400, "INVALID_REQUEST", "A multipart file is required.");
	}

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let byteLength = 0;

	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		byteLength += value.byteLength;
		if (byteLength > MAX_REQUEST_BYTES) {
			// undici's multipart encoder can enqueue one more chunk after cancel()
			// and reject on a later tick with ERR_INVALID_STATE; nothing awaits that
			// rejection, so it surfaces as an unhandled error. Swallow the cancel
			// outcome explicitly: the 413 below is the real result.
			await reader.cancel().catch(() => {});
			throw new ApiError(413, "FILE_TOO_LARGE", FILE_TOO_LARGE_MESSAGE);
		}
		chunks.push(value);
	}

	const body = new Uint8Array(byteLength);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body.buffer;
}

async function multipartFile(request: Request): Promise<File> {
	const contentType = request.headers.get("content-type");
	if (!contentType?.toLowerCase().startsWith("multipart/form-data;")) {
		throw new ApiError(
			400,
			"INVALID_REQUEST",
			'Content-Type must be multipart/form-data with a "file" field.',
		);
	}

	const body = await readBoundedBody(request);
	let formData: FormData;
	try {
		formData = await new Response(body, {
			headers: { "Content-Type": contentType },
		}).formData();
	} catch {
		throw new ApiError(
			400,
			"INVALID_REQUEST",
			"The multipart body is invalid.",
		);
	}

	const file = formData.get("file");
	if (!(file instanceof File)) {
		throw new ApiError(
			400,
			"INVALID_REQUEST",
			'A multipart file field named "file" is required.',
		);
	}
	return file;
}

export async function readApiFile(request: Request): Promise<File> {
	enforceDeclaredSize(request);
	enforceRateLimit(request);
	return multipartFile(request);
}

export function apiErrorResponse(error: unknown): Response {
	if (error instanceof ApiError) {
		return errorResponse(error.status, error.code, error.message);
	}
	if (error instanceof CoreError) {
		return errorResponse(422, error.code, error.message);
	}
	console.error("Unhandled API error", error);
	return errorResponse(500, "INTERNAL_ERROR", "An unexpected error occurred.");
}
