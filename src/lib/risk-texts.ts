import type { useTranslations } from "next-intl";

export type WorkspaceTranslations = ReturnType<
	typeof useTranslations<"Workspace">
>;

const RISK_CODES = new Set([
	"GPS_EXACT_LOCATION",
	"DEVICE_SERIAL",
	"DEVICE_MODEL",
	"AUTHOR_IDENTITY",
	"ACCOUNT_NAME",
	"ORG_IDENTITY",
	"EDITOR_IDENTITY",
	"COMMENT_AUTHOR",
	"TRACKED_CHANGE_AUTHOR",
	"DESCRIPTIVE_METADATA",
	"TIMESTAMP",
	"SOFTWARE",
	"EMBEDDED_THUMBNAIL",
	"RAW_PROFILE_EXIF",
	"XMP_METADATA",
	"REVISION",
	"EDITING_TIME",
	"TEMPLATE",
	"CUSTOM_PROPERTY",
	"SESSION_FINGERPRINT",
	"EMBEDDED_IMAGE_METADATA",
]);

export function riskText(
	t: WorkspaceTranslations,
	code: string,
	params?: Record<string, string>,
): string {
	if (!RISK_CODES.has(code)) return t("riskFallback");

	const byteLength = params?.byteLength;
	return t(`risk.${code}`, {
		latitude: params?.latitude ?? t("unknown"),
		longitude: params?.longitude ?? t("unknown"),
		byteLength: byteLength
			? t("byteCount", { count: Number(byteLength) })
			: t("unknownSize"),
	});
}
