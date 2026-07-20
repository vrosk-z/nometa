import { CleanReceiptSchema, clean } from "@maralys/core";
import {
	apiErrorResponse,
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
				"Content-Type": file.type || "application/octet-stream",
				"X-Maralys-Removed-Count": String(receipt.removed.length),
				"X-Maralys-Verified": String(receipt.verified),
			}),
		});
	} catch (error) {
		return apiErrorResponse(error);
	}
}
