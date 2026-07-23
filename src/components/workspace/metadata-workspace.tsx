"use client";

import type {
	Category,
	CleanReceipt,
	EditableKey,
	Entry,
	FieldEdit,
	Format,
	MetadataReport,
	RawTag,
	Severity,
} from "@maralys/core";
import {
	AlertCircle,
	Check,
	ChevronDown,
	Download,
	FileScan,
	FileUp,
	LoaderCircle,
	ShieldCheck,
	Trash2,
	UploadCloud,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatGpsCoordinates, GpsMap } from "@/components/workspace/gps-map";
import { riskText, type WorkspaceTranslations } from "@/lib/risk-texts";
import { WorkerPool, WorkerTaskError } from "@/lib/worker/pool";

const CATEGORY_ORDER: Category[] = [
	"privacy",
	"rendering",
	"provenance",
	"unknown",
];

type FileStatus =
	| "queued"
	| "reading"
	| "inspected"
	| "editing"
	| "saving"
	| "edited"
	| "cleaning"
	| "cleaned"
	| "error";

type FieldErrors = Partial<Record<EditableKey, string>>;

type FileItem = {
	id: string;
	file: File;
	status: FileStatus;
	report?: MetadataReport;
	receipt?: CleanReceipt;
	outputBytes?: Uint8Array;
	fieldErrors?: FieldErrors;
	error?: { code: string; message: string };
	expanded: boolean;
};

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024)
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function cleanedName(name: string): string {
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return `${name}.cleaned`;
	return `${name.slice(0, dot)}.cleaned${name.slice(dot)}`;
}

const EDITABLE_FIELDS: Record<"image" | "document", EditableKey[]> = {
	image: [
		"author.name",
		"author.copyright",
		"description",
		"timestamp.original",
		"timestamp.modified",
		"gps.position",
	],
	document: [
		"author.name",
		"title",
		"subject",
		"keywords",
		"description",
		"timestamp.original",
		"timestamp.modified",
	],
};

function editableFields(format: Format): EditableKey[] {
	return format === "jpeg" || format === "png" || format === "webp"
		? EDITABLE_FIELDS.image
		: EDITABLE_FIELDS.document;
}

const ALL_EDITABLE_KEYS: EditableKey[] = [
	...new Set([...EDITABLE_FIELDS.image, ...EDITABLE_FIELDS.document]),
];

function fieldValue(report: MetadataReport, key: EditableKey): string {
	const entry = report.entries.find((candidate) => candidate.key === key);
	if (!entry) return "";
	if (key === "gps.position" && entry.risk?.params) {
		const latitude = entry.risk.params.latitude;
		const longitude = entry.risk.params.longitude;
		if (latitude && longitude) return `${latitude}, ${longitude}`;
	}
	return entry.value;
}

const ERROR_CODES = new Set([
	"UNSUPPORTED_FORMAT",
	"FILE_TOO_LARGE",
	"BATCH_TOO_LARGE",
	"CANCELLED",
	"ENCRYPTED",
	"ZIP_BOMB",
	"INVALID_STRUCTURE",
	"NO_SOI",
	"MALFORMED_INPUT",
	"UNEXPECTED_EOF",
	"TRUNCATED_SEGMENT",
	"INVALID_SEGMENT_LENGTH",
	"PROCESSING_ERROR",
]);

function friendlyError(t: WorkspaceTranslations, code: string): string {
	return ERROR_CODES.has(code) ? t(`errors.${code}`) : t("errors.unknown");
}

const ENTRY_LABEL_KEYS: Record<string, string> = {
	creator: "creator",
	lastModifiedBy: "lastModifiedBy",
	title: "title",
	subject: "subject",
	keywords: "keywords",
	description: "description",
	revision: "revision",
	created: "created",
	modified: "modified",
	lastPrinted: "lastPrinted",
	company: "company",
	manager: "manager",
	application: "application",
	appVersion: "appVersion",
	totalTime: "totalTime",
	template: "template",
	custom: "custom",
	"comment.author": "commentAuthor",
	"comment.text": "commentText",
	person: "person",
	rsid: "rsid",
	"trackedChange.author": "trackedChangeAuthor",
	"media.exif": "mediaExif",
	"device.make": "deviceMake",
	"device.model": "deviceModel",
	"device.lens": "deviceLens",
	software: "software",
	"author.name": "authorName",
	"author.copyright": "authorCopyright",
	"timestamp.original": "timestampOriginal",
	"timestamp.digitized": "timestampDigitized",
	"timestamp.modified": "timestampModified",
	"timestamp.created": "timestampCreation",
	"timestamp.creation": "timestampCreation",
	"timestamp.modification": "timestampModification",
	"location.city": "locationCity",
	"gps.position": "gpsPosition",
	"device.serial": "deviceSerial",
	"thumbnail.embedded": "thumbnailEmbedded",
	orientation: "orientation",
	icc: "icc",
	c2pa: "c2pa",
	comment: "comment",
	"segment.unknown": "segmentUnknown",
	xmp: "xmp",
	signature: "signature",
	"rawprofile.exif": "rawprofileExif",
};

