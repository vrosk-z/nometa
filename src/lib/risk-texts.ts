export type RiskParams = Record<string, string> | undefined;

type RiskText = (params: RiskParams) => string;

function value(params: RiskParams, key: string, fallback: string): string {
	return params?.[key] ?? fallback;
}

export const RISK_TEXTS: Record<string, RiskText> = {
	GPS_EXACT_LOCATION: (params) =>
		`Contains exact coordinates (${value(params, "latitude", "unknown")}, ${value(params, "longitude", "unknown")}) — a recipient can map the point where this was taken.`,
	DEVICE_SERIAL: () =>
		"Contains a unique device serial number that can link this file to the device that created it.",
	DEVICE_MODEL: () =>
		"Names the device model used to create the file, which can help fingerprint its source.",
	AUTHOR_IDENTITY: () =>
		"Names an author or creator, which can identify the person behind this file.",
	ACCOUNT_NAME: () =>
		"Contains an account name from the computer where this document was edited.",
	ORG_IDENTITY: () =>
		"Names an organization or manager associated with the document.",
	EDITOR_IDENTITY: () => "Identifies a person who edited this document.",
	COMMENT_AUTHOR: () => "Identifies the person who wrote a document comment.",
	TRACKED_CHANGE_AUTHOR: () =>
		"Identifies the editor behind a tracked change in the document.",
	DESCRIPTIVE_METADATA: () =>
		"Contains descriptive text that may reveal context not visible in the file itself.",
	TIMESTAMP: () =>
		"Records when the file was created or edited, which can reveal a private timeline.",
	SOFTWARE: () =>
		"Names the software used to create or edit the file, adding a source fingerprint.",
	EMBEDDED_THUMBNAIL: (params) =>
		`Contains a hidden ${value(params, "byteLength", "unknown-size")} byte preview that may show an earlier or uncropped image.`,
	RAW_PROFILE_EXIF: () =>
		"Contains a raw EXIF profile that can carry location, device, and author details.",
	XMP_METADATA: () =>
		"Contains an XMP packet that can hold author, history, and descriptive information.",
	REVISION: () =>
		"Shows the document revision count and can reveal part of its editing history.",
	EDITING_TIME: () =>
		"Records total editing time, revealing information about the document's work history.",
	TEMPLATE: () =>
		"Names the template used for the document and may reveal its source or organization.",
	CUSTOM_PROPERTY: () =>
		"Contains a custom document property that may carry internal or identifying data.",
	SESSION_FINGERPRINT: () =>
		"Contains an editing-session identifier that can link changes made in the same session.",
	EMBEDDED_IMAGE_METADATA: () =>
		"An image inside the document contains metadata that this version cannot remove.",
};

export function riskText(
	code: string,
	params?: Record<string, string>,
): string {
	return (
		RISK_TEXTS[code]?.(params) ??
		"This metadata may reveal information beyond the visible contents of the file."
	);
}
