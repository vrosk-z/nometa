import { CoreError } from "@maralys/core";

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;

const CORS_HEADERS = {
	"Access-Control-Allow-Headers": "Content-Type",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Expose-Headers":
		"X-Maralys-Verified, X-Maralys-Removed-Count",
};

const FILE_TOO_LARGE_MESSAGE =
	"Files must be 4 MB or smaller on the hosted API. Self-host to remove this limit.";

const rateWindows = new Map<string, number[]>();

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
	const headers = new Headers(CORS_HEADERS);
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

function requestIp(request: Request): string {
	const forwarded = request.headers.get("x-forwarded-for")?.split(",", 1)[0];
	return forwarded?.trim() || request.headers.get("x-real-ip") || "unknown";
}

function enforceRateLimit(request: Request): void {
	const now = Date.now();
	const cutoff = now - RATE_WINDOW_MS;
	const ip = requestIp(request);
	const active = (rateWindows.get(ip) ?? []).filter(
		(timestamp) => timestamp > cutoff,
	);

	if (active.length >= RATE_LIMIT) {
		rateWindows.set(ip, active);
		throw new ApiError(
			429,
			"RATE_LIMITED",
			"Too many requests. Try again in a minute.",
		);
	}

	active.push(now);
	rateWindows.set(ip, active);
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
			await reader.cancel();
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
	return errorResponse(500, "INTERNAL_ERROR", "An unexpected error occurred.");
}
