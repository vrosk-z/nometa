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
} from "@nometa/core";
import {
	AlertCircle,
	Check,
	ChevronDown,
	Download,
	FileScan,
	FileUp,
	LoaderCircle,
	Pencil,
	ShieldCheck,
	Trash2,
	UploadCloud,
	X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { formatGpsCoordinates, GpsMap } from "@/components/workspace/gps-map";
import { riskText, type WorkspaceTranslations } from "@/lib/risk-texts";
import { WorkerTaskError } from "@/lib/worker/pool";
import { shouldAllowEdits } from "@/lib/workspace/edit-state";
import {
	EDITABLE_KEYS,
	resolveEditableKey,
} from "@/lib/workspace/editable-key";
import { diffRawTags, type RawTagDiffItem } from "@/lib/workspace/raw-diff";
import {
	createWorkspaceItems,
	type FieldErrors,
	type FileItem,
	getServerWorkspaceSnapshot,
	getWorkspacePool,
	getWorkspaceSnapshot,
	type PendingEdit,
	type PendingEdits,
	removeWorkspaceItem,
	setWorkspaceNotice,
	setWorkspacePendingEdit,
	subscribeWorkspace,
	updateWorkspaceItem,
} from "@/lib/workspace/store";

const CATEGORY_ORDER: Category[] = [
	"privacy",
	"rendering",
	"provenance",
	"unknown",
];

function formatBytes(t: WorkspaceTranslations, bytes: number): string {
	if (bytes < 1024) return `${bytes} ${t("byteUnits.b")}`;
	if (bytes < 1024 * 1024)
		return `${(bytes / 1024).toFixed(1)} ${t("byteUnits.kb")}`;
	if (bytes < 1024 * 1024 * 1024)
		return `${(bytes / (1024 * 1024)).toFixed(1)} ${t("byteUnits.mb")}`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ${t("byteUnits.gb")}`;
}

function cleanedName(name: string): string {
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return `${name}.cleaned`;
	return `${name.slice(0, dot)}.cleaned${name.slice(dot)}`;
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
		"JPEG_NO_EOI",
	]);
	return knownWarnings.has(warning)
		? t(`receipt.warnings.${warning}`)
		: warning;
}

type SeverityLevel = Severity | "neutral";

const SEVERITY_LEVELS: SeverityLevel[] = ["high", "medium", "low", "neutral"];

const SEVERITY_TONE: Record<SeverityLevel, string> = {
	high: "bg-danger/12 text-danger",
	medium: "bg-warning/12 text-warning",
	low: "bg-low/12 text-low",
	neutral: "bg-surface-3 text-muted",
};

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
		<div
			className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums"
			data-risk-summary="true"
		>
			{SEVERITY_LEVELS.map((severity) => (
				<span
					className={`inline-flex items-center rounded-small px-2 py-0.5 ${SEVERITY_TONE[severity]}`}
					data-severity={severity}
					key={severity}
				>
					{counts[severity]} {t(`severity.${severity}`)}
				</span>
			))}
		</div>
	);
}

function RawTagValue({ value }: { value: string }) {
	if (value.length <= 180) {
		return <span className="break-all">{value}</span>;
	}
	return (
		<details>
			<summary className="cursor-pointer break-all">
				{value.slice(0, 180)}…
			</summary>
			<span className="mt-1 block break-all">{value}</span>
		</details>
	);
}

function RawTagsView({ allTags }: { allTags: RawTag[] | undefined }) {
	const t = useTranslations("Workspace");
	if (!allTags || allTags.length === 0) {
		return (
			<div className="rounded-compact bg-surface-2 px-4 py-3 text-sm text-muted">
				{t("report.noRawTags")}
			</div>
		);
	}
	const groups = Map.groupBy(allTags, (tag) => tag.group);
	return (
		<div className="space-y-4">
			{Array.from(groups, ([group, tags]) => (
				<section key={group}>
					<h3 className="text-xs font-medium text-faint">{group}</h3>
					<dl className="mt-2 divide-y divide-line overflow-hidden rounded-compact bg-surface-2 font-mono text-xs">
						{tags.map((tag) => (
							<div
								className="grid gap-1 px-3 py-2 sm:grid-cols-[minmax(10rem,0.36fr)_minmax(0,1fr)] sm:gap-4"
								key={`${tag.group}\u0000${tag.key}\u0000${tag.label}\u0000${tag.value}`}
							>
								<dt className="break-words text-muted">{tag.label}</dt>
								<dd className="break-all text-text">
									<RawTagValue value={tag.value} />
								</dd>
							</div>
						))}
					</dl>
				</section>
			))}
		</div>
	);
}

function ReportView({
	fileId,
	report,
	tab,
	pendingEdits,
	fieldErrors,
	editable,
	onPendingEdit,
	onAnnounce,
}: {
	fileId: string;
	report: MetadataReport;
	tab: "overview" | "allFields";
	pendingEdits: PendingEdits | undefined;
	fieldErrors: FieldErrors | undefined;
	editable: boolean;
	onPendingEdit: (entryId: string, edit: PendingEdit | undefined) => void;
	onAnnounce: (message: string) => void;
}) {
	const t = useTranslations("Workspace");
	return (
		<div
			className="px-4 pb-5 pt-4 sm:px-5"
			data-report-readonly={editable ? "false" : "true"}
		>
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-xs font-medium text-faint">{t("report.title")}</p>
					{editable ? null : (
						<span className="rounded-small bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-muted">
							{t("report.readOnly")}
						</span>
					)}
				</div>
				<p className="font-mono text-xs tabular-nums text-faint">
					{t("report.scanned", {
						bytes: formatBytes(t, report.byteLength),
					})}
				</p>
			</div>
			{tab === "allFields" ? (
				<RawTagsView allTags={report.allTags} />
			) : report.entries.length === 0 ? (
				<div className="rounded-compact bg-success/10 px-4 py-3 text-sm text-success">
					{t("report.empty")}
				</div>
			) : (
				<div className="space-y-5">
					{CATEGORY_ORDER.map((category) => {
						const entries = report.entries.filter(
							(entry) => entry.category === category,
						);
						if (entries.length === 0) return null;
						return (
							<section key={category} aria-labelledby={`${category}-${fileId}`}>
								<h3
									id={`${category}-${fileId}`}
									className="text-xs font-medium text-faint"
								>
									{t(`categories.${category}`)}
								</h3>
								<div className="mt-2 divide-y divide-line rounded-compact bg-surface-2">
									{entries.map((entry) => {
										const key = editableKey(report.format, entry);
										return (
											<EntryRow
												editable={editable}
												editableKey={key}
												entry={entry}
												error={fieldErrors?.[entry.id]}
												fileId={fileId}
												key={entry.id}
												onAnnounce={onAnnounce}
												onPendingEdit={onPendingEdit}
												pendingEdit={pendingEdits?.[entry.id]}
											/>
										);
									})}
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

function editableKey(format: Format, entry: Entry): EditableKey | null {
	if (entry.category !== "privacy") return null;
	return resolveEditableKey(format, entry.key);
}

function EntryRow({
	entry,
	fileId,
	editableKey: key,
	pendingEdit,
	error,
	editable,
	onPendingEdit,
	onAnnounce,
}: {
	entry: Entry;
	fileId: string;
	editableKey: EditableKey | null;
	pendingEdit: PendingEdit | undefined;
	error: string | undefined;
	editable: boolean;
	onPendingEdit: (entryId: string, edit: PendingEdit | undefined) => void;
	onAnnounce: (message: string) => void;
}) {
	const t = useTranslations("Workspace");
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const severity = entry.risk?.severity ?? "neutral";
	const coordinates = gpsCoordinates(entry);
	const label = entryLabel(t, entry);
	const original = coordinates
		? `${coordinates[0]}, ${coordinates[1]}`
		: entry.value;
	const inputId = `inline-edit-${fileId}-${entry.id}`;
	const hintId = `${inputId}-hint`;
	const errorId = `${inputId}-error`;
	const formatHint =
		key === "gps.position"
			? t("editor.gpsHint")
			: key?.startsWith("timestamp.")
				? t("editor.dateHint")
				: null;
	useEffect(() => {
		if (editing) inputRef.current?.focus();
	}, [editing]);

	const announce = (state: string) =>
		onAnnounce(t("editor.stateChanged", { field: label, state }));
	const clearChange = () => {
		if (!editable || !key) return;
		onPendingEdit(entry.id, undefined);
		announce(t("editor.willRemove"));
	};
	const commitDraft = () => {
		if (!editable || !key) return;
		const value = draft.trim();
		if (value) {
			onPendingEdit(entry.id, { key, kind: "written", value });
			announce(t("editor.willWrite", { value }));
		} else {
			clearChange();
		}
		setDraft("");
		setEditing(false);
	};

	return (
		<div
			className="px-3.5 py-3 sm:px-4"
			data-metadata-category={entry.category}
			data-metadata-key={entry.key}
		>
			<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
				<div className="min-w-0 w-full sm:w-auto sm:flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<span
							className={`inline-flex shrink-0 items-center rounded-small px-1.5 py-0.5 text-[11px] font-medium capitalize ${SEVERITY_TONE[severity]}`}
							data-severity={severity}
						>
							{t(`severity.${severity}`)}
						</span>
						<p className="text-sm font-medium text-text">{label}</p>
					</div>
					{editing && editable && key ? (
						<div className="mt-2 max-w-xl">
							<label className="sr-only" htmlFor={inputId}>
								{t("editor.inputLabel", { field: label })}
							</label>
							<input
								ref={inputRef}
								aria-describedby={
									error ? errorId : formatHint ? hintId : undefined
								}
								aria-invalid={Boolean(error)}
								className={`w-full rounded-control px-3 py-2 text-sm text-text outline-none placeholder:text-faint ${error ? "bg-danger/12" : "bg-bg"}`}
								id={inputId}
								onChange={(event) => setDraft(event.target.value)}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing) return;
									if (event.key === "Enter") {
										event.preventDefault();
										commitDraft();
									} else if (event.key === "Escape") {
										event.preventDefault();
										setDraft("");
										setEditing(false);
									}
								}}
								placeholder={original}
								type="text"
								value={draft}
							/>
							{error ? (
								<p
									className="mt-1.5 text-xs leading-5 text-danger"
									id={errorId}
									role="alert"
								>
									{error}
								</p>
							) : formatHint ? (
								<p className="mt-1.5 text-xs leading-5 text-muted" id={hintId}>
									{formatHint}
								</p>
							) : null}
						</div>
					) : (
						<>
							<p className="mt-1 break-words text-sm leading-6 text-muted">
								{coordinates
									? formatGpsCoordinates(coordinates[0], coordinates[1])
									: entry.value}
							</p>
							{coordinates ? (
								<GpsMap latitude={coordinates[0]} longitude={coordinates[1]} />
							) : null}
							{error ? (
								<p
									className="mt-1.5 text-xs leading-5 text-danger"
									id={errorId}
									role="alert"
								>
									{error}
								</p>
							) : null}
						</>
					)}
				</div>
				{editable ? (
					<div className="flex w-full max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5 sm:w-auto">
						<span
							className={`inline-flex min-h-7 max-w-72 items-center gap-1 rounded-small px-2 py-1 font-mono text-[11px] ${
								entry.category !== "privacy"
									? "bg-surface-3 text-muted"
									: pendingEdit?.kind === "written"
										? "bg-accent text-accent-text"
										: pendingEdit?.kind === "kept"
											? "bg-success/12 text-success"
											: "bg-danger/12 text-danger"
							}`}
							data-row-state={
								entry.category !== "privacy"
									? "kept"
									: (pendingEdit?.kind ?? "removed")
							}
						>
							<span className="truncate">
								{entry.category !== "privacy"
									? t("editor.kept")
									: pendingEdit?.kind === "written"
										? t("editor.willWrite", { value: pendingEdit.value })
										: pendingEdit?.kind === "kept"
											? t("editor.willKeep")
											: t("editor.willRemove")}
							</span>
							{key && pendingEdit?.kind === "written" ? (
								<button
									aria-label={t("editor.clearChange", { field: label })}
									className="inline-flex size-4 shrink-0 items-center justify-center rounded-full hover:bg-current/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
									onClick={clearChange}
									type="button"
								>
									<X className="size-3" aria-hidden="true" />
								</button>
							) : null}
						</span>
						{key ? (
							<>
								<button
									aria-expanded={editing}
									aria-label={t("editor.editValue", { field: label })}
									className={`inline-flex size-7 items-center justify-center rounded-small ${
										editing
											? "bg-accent text-accent-text"
											: "bg-surface-3 text-muted hover:bg-surface-hover hover:text-text"
									}`}
									onClick={() => {
										setDraft("");
										setEditing((current) => !current);
									}}
									type="button"
								>
									<Pencil className="size-3.5" aria-hidden="true" />
								</button>
								<button
									aria-label={t(
										pendingEdit?.kind === "kept"
											? "editor.stopKeeping"
											: "editor.keepOriginal",
									)}
									aria-pressed={pendingEdit?.kind === "kept"}
									className={`inline-flex size-7 items-center justify-center rounded-small bg-surface-3 text-muted ${pendingEdit?.kind === "kept" ? "hover:bg-danger/12 hover:text-danger" : "hover:bg-success/12 hover:text-success"}`}
									onClick={() => {
										if (pendingEdit?.kind === "kept") {
											clearChange();
										} else {
											onPendingEdit(entry.id, {
												key,
												kind: "kept",
												value: original,
											});
											announce(t("editor.willKeep"));
										}
									}}
									type="button"
								>
									{pendingEdit?.kind === "kept" ? (
										<X className="size-3.5" aria-hidden="true" />
									) : (
										<Check className="size-3.5" aria-hidden="true" />
									)}
								</button>
							</>
						) : null}
					</div>
				) : null}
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
	const tone =
		state === "removed"
			? SEVERITY_TONE[severity]
			: "bg-success/12 text-success";
	const stateLabel =
		state === "removed" ? t(`severity.${severity}`) : t("editor.kept");
	return (
		<li
			className={`flex items-center gap-2 rounded-small px-2.5 py-2 text-xs ${tone}`}
			data-metadata-category={entry.category}
			data-metadata-key={entry.key}
			data-receipt-state={state}
			data-retain-reason={retainReason}
		>
			<span
				className={`min-w-0 flex-1 truncate ${state === "removed" ? "line-through" : ""}`}
			>
				{entryLabel(t, entry)}
				{retainReason === "user-edit" ? `: ${entry.value}` : ""}
			</span>
			<span className="shrink-0 text-[11px] font-medium capitalize">
				{stateLabel}
			</span>
			{retainReason === "user-edit" ? (
				<span className="shrink-0 font-mono text-[11px]">
					{t("receipt.userEdit")}
				</span>
			) : null}
		</li>
	);
}

function VerificationBanner({
	receipt,
	mode = "clean",
}: {
	receipt: CleanReceipt;
	mode?: "clean" | "edit";
}) {
	const t = useTranslations("Workspace");
	const writtenCount = receipt.retained.filter(
		(entry) => entry.retainReason === "user-edit",
	).length;
	return (
		<div
			className={`flex items-start gap-3 rounded-compact px-4 py-3 ${receipt.verified ? "bg-success/12" : "bg-warning/12"}`}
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
						? t(mode === "edit" ? "receipt.editedVerified" : "receipt.verified")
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
	);
}

function ReceiptNotices({ warnings }: { warnings: string[] }) {
	const t = useTranslations("Workspace");
	if (warnings.length === 0) return null;
	return (
		<div className="mt-4 rounded-compact bg-warning/12 px-3 py-2 text-xs leading-5 text-warning">
			<strong>{t("receipt.notices")}</strong>{" "}
			{warnings.map((warning) => warningText(t, warning)).join("; ")}
		</div>
	);
}

function RawTagDiffRow({ item }: { item: RawTagDiffItem }) {
	const tone =
		item.state === "removed"
			? "bg-danger/12 text-danger"
			: item.state === "added"
				? "bg-surface-3 text-text"
				: "bg-success/12 text-success";
	return (
		<li
			className={`rounded-small px-2.5 py-2 text-xs ${tone}`}
			data-raw-tag-state={item.state}
			data-raw-tag-group={item.tag.group}
			data-raw-tag-key={item.tag.key}
		>
			<div className="flex items-baseline justify-between gap-2">
				<span
					className={`min-w-0 break-words font-medium ${item.state === "removed" ? "line-through" : ""}`}
				>
					{item.tag.label || item.tag.key}
				</span>
				<span className="shrink-0 font-mono text-[10px]">{item.tag.group}</span>
			</div>
			<div className="mt-1 font-mono text-[11px]">
				<RawTagValue value={item.tag.value} />
			</div>
		</li>
	);
}

function RawTagsDiffView({
	receipt,
	report,
	outputReport,
	mode = "clean",
}: {
	receipt: CleanReceipt;
	report: MetadataReport;
	outputReport: MetadataReport | undefined;
	mode?: "clean" | "edit";
}) {
	const t = useTranslations("Workspace");
	const diff = diffRawTags(report.allTags, outputReport?.allTags);
	return (
		<div className="px-4 pb-5 pt-4 sm:px-5" data-raw-tags-diff="true">
			<VerificationBanner receipt={receipt} mode={mode} />
			<div className="mt-4 grid gap-3 sm:grid-cols-2">
				<section className="rounded-compact bg-surface-2 p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="text-xs font-medium text-faint">
							{t("receipt.before")}
						</h3>
						<span className="font-mono text-[11px] tabular-nums text-faint">
							{t("receipt.fields", { count: diff.before.length })}
						</span>
					</div>
					{diff.before.length > 0 ? (
						<ul className="mt-2 space-y-1.5">
							{diff.before.map((item) => (
								<RawTagDiffRow item={item} key={item.id} />
							))}
						</ul>
					) : (
						<p className="mt-2 text-xs text-muted">{t("receipt.noFields")}</p>
					)}
				</section>
				<section className="rounded-compact bg-surface-2 p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="text-xs font-medium text-faint">
							{t("receipt.after")}
						</h3>
						<span className="font-mono text-[11px] tabular-nums text-faint">
							{t("receipt.fields", { count: diff.after.length })}
						</span>
					</div>
					{diff.after.length > 0 ? (
						<ul className="mt-2 space-y-1.5">
							{diff.after.map((item) => (
								<RawTagDiffRow item={item} key={item.id} />
							))}
						</ul>
					) : (
						<p className="mt-2 text-xs text-muted">{t("receipt.noFields")}</p>
					)}
				</section>
			</div>
			<ReceiptNotices warnings={receipt.warnings} />
		</div>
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
	return (
		<div className="px-4 pb-5 pt-4 sm:px-5">
			<VerificationBanner receipt={receipt} mode={mode} />
			<div className="mt-4 grid gap-3 sm:grid-cols-2" data-receipt-diff="true">
				<div className="rounded-compact bg-surface-2 p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="text-xs font-medium text-faint">
							{t("receipt.before")}
						</h3>
						<span className="font-mono text-[11px] tabular-nums text-faint">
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
				<div className="rounded-compact bg-surface-2 p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="text-xs font-medium text-faint">
							{t("receipt.after")}
						</h3>
						<span className="font-mono text-[11px] tabular-nums text-faint">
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
						<p className="mt-2 rounded-small bg-success/12 px-2.5 py-2 text-xs text-success">
							{t("receipt.noneRemain")}
						</p>
					)}
				</div>
			</div>
			<ReceiptNotices warnings={receipt.warnings} />
		</div>
	);
}

function FileCard({
	item,
	onToggle,
	onClean,
	onApplyEdits,
	onPendingEdit,
	onResetEdits,
	onRemove,
	onDownload,
	onAnnounce,
}: {
	item: FileItem;
	onToggle: () => void;
	onClean: () => void;
	onApplyEdits: () => void;
	onPendingEdit: (entryId: string, edit: PendingEdit | undefined) => void;
	onResetEdits: () => void;
	onRemove: () => void;
	onDownload: () => void;
	onAnnounce: (message: string) => void;
}) {
	const t = useTranslations("Workspace");
	const [tab, setTab] = useState<"overview" | "allFields">("overview");
	const isResult = item.status === "cleaned" || item.status === "edited";
	const isWorking =
		item.status === "queued" ||
		item.status === "reading" ||
		item.status === "cleaning" ||
		item.status === "applying";
	const editable = shouldAllowEdits(item.status);
	const hasPendingEdits = Boolean(
		item.pendingEdits && Object.keys(item.pendingEdits).length > 0,
	);
	useEffect(() => {
		if (isResult) setTab("overview");
	}, [isResult]);
	return (
		<article
			className="overflow-hidden rounded-card bg-surface"
			data-file-card="true"
		>
			<div className="flex flex-wrap items-start justify-between gap-4 px-4 py-4 sm:px-5">
				<div className="flex min-w-0 items-start gap-3">
					<div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-surface-2 text-accent">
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
								<span className="rounded-small bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-muted">
									{t(`formatBadges.${item.report.format}`)}
								</span>
							) : null}
						</div>
						<div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
							<span>{formatBytes(t, item.file.size)}</span>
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
						{item.report &&
						item.status !== "cleaned" &&
						item.status !== "edited" ? (
							<div className="mt-3">
								<RiskSummary report={item.report} />
							</div>
						) : null}
						{item.report ? (
							<div
								className="mt-3 inline-flex rounded-control bg-surface-2 p-0.5"
								role="tablist"
							>
								{(["overview", "allFields"] as const).map((value) => (
									<button
										aria-selected={tab === value}
										className={`rounded-small px-3 py-1 text-xs font-medium transition-colors ${tab === value ? "bg-surface-3 text-text" : "text-muted hover:text-text"}`}
										key={value}
										onClick={() => {
											setTab(value);
											if (!isResult && !item.expanded) onToggle();
										}}
										role="tab"
										type="button"
									>
										{t(
											`report.${value === "overview" ? "tabOverview" : "tabAllFields"}`,
										)}
									</button>
								))}
							</div>
						) : null}
					</div>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{item.report &&
					(item.status === "inspected" || item.status === "applying") ? (
						<div className="flex flex-wrap items-center justify-end gap-2">
							{hasPendingEdits ? (
								<button
									className="px-1 py-2 text-xs text-muted underline decoration-line underline-offset-4 hover:text-text disabled:opacity-50"
									disabled={isWorking}
									onClick={() => {
										onResetEdits();
										onAnnounce(t("editor.changesReset"));
									}}
									type="button"
								>
									{t("editor.resetChanges")}
								</button>
							) : null}
							<button
								className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover disabled:cursor-wait disabled:opacity-70"
								disabled={isWorking}
								onClick={hasPendingEdits ? onApplyEdits : onClean}
								type="button"
							>
								{item.status === "applying" ? (
									<LoaderCircle
										className="size-3.5 animate-spin motion-reduce:animate-none"
										aria-hidden="true"
									/>
								) : null}
								{t(
									item.status === "applying"
										? "editor.applying"
										: hasPendingEdits
											? "editor.applyChanges"
											: "buttons.clean",
								)}
							</button>
						</div>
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
					{item.report && !isResult ? (
						<button
							className="inline-flex size-9 items-center justify-center rounded-control bg-surface-2 text-muted hover:bg-surface-hover hover:text-text"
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
						className="inline-flex size-9 items-center justify-center rounded-control bg-surface-2 text-muted hover:bg-surface-hover hover:text-danger"
						type="button"
						onClick={onRemove}
						aria-label={t("buttons.remove", { file: item.file.name })}
					>
						<Trash2 className="size-4" aria-hidden="true" />
					</button>
				</div>
			</div>
			{item.error ? (
				<div className="mx-4 mb-4 flex items-start gap-2 rounded-compact bg-danger/12 px-3 py-2 text-xs leading-5 text-danger sm:mx-5">
					<AlertCircle
						className="mt-0.5 size-3.5 shrink-0"
						aria-hidden="true"
					/>
					{item.error.code === "EDIT_UNSUPPORTED"
						? t("editor.unsupported")
						: friendlyError(t, item.error.code)}
				</div>
			) : null}
			{item.report && !isResult ? (
				<div
					className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${item.expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
					inert={!item.expanded}
				>
					<div className="min-h-0 overflow-hidden">
						<ReportView
							editable={editable}
							fieldErrors={item.fieldErrors}
							fileId={item.id}
							onAnnounce={onAnnounce}
							onPendingEdit={onPendingEdit}
							pendingEdits={item.pendingEdits}
							report={item.report}
							tab={tab}
						/>
					</div>
				</div>
			) : null}
			{isResult && item.receipt && item.report ? (
				tab === "allFields" ? (
					<RawTagsDiffView
						mode={item.status === "edited" ? "edit" : "clean"}
						outputReport={item.outputReport}
						receipt={item.receipt}
						report={item.report}
					/>
				) : (
					<ReceiptView
						mode={item.status === "edited" ? "edit" : "clean"}
						receipt={item.receipt}
						report={item.report}
					/>
				)
			) : null}
		</article>
	);
}

export function MetadataWorkspace() {
	const t = useTranslations("Workspace");
	const { items, notice } = useSyncExternalStore(
		subscribeWorkspace,
		getWorkspaceSnapshot,
		getServerWorkspaceSnapshot,
	);
	const [dragging, setDragging] = useState(false);
	const [announcement, setAnnouncement] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);

	const updateItem = useCallback(
		(id: string, update: Partial<FileItem>) => {
			const updated = updateWorkspaceItem(id, update);
			if (updated && update.status) {
				setAnnouncement(
					`${updated.file.name}: ${t(`statuses.${update.status}`)}`,
				);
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
			getWorkspacePool()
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
		[t, updateItem],
	);

	const addFiles = useCallback(
		(fileList: FileList | File[]) => {
			const files = Array.from(fileList);
			if (files.length === 0) return;
			const newItems = createWorkspaceItems(files);
			for (const item of newItems) processFile(item);
		},
		[processFile],
	);

	const removeFile = useCallback((id: string) => {
		removeWorkspaceItem(id);
	}, []);

	const cleanFile = useCallback(
		(id: string) => {
			const item = items.find((candidate) => candidate.id === id);
			if (!item?.report || item.status !== "inspected") return;
			updateItem(id, { status: "cleaning" });
			getWorkspacePool()
				.clean(item.file, id)
				.then((result) =>
					// Collapse the pre-clean report; the result view (Overview /
					// All fields) takes over from here.
					updateItem(id, {
						status: "cleaned",
						outputBytes: result.bytes,
						outputReport: result.report,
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
		[items, t, updateItem],
	);

	const setPendingEdit = useCallback(
		(id: string, entryId: string, edit: PendingEdit | undefined) => {
			setWorkspacePendingEdit(id, entryId, edit);
		},
		[],
	);

	const resetEdits = useCallback(
		(id: string) => {
			updateItem(id, {
				pendingEdits: undefined,
				fieldErrors: undefined,
				error: undefined,
			});
		},
		[updateItem],
	);

	const applyEdits = useCallback(
		(id: string) => {
			const item = items.find((candidate) => candidate.id === id);
			if (!item?.report || item.status !== "inspected" || !item.pendingEdits)
				return;
			const pendingEdits = item.pendingEdits;
			const fields: FieldEdit[] = Object.values(pendingEdits).map((edit) => ({
				key: edit.key,
				value: edit.value,
			}));
			if (fields.length === 0) return;
			updateItem(id, {
				status: "applying",
				fieldErrors: undefined,
				error: undefined,
			});
			getWorkspacePool()
				.edit(item.file, fields, id)
				.then((result) =>
					// Same as cleaning: the result view (Overview / All fields) takes over.
					updateItem(id, {
						status: "edited",
						outputBytes: result.bytes,
						outputReport: result.report,
						receipt: result.receipt,
						pendingEdits: undefined,
						expanded: false,
					}),
				)
				.catch((error: unknown) => {
					if (
						error instanceof WorkerTaskError &&
						error.code === "INVALID_EDIT_VALUE"
					) {
						const key = EDITABLE_KEYS.find((candidate) =>
							error.message.includes(candidate),
						);
						const offendingEntry = Object.entries(pendingEdits).find(
							([, pending]) => !key || pending.key === key,
						)?.[0];
						const fieldErrors = offendingEntry
							? { [offendingEntry]: t("editor.invalidValue") }
							: {};
						updateItem(id, {
							status: "inspected",
							fieldErrors,
						});
						return;
					}
					if (error instanceof WorkerTaskError)
						updateItem(id, {
							status: "inspected",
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
							status: "inspected",
							error: {
								code: "PROCESSING_ERROR",
								message: t("errors.PROCESSING_ERROR"),
							},
						});
				});
		},
		[items, t, updateItem],
	);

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
			const bytes = await getWorkspacePool().zip(
				cleaned.map((item) => ({
					name: cleanedName(item.file.name),
					bytes: item.outputBytes,
				})),
			);
			downloadBytes(bytes, "nometa-cleaned.zip", "application/zip");
		} catch {
			setWorkspaceNotice(t("errors.zip"));
		}
	}, [downloadBytes, items, t]);

	const handleDrop = (event: React.DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setDragging(false);
		addFiles(event.dataTransfer.files);
	};

	const outputCount = items.filter((item) => item.outputBytes).length;

	return (
		<div id="file-panel">
			<span className="sr-only" role="status" aria-atomic="true">
				{announcement}
			</span>
			<div>
				<button
					type="button"
					className={`group flex min-h-64 w-full cursor-pointer flex-col items-center justify-center rounded-card px-6 text-center transition-colors sm:min-h-72 ${dragging ? "bg-surface-3" : "bg-surface hover:bg-surface-2"}`}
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
						aria-label={t("field.chooseLabel")}
						onChange={(event) => {
							if (event.target.files) addFiles(event.target.files);
							event.target.value = "";
						}}
						onClick={(event) => event.stopPropagation()}
					/>
					<span
						className={`flex size-12 items-center justify-center rounded-control transition-colors ${dragging ? "bg-accent text-accent-text" : "bg-surface-2 text-accent group-hover:bg-surface-3"}`}
					>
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
					<p className="mt-5 text-xs text-faint">{t("field.private")}</p>
				</button>
			</div>
			{notice ? (
				<div className="mt-4 flex items-center justify-between gap-3 rounded-compact bg-warning/12 px-4 py-3 text-sm text-warning">
					<span>{notice}</span>
					<button
						type="button"
						className="text-xs underline"
						onClick={() => setWorkspaceNotice(null)}
					>
						{t("buttons.dismiss")}
					</button>
				</div>
			) : null}
			{items.length > 0 ? (
				<div className="mt-4 space-y-3" aria-live="polite">
					<div className="flex flex-wrap items-center justify-between gap-3 px-1">
						<p className="text-xs font-medium text-faint">
							{t("field.count", { count: items.length })}
						</p>
						<div className="flex items-center gap-2">
							{outputCount >= 2 ? (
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
							onApplyEdits={() => applyEdits(item.id)}
							onPendingEdit={(key, edit) => setPendingEdit(item.id, key, edit)}
							onResetEdits={() => resetEdits(item.id)}
							onRemove={() => removeFile(item.id)}
							onDownload={() => downloadOne(item)}
							onAnnounce={setAnnouncement}
						/>
					))}
				</div>
			) : null}
		</div>
	);
}