function entryLabel(t: WorkspaceTranslations, entry: Entry): string {
	if (entry.key === "custom") {
		const name = entry.label.match(/^Custom property \((.+)\)$/)?.[1];
		return name
			? t("entryLabels.customNamed", { name })
			: t("entryLabels.custom");
	}
	if (entry.key === "trackedChange.author") {
		const part = entry.label.match(/^Tracked-change author \((.+)\)$/)?.[1];
		return part
			? t("entryLabels.trackedChangeAuthorNamed", { part })
			: t("entryLabels.trackedChangeAuthor");
	}
	if (entry.key === "media.exif") {
		const name = entry.label.match(/^Embedded image metadata \((.+)\)$/)?.[1];
		return name
			? t("entryLabels.mediaExifNamed", { name })
			: t("entryLabels.mediaExif");
	}
	const key = ENTRY_LABEL_KEYS[entry.key];
	return key ? t(`entryLabels.${key}`) : entry.label;
}

function warningText(t: WorkspaceTranslations, warning: string): string {
	if (warning.startsWith("VERIFY_LEFTOVER:")) {
		return t("receipt.warnings.VERIFY_LEFTOVER", {
			key: warning.slice("VERIFY_LEFTOVER:".length),
		});
	}
	const knownWarnings = new Set([
		"COMMENTS_PRESENT",
		"TRACKED_CHANGES_PRESENT",
		"EMBEDDED_IMAGES_NOT_CLEANED",
		"SIGNATURES_INVALIDATED",
		"EMBEDDED_IMAGES_NOT_PROCESSED",
		"C2PA_KEPT",
		"TIMESTAMPS_NOT_PRESERVED_IN_V1",
	]);
	return knownWarnings.has(warning)
		? t(`receipt.warnings.${warning}`)
		: warning;
}

type SeverityLevel = Severity | "neutral";

const SEVERITY_LEVELS: SeverityLevel[] = ["high", "medium", "low", "neutral"];

function severityClasses(severity: SeverityLevel): string {
	if (severity === "high") return "border-danger/35 bg-danger/10 text-danger";
	if (severity === "medium")
		return "border-warning/35 bg-warning/10 text-warning";
	if (severity === "low") return "border-success/35 bg-success/10 text-success";
	return "border-line-strong bg-surface-2 text-muted";
}

function SeverityDot({ severity }: { severity: SeverityLevel }) {
	const color =
		severity === "high"
			? "bg-danger"
			: severity === "medium"
				? "bg-warning"
				: severity === "low"
					? "bg-success"
					: "bg-muted";
	return (
		<span
			className={`inline-block size-2 rounded-full ${color}`}
			aria-hidden="true"
		/>
	);
}

function neutralEntryCount(report: MetadataReport): number {
	return report.entries.filter((entry) => !entry.risk).length;
}

function RiskSummary({ report }: { report: MetadataReport }) {
	const t = useTranslations("Workspace");
	const counts: Record<SeverityLevel, number> = {
		high: report.riskSummary.high,
		medium: report.riskSummary.medium,
		low: report.riskSummary.low,
		neutral: neutralEntryCount(report),
	};
	return (
		<div className="flex flex-wrap items-center gap-3 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
			{SEVERITY_LEVELS.map((severity) => (
				<span className="inline-flex items-center gap-1.5" key={severity}>
					<SeverityDot severity={severity} />
					{counts[severity]} {t(`severity.${severity}`)}
				</span>
			))}
		</div>
	);
}

function SeverityLegend() {
	const t = useTranslations("Workspace");
	return (
		<ul
			aria-label={t("severity.legend")}
			className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-compact border border-line bg-surface px-3 py-2.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted"
		>
			{SEVERITY_LEVELS.map((severity) => (
				<li className="inline-flex items-center gap-1.5" key={severity}>
					<SeverityDot severity={severity} />
					{t(`severity.${severity}`)}
				</li>
			))}
		</ul>
	);
}

function RawTagsView({ allTags }: { allTags: RawTag[] | undefined }) {
	const t = useTranslations("Workspace");
	if (!allTags || allTags.length === 0) {
		return (
			<div className="rounded-compact border border-line bg-surface-2 px-4 py-3 text-sm text-muted">
				{t("report.noRawTags")}
			</div>
		);
	}
	const groups = Map.groupBy(allTags, (tag) => tag.group);
	return (
		<div className="space-y-4">
			{Array.from(groups, ([group, tags]) => (
				<section key={group}>
					<h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
						{group}
					</h3>
					<dl className="mt-2 divide-y divide-line overflow-hidden rounded-compact border border-line bg-surface-2 font-mono text-xs">
						{tags.map((tag) => (
							<div
								className="grid gap-1 px-3 py-2 sm:grid-cols-[minmax(10rem,0.36fr)_minmax(0,1fr)] sm:gap-4"
								key={`${tag.key}-${tag.value}`}
							>
								<dt className="break-words text-muted">{tag.label}</dt>
								<dd className="break-all text-text">{tag.value}</dd>
							</div>
						))}
					</dl>
				</section>
			))}
		</div>
	);
}

