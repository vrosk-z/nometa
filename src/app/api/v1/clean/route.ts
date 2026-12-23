import { CleanReceiptSchema, clean } from "@nometa/core";
import {
	apiErrorResponse,
	attachmentContentDisposition,
	corsHeaders,
	methodNotAllowedResponse,
	optionsResponse,
	readApiFile,
} from "../_shared";

export const runtime = "nodejs";

export function GET(): Response {
	return methodNotAllowedResponse();
}

export function OPTIONS(): Response {
	return optionsResponse();
}

export async function POST(request: Request): Promise<Response> {
	try {
		const file = await readApiFile(request);
		const input = new Uint8Array(await file.arrayBuffer());
		const result = await clean(input);
		const receipt = CleanReceiptSchema.parse(result.receipt);
		const output = new Uint8Array(result.bytes).buffer;

		return new Response(output, {
			status: 200,
			headers: corsHeaders({
				// Never echo the client-declared MIME type: a polyglot uploaded as
				// text/html must not be served back as renderable HTML on this origin.
				"Content-Type": "application/octet-stream",
				"Content-Disposition": attachmentContentDisposition(file.name),
				"X-NoMeta-Removed-Count": String(receipt.removed.length),
				"X-NoMeta-Verified": String(receipt.verified),
			}),
		});
	} catch (error) {
		return apiErrorResponse(error);
	}
}
