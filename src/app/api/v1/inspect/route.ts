import { inspect, MetadataReportSchema } from "@maralys/core";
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
		const bytes = new Uint8Array(await file.arrayBuffer());
		const report = MetadataReportSchema.parse(
			await inspect(bytes, { filename: file.name }),
		);
		return Response.json(report, { status: 200, headers: corsHeaders() });
	} catch (error) {
		return apiErrorResponse(error);
	}
}