function ReportView({ report }: { report: MetadataReport }) {
	const t = useTranslations("Workspace");
	const [tab, setTab] = useState<"overview" | "allFields">("overview");
	return (
		<div className="border-line border-t px-4 pb-5 pt-4 sm:px-5">
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
					{t("report.title")}
				</p>
				<p className="font-mono text-[10px] text-muted">
					{t("report.scanned", { bytes: formatBytes(report.byteLength) })}
				</p>
			</div>
			<div
				className="mb-4 inline-flex rounded-control border border-line bg-surface-2 p-0.5"
				role="tablist"
			>
				{(["overview", "allFields"] as const).map((value) => (
					<button
						aria-selected={tab === value}
						className={`rounded-small px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.08em] transition-colors ${tab === value ? "bg-bg text-text shadow-sm" : "text-muted hover:text-text"}`}
						key={value}
						onClick={() => setTab(value)}
						role="tab"
						type="button"
					>
						{t(
							`report.${value === "overview" ? "tabOverview" : "tabAllFields"}`,
						)}
					</button>
				))}
			</div>
			{tab === "allFields" ? (
				<RawTagsView allTags={report.allTags} />
			) : report.entries.length === 0 ? (
				<div className="rounded-compact border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">
					{t("report.empty")}
				</div>
			) : (
				<div className="space-y-5">
					<SeverityLegend />
					{CATEGORY_ORDER.map((category) => {
						const entries = report.entries.filter(
							(entry) => entry.category === category,
						);
						if (entries.length === 0) return null;
						return (
							<section
								key={category}
								aria-labelledby={`${category}-${report.format}`}
							>
								<h3
									id={`${category}-${report.format}`}
									className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted"
								>
									{t(`categories.${category}`)}
								</h3>
								<div className="mt-2 divide-y divide-line rounded-compact border border-line bg-bg">
									{entries.map((entry) => (
										<EntryRow entry={entry} key={entry.id} />
									))}
								</div>
							</section>
						);
					})}
				</div>
			)}
		</div>
	);
}

function gpsCoordinates(entry: Entry): [number, number] | null {
	if (entry.key !== "gps.position" || !entry.risk?.params) return null;
	const latitude = Number(entry.risk.params.latitude);
	const longitude = Number(entry.risk.params.longitude);
	if (
		!Number.isFinite(latitude) ||
		!Number.isFinite(longitude) ||
		latitude < -90 ||
		latitude > 90 ||
		longitude < -180 ||
		longitude > 180
	) {
		return null;
	}
	return [latitude, longitude];
}

function EntryRow({ entry }: { entry: Entry }) {
	const t = useTranslations("Workspace");
	const severity = entry.risk?.severity ?? "neutral";
	const coordinates = gpsCoordinates(entry);
	return (
		<div className="px-3.5 py-3 sm:px-4">
			<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
				<div className="min-w-0">
					<p className="text-sm font-medium text-text">
						{entryLabel(t, entry)}
					</p>
					<p className="mt-1 break-words text-sm leading-6 text-muted">
						{coordinates
							? formatGpsCoordinates(coordinates[0], coordinates[1])
							: entry.value}
					</p>
					{coordinates ? (
						<GpsMap latitude={coordinates[0]} longitude={coordinates[1]} />
					) : null}
				</div>
				<span
					className={`inline-flex shrink-0 items-center gap-1.5 rounded-pill border px-2 py-1 font-mono text-[9px] uppercase tracking-[0.08em] ${severityClasses(severity)}`}
				>
					<SeverityDot severity={severity} />
					{t(`severity.${severity}`)}
				</span>
			</div>
			{entry.risk ? (
				<p className="mt-2 max-w-3xl text-xs leading-5 text-muted">
					{riskText(t, entry.risk.code, entry.risk.params)}
				</p>
			) : null}
		</div>
	);
}

function DiffEntry({
	entry,
	state,
}: {
	entry: Entry;
	state: "removed" | "retained";
}) {
	const t = useTranslations("Workspace");
	const severity: SeverityLevel =
		entry.category === "privacy"
			? (entry.risk?.severity ?? "neutral")
			: "neutral";
	const retainReason = "retainReason" in entry ? entry.retainReason : undefined;
	return (
		<li
			className={`flex items-center gap-2 rounded-small border px-2.5 py-2 text-xs ${
				state === "removed"
					? "border-danger/20 bg-danger/10 text-danger line-through"
					: "border-success/20 bg-success/10 text-success"
			}`}
		>
			<SeverityDot severity={severity} />
			<span className="min-w-0 flex-1 truncate">
				{entryLabel(t, entry)}
				{retainReason === "user-edit" ? `: ${entry.value}` : ""}
			</span>
			{retainReason === "user-edit" ? (
				<span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.08em]">
					{t("receipt.userEdit")}
				</span>
			) : null}
		</li>
	);
}

function ReceiptView({
	receipt,
	report,
	mode = "clean",
}: {
	receipt: CleanReceipt;
	report: MetadataReport;
	mode?: "clean" | "edit";
}) {
	const t = useTranslations("Workspace");
	const writtenCount = receipt.retained.filter(
		(entry) => entry.retainReason === "user-edit",
	).length;
	return (
		<div className="border-line border-t px-4 pb-5 pt-4 sm:px-5">
			<div
				className={`flex items-start gap-3 rounded-compact border px-4 py-3 ${receipt.verified ? "border-success/35 bg-success/10" : "border-warning/35 bg-warning/10"}`}
			>
				{receipt.verified ? (
					<ShieldCheck
						className="mt-0.5 size-4 shrink-0 text-success"
						aria-hidden="true"
					/>
				) : (
					<AlertCircle
						className="mt-0.5 size-4 shrink-0 text-warning"
						aria-hidden="true"
					/>
				)}
				<div>
					<p
						className={`text-sm font-medium ${receipt.verified ? "text-success" : "text-warning"}`}
					>
						{receipt.verified
							? t(
									mode === "edit"
										? "receipt.editedVerified"
										: "receipt.verified",
								)
							: t("receipt.unverified")}
					</p>
					<p className="mt-1 text-xs leading-5 text-muted">
						{mode === "edit"
							? t("receipt.editSummary", {
									written: writtenCount,
									removed: receipt.removed.length,
								})
							: t("receipt.summary", { count: receipt.removed.length })}
					</p>
				</div>
			</div>
			<div className="mt-4 grid gap-3 sm:grid-cols-2" data-receipt-diff="true">
				<div className="rounded-compact border border-line bg-bg p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
							{t("receipt.before")}
						</h3>
						<span className="font-mono text-[9px] text-muted">
							{t("receipt.fields", { count: report.entries.length })}
						</span>
					</div>
					{report.entries.length > 0 ? (
						<ul className="mt-2 space-y-1.5">
							{report.entries.map((entry) => (
								<DiffEntry
									entry={entry}
									key={entry.id}
									state={
										receipt.removed.some((removed) => removed.id === entry.id)
											? "removed"
											: "retained"
									}
								/>
							))}
						</ul>
					) : (
						<p className="mt-2 text-xs text-muted">{t("receipt.noFields")}</p>
					)}
				</div>
				<div className="rounded-compact border border-line bg-bg p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
							{t("receipt.after")}
						</h3>
						<span className="font-mono text-[9px] text-muted">
							{t("receipt.fields", { count: receipt.retained.length })}
						</span>
					</div>
					{receipt.retained.length > 0 ? (
						<ul className="mt-2 space-y-1.5">
							{receipt.retained.map((entry) => (
								<DiffEntry entry={entry} key={entry.id} state="retained" />
							))}
						</ul>
					) : (
						<p className="mt-2 rounded-small border border-success/20 bg-success/10 px-2.5 py-2 text-xs text-success">
							{t("receipt.noneRemain")}
						</p>
					)}
				</div>
			</div>
			{receipt.warnings.length > 0 ? (
				<div className="mt-4 rounded-compact border border-warning/30 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
					<strong>{t("receipt.notices")}</strong>{" "}
					{receipt.warnings
						.map((warning) => warningText(t, warning))
						.join("; ")}
				</div>
			) : null}
		</div>
	);
}

function EditPanel({
	item,
	onSave,
	onCancel,
}: {
	item: FileItem & { report: MetadataReport };
	onSave: (fields: FieldEdit[]) => void;
	onCancel: () => void;
}) {
	const t = useTranslations("Workspace");
	const fields = editableFields(item.report.format);
	// Privacy-safe default: fields start empty so a plain save can never
	// re-embed the original data. The original is only shown as a
	// placeholder/hint, and only written back if the user re-enters it.
	const [values, setValues] = useState<Record<EditableKey, string>>(
		() =>
			Object.fromEntries(ALL_EDITABLE_KEYS.map((key) => [key, ""])) as Record<
				EditableKey,
				string
			>,
	);
	const isSaving = item.status === "saving";

	return (
		<form
			className="border-line border-t bg-surface-2/40 px-4 pb-5 pt-4 sm:px-5"
			data-edit-panel="true"
			onSubmit={(event) => {
				event.preventDefault();
				onSave(
					fields.flatMap((key) => {
						const value = values[key].trim();
						return value ? [{ key, value }] : [];
					}),
				);
			}}
		>
			<div className="mb-4 flex flex-wrap items-start justify-between gap-3">
				<div>
					<p className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
						{t("editor.editMode")}
					</p>
					<p className="mt-1 text-xs leading-5 text-muted">
						{t("editor.optionalHint")}
					</p>
				</div>
			</div>
			<div className="grid gap-4 sm:grid-cols-2">
				{fields.map((key) => {
					const error = item.fieldErrors?.[key];
					const original = fieldValue(item.report, key);
					const formatHint =
						key === "gps.position"
							? t("editor.gpsHint")
							: key.startsWith("timestamp.")
								? t("editor.dateHint")
								: null;
					const inputId = `edit-${item.id}-${key}`;
					return (
						<div className="block" key={key}>
							{/* min-h keeps inputs of one grid row aligned whether or not
							    the label row carries a Keep button */}
							<div className="flex min-h-5 items-center justify-between gap-2">
								<label
									className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted"
									htmlFor={inputId}
								>
									{t(`editor.fieldLabels.${key}`)}
								</label>
								{original ? (
									<button
										className="rounded-small border border-line-strong bg-surface-2 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.06em] text-muted hover:bg-surface-hover hover:text-text"
										type="button"
										disabled={isSaving}
										aria-label={t("editor.keepOriginal")}
										onClick={() =>
											setValues((current) => ({
												...current,
												[key]: original,
											}))
										}
									>
										{t("editor.keep")}
									</button>
								) : null}
							</div>
							<input
								id={inputId}
								className={`mt-2 w-full rounded-control border bg-bg px-3 py-2.5 text-sm text-text outline-none placeholder:text-faint focus:border-accent focus:ring-3 focus:ring-accent/20 ${error ? "border-danger" : "border-line-strong"}`}
								type="text"
								value={values[key]}
								placeholder={original || undefined}
								disabled={isSaving}
								aria-invalid={Boolean(error)}
								onChange={(event) =>
									setValues((current) => ({
										...current,
										[key]: event.target.value,
									}))
								}
							/>
							<div className="mt-1.5 space-y-1">
								{original ? (
									<p className="text-xs leading-5 text-muted">
										{t("editor.originalHint", { value: original })}
									</p>
								) : null}
								{error ? (
									<p className="text-xs leading-5 text-danger" role="alert">
										{error}
									</p>
								) : formatHint ? (
									<p className="text-xs leading-5 text-muted">{formatHint}</p>
								) : null}
							</div>
						</div>
					);
				})}
			</div>
			<div className="mt-5 flex flex-wrap items-center gap-2">
				<button
					className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover disabled:cursor-wait disabled:opacity-70"
					type="submit"
					disabled={isSaving}
				>
					{isSaving ? (
						<LoaderCircle
							className="size-3.5 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					) : null}
					{t(isSaving ? "editor.saving" : "editor.saveEdits")}
				</button>
				<button
					className="rounded-control border border-line-strong bg-surface-2 px-3 py-2 text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
					type="button"
					disabled={isSaving}
					onClick={onCancel}
				>
					{t("editor.cancel")}
				</button>
			</div>
		</form>
	);
}

function FileCard({
	item,
	onToggle,
	onClean,
	onEdit,
	onSaveEdit,
	onCancelEdit,
	onRemove,
	onDownload,
}: {
	item: FileItem;
	onToggle: () => void;
	onClean: () => void;
	onEdit: () => void;
	onSaveEdit: (fields: FieldEdit[]) => void;
	onCancelEdit: () => void;
	onRemove: () => void;
	onDownload: () => void;
}) {
	const t = useTranslations("Workspace");
	const isWorking =
		item.status === "queued" ||
		item.status === "reading" ||
		item.status === "cleaning" ||
		item.status === "saving";
	return (
		<article
			className="overflow-hidden rounded-card border border-line-strong bg-surface"
			data-file-card="true"
		>
			<div className="flex flex-wrap items-start justify-between gap-4 px-4 py-4 sm:px-5">
				<div className="flex min-w-0 items-start gap-3">
					<div className="flex size-10 shrink-0 items-center justify-center rounded-control border border-line bg-surface-2 text-accent">
						<FileScan className="size-4" aria-hidden="true" />
					</div>
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<h2
								className="max-w-[min(60vw,28rem)] truncate text-sm font-medium text-text"
								title={item.file.name}
							>
								{item.file.name}
							</h2>
							{item.report ? (
								<span className="rounded-pill border border-line-strong bg-surface-2 px-2 py-1 font-mono text-[9px] uppercase tracking-[0.08em] text-muted">
									{t(`formatBadges.${item.report.format}`)}
								</span>
							) : null}
						</div>
						<div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
							<span>{formatBytes(item.file.size)}</span>
							<span
								className="inline-flex items-center gap-1.5"
								data-file-status={item.status}
							>
								{isWorking ? (
									<LoaderCircle
										className="size-3 animate-spin motion-reduce:animate-none"
										aria-hidden="true"
									/>
								) : item.status === "cleaned" ? (
									<Check className="size-3 text-success" aria-hidden="true" />
								) : item.status === "error" ? (
									<AlertCircle
										className="size-3 text-danger"
										aria-hidden="true"
									/>
								) : null}
								{t(`statuses.${item.status}`)}
							</span>
						</div>
						{item.report ? (
							<div className="mt-3">
								<RiskSummary report={item.report} />
							</div>
						) : null}
					</div>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{item.report && item.status === "inspected" ? (
						<>
							<button
								className="rounded-control border border-line-strong bg-surface-2 px-3 py-2 text-xs font-medium text-text hover:bg-surface-hover"
								type="button"
								onClick={onEdit}
							>
								{t("editor.edit")}
							</button>
							<button
								className="rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover"
								type="button"
								onClick={onClean}
							>
								{t("buttons.clean")}
							</button>
						</>
					) : null}
					{(item.status === "cleaned" || item.status === "edited") &&
					item.outputBytes ? (
						<button
							className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover"
							type="button"
							onClick={onDownload}
						>
							<Download className="size-3.5" aria-hidden="true" />
							{t("buttons.download")}
						</button>
					) : null}
					{item.report ? (
						<button
							className="inline-flex size-9 items-center justify-center rounded-control border border-line-strong bg-surface-2 text-muted hover:bg-surface-hover hover:text-text"
							type="button"
							onClick={onToggle}
							aria-expanded={item.expanded}
							aria-label={t(
								item.expanded ? "buttons.hideReport" : "buttons.showReport",
								{ file: item.file.name },
							)}
						>
							<ChevronDown
								className={`size-4 transition-transform motion-reduce:transition-none ${item.expanded ? "rotate-180" : ""}`}
								aria-hidden="true"
							/>
						</button>
					) : null}
					<button
						className="inline-flex size-9 items-center justify-center rounded-control border border-line-strong bg-surface-2 text-muted hover:bg-surface-hover hover:text-danger"
						type="button"
						onClick={onRemove}
						aria-label={t("buttons.remove", { file: item.file.name })}
					>
						<Trash2 className="size-4" aria-hidden="true" />
					</button>
				</div>
			</div>
			{item.error ? (
				<div className="mx-4 mb-4 flex items-start gap-2 rounded-compact border border-danger/30 bg-danger/10 px-3 py-2 text-xs leading-5 text-danger sm:mx-5">
					<AlertCircle
						className="mt-0.5 size-3.5 shrink-0"
						aria-hidden="true"
					/>
					{item.error.code === "EDIT_UNSUPPORTED"
						? t("editor.unsupported")
						: friendlyError(t, item.error.code)}
				</div>
			) : null}
			{item.report ? (
				<div
					className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${item.expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
					inert={!item.expanded}
				>
					<div className="min-h-0 overflow-hidden">
						<ReportView report={item.report} />
					</div>
				</div>
			) : null}
			{(item.status === "editing" || item.status === "saving") &&
			item.report ? (
				<EditPanel
					item={item as FileItem & { report: MetadataReport }}
					onSave={(fields) => onSaveEdit(fields)}
					onCancel={onCancelEdit}
				/>
			) : null}
			{item.receipt && item.report ? (
				<ReceiptView
					receipt={item.receipt}
					report={item.report}
					mode={item.status === "edited" ? "edit" : "clean"}
				/>
			) : null}
		</article>
	);
}

export function MetadataWorkspace() {
	const t = useTranslations("Workspace");
	const [items, setItems] = useState<FileItem[]>([]);
	const [notice, setNotice] = useState<string | null>(null);
	const [dragging, setDragging] = useState(false);
	const [announcement, setAnnouncement] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const poolRef = useRef<WorkerPool | null>(null);
	const idRef = useRef(0);

	const pool = useMemo(() => {
		const value = new WorkerPool();
		poolRef.current = value;
		return value;
	}, []);

	useEffect(() => () => pool.terminate(), [pool]);

	const updateItem = useCallback(
		(id: string, update: Partial<FileItem>) => {
			setItems((current) =>
				current.map((item) => (item.id === id ? { ...item, ...update } : item)),
			);
			if (update.status) {
				setItems((current) => {
					const item = current.find((i) => i.id === id);
					if (item)
						setAnnouncement(
							`${item.file.name}: ${t(`statuses.${update.status as FileStatus}`)}`,
						);
					return current;
				});
			}
		},
		[t],
	);

	const processFile = useCallback(
		(item: FileItem) => {
			if (item.file.size > 256 * 1024 * 1024) {
				updateItem(item.id, {
					status: "error",
					error: {
						code: "FILE_TOO_LARGE",
						message: t("errors.FILE_TOO_LARGE"),
					},
				});
				return;
			}
			pool
				.inspect(item.file, item.id, () =>
					updateItem(item.id, { status: "reading" }),
				)
				.then((report) =>
					updateItem(item.id, { status: "inspected", report, expanded: true }),
				)
				.catch((error: unknown) => {
					if (error instanceof WorkerTaskError)
						updateItem(item.id, {
							status: "error",
							error: { code: error.code, message: error.message },
						});
					else
						updateItem(item.id, {
							status: "error",
							error: {
								code: "PROCESSING_ERROR",
								message: t("errors.PROCESSING_ERROR"),
							},
						});
				});
		},
		[pool, t, updateItem],
	);

	const addFiles = useCallback(
		(fileList: FileList | File[]) => {
			const files = Array.from(fileList);
			if (files.length === 0) return;
			const newItems = files.map((file) => {
				idRef.current += 1;
				return {
					id: `file-${idRef.current}`,
					file,
					status: "queued" as const,
					expanded: false,
				};
			});
			setItems((current) => [...current, ...newItems]);
			for (const item of newItems) processFile(item);
		},
		[processFile],
	);

	const removeFile = useCallback(
		(id: string) => {
			pool.remove(id);
			setItems((current) => current.filter((item) => item.id !== id));
		},
		[pool],
	);

	const cleanFile = useCallback(
		(id: string) => {
			const item = items.find((candidate) => candidate.id === id);
			if (!item?.report || item.status !== "inspected") return;
			updateItem(id, { status: "cleaning" });
			pool
				.clean(item.file, id)
				.then((result) =>
					// Collapse the report so the receipt is what the user sees;
					// it stays reachable through the show-report toggle.
					updateItem(id, {
						status: "cleaned",
						outputBytes: result.bytes,
						receipt: result.receipt,
						expanded: false,
					}),
				)
				.catch((error: unknown) => {
					if (error instanceof WorkerTaskError)
						updateItem(id, {
							status: "error",
							error: { code: error.code, message: error.message },
						});
					else
						updateItem(id, {
							status: "error",
							error: {
								code: "PROCESSING_ERROR",
								message: t("errors.clean"),
							},
						});
				});
		},
		[items, pool, t, updateItem],
	);

	const startEdit = useCallback(
		(id: string) => {
			const item = items.find((candidate) => candidate.id === id);
			if (!item?.report || item.status !== "inspected") return;
			updateItem(id, {
				status: "editing",
				expanded: true,
				fieldErrors: undefined,
				error: undefined,
			});
		},
		[items, updateItem],
	);

	const cancelEdit = useCallback(
		(id: string) => {
			const item = items.find((candidate) => candidate.id === id);
			if (item?.status === "editing")
				updateItem(id, { status: "inspected", fieldErrors: undefined });
		},
		[items, updateItem],
	);

	const saveEdit = useCallback(
		(id: string, fields: FieldEdit[]) => {
			const item = items.find((candidate) => candidate.id === id);
			if (!item?.report || item.status !== "editing") return;
			const report = item.report;
			updateItem(id, {
				status: "saving",
				fieldErrors: undefined,
				error: undefined,
			});
			pool
				.edit(item.file, fields, id)
				.then((result) =>
					// Same as cleaning: let the receipt take the stage.
					updateItem(id, {
						status: "edited",
						outputBytes: result.bytes,
						receipt: result.receipt,
						expanded: false,
					}),
				)
				.catch((error: unknown) => {
					if (
						error instanceof WorkerTaskError &&
						error.code === "INVALID_EDIT_VALUE"
					) {
						const key = ALL_EDITABLE_KEYS.find((candidate) =>
							error.message.includes(candidate),
						);
						updateItem(id, {
							status: "editing",
							fieldErrors: key
								? { [key]: error.message }
								: Object.fromEntries(
										editableFields(report.format).map((candidate) => [
											candidate,
											t("editor.invalidValue"),
										]),
									),
						});
						return;
					}
					if (error instanceof WorkerTaskError)
						updateItem(id, {
							status: "editing",
							error: {
								code: error.code,
								message:
									error.code === "EDIT_UNSUPPORTED"
										? t("editor.unsupported")
										: error.message,
							},
						});
					else
						updateItem(id, {
							status: "editing",
							error: {
								code: "PROCESSING_ERROR",
								message: t("errors.PROCESSING_ERROR"),
							},
						});
				});
		},
		[items, pool, t, updateItem],
	);

	const cleanAll = useCallback(() => {
		for (const item of items)
			if (item.status === "inspected") cleanFile(item.id);
	}, [cleanFile, items]);

	const downloadBytes = useCallback(
		(bytes: Uint8Array, name: string, type: string) => {
			const url = URL.createObjectURL(
				new Blob([bytes.buffer as ArrayBuffer], { type }),
			);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = name;
			anchor.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		},
		[],
	);

	const downloadOne = useCallback(
		(item: FileItem) => {
			if (item.outputBytes)
				downloadBytes(
					item.outputBytes,
					cleanedName(item.file.name),
					item.file.type || "application/octet-stream",
				);
		},
		[downloadBytes],
	);

	const downloadAll = useCallback(async () => {
		const cleaned = items.filter(
			(item): item is FileItem & { outputBytes: Uint8Array } =>
				Boolean(item.outputBytes),
		);
		if (cleaned.length < 2) return;
		try {
			const bytes = await pool.zip(
				cleaned.map((item) => ({
					name: cleanedName(item.file.name),
					bytes: item.outputBytes,
				})),
			);
			downloadBytes(bytes, "maralys-cleaned.zip", "application/zip");
		} catch {
			setNotice(t("errors.zip"));
		}
	}, [downloadBytes, items, pool, t]);

	const handleDrop = (event: React.DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setDragging(false);
		addFiles(event.dataTransfer.files);
	};

	const cleanedCount = items.filter(
		(item) => item.status === "cleaned" && item.outputBytes,
	).length;
	const inspectedCount = items.filter(
		(item) => item.status === "inspected",
	).length;

	return (
		<div id="file-panel">
			<span className="sr-only" role="status" aria-atomic="true">
				{announcement}
			</span>
			<div className="flex items-center justify-between border-line border-b px-5 py-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted sm:px-6">
				<span>{t("field.title")}</span>
				<span className="inline-flex items-center gap-1.5">
					<span
						className="size-1.5 rounded-full bg-success"
						aria-hidden="true"
					/>
					{t("field.local")}
				</span>
			</div>
			<div className="p-3 sm:p-5">
				<button
					type="button"
					className={`flex min-h-72 w-full cursor-pointer flex-col items-center justify-center rounded-card border border-dashed px-6 text-center transition-colors sm:min-h-88 ${dragging ? "border-accent bg-accent-soft" : "border-line-strong bg-bg hover:border-accent/70"}`}
					onClick={() => inputRef.current?.click()}
					onDragEnter={(event) => {
						event.preventDefault();
						setDragging(true);
					}}
					onDragOver={(event) => event.preventDefault()}
					onDragLeave={() => setDragging(false)}
					onDrop={handleDrop}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							inputRef.current?.click();
						}
					}}
					tabIndex={0}
					aria-label={t("field.chooseLabel")}
				>
					<input
						ref={inputRef}
						className="sr-only"
						type="file"
						multiple
						onChange={(event) => {
							if (event.target.files) addFiles(event.target.files);
							event.target.value = "";
						}}
						onClick={(event) => event.stopPropagation()}
					/>
					<span className="flex size-12 items-center justify-center rounded-control border border-line-strong bg-surface-2 text-accent">
						{dragging ? (
							<UploadCloud className="size-5" aria-hidden="true" />
						) : (
							<FileUp className="size-5" aria-hidden="true" />
						)}
					</span>
					<p className="mt-5 text-sm font-medium text-text">
						{t("field.drop")}
					</p>
					<p className="mt-2 text-sm text-muted">{t("field.choose")}</p>
					<p className="mt-5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
						{t("field.private")}
					</p>
				</button>
			</div>
			{notice ? (
				<div className="mx-3 mt-4 flex items-center justify-between gap-3 rounded-compact border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning sm:mx-5">
					<span>{notice}</span>
					<button
						type="button"
						className="text-xs underline"
						onClick={() => setNotice(null)}
					>
						{t("buttons.dismiss")}
					</button>
				</div>
			) : null}
			{items.length > 0 ? (
				<div
					className="mt-3 space-y-3 px-3 pb-3 sm:px-5 sm:pb-5"
					aria-live="polite"
				>
					<div className="flex flex-wrap items-center justify-between gap-3 px-1">
						<p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
							{t("field.count", { count: items.length })}
						</p>
						<div className="flex items-center gap-2">
							{inspectedCount > 0 ? (
								<button
									type="button"
									onClick={cleanAll}
									className="rounded-control border border-line-strong bg-surface-2 px-3 py-2 text-xs font-medium text-text hover:bg-surface-hover"
								>
									{t("buttons.cleanAll", { count: inspectedCount })}
								</button>
							) : null}
							{cleanedCount >= 2 ? (
								<button
									type="button"
									onClick={() => void downloadAll()}
									className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover"
								>
									<Download className="size-3.5" aria-hidden="true" />
									{t("buttons.downloadAll")}
								</button>
							) : null}
						</div>
					</div>
					{items.map((item) => (
						<FileCard
							item={item}
							key={item.id}
							onToggle={() => updateItem(item.id, { expanded: !item.expanded })}
							onClean={() => cleanFile(item.id)}
							onEdit={() => startEdit(item.id)}
							onSaveEdit={(fields) => saveEdit(item.id, fields)}
							onCancelEdit={() => cancelEdit(item.id)}
							onRemove={() => removeFile(item.id)}
							onDownload={() => downloadOne(item)}
						/>
					))}
				</div>
			) : null}
		</div>
	);
}
