"use client";

import type {
	Category,
	CleanReceipt,
	Entry,
	MetadataReport,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatGpsCoordinates, GpsMap } from "@/components/workspace/gps-map";
import { riskText } from "@/lib/risk-texts";
import { WorkerPool, WorkerTaskError } from "@/lib/worker/pool";

const CATEGORY_LABELS: Record<Category, string> = {
	privacy: "Privacy",
	rendering: "Rendering",
	provenance: "Provenance",
	unknown: "Unknown",
};

const CATEGORY_ORDER: Category[] = [
	"privacy",
	"rendering",
	"provenance",
	"unknown",
];
const STATUS_LABELS: Record<FileStatus, string> = {
	queued: "Queued",
	reading: "Reading",
	inspected: "Inspected",
	cleaning: "Cleaning",
	cleaned: "Cleaned",
	error: "Error",
};

type FileStatus =
	| "queued"
	| "reading"
	| "inspected"
	| "cleaning"
	| "cleaned"
	| "error";

type FileItem = {
	id: string;
	file: File;
	status: FileStatus;
	report?: MetadataReport;
	receipt?: CleanReceipt;
	cleanedBytes?: Uint8Array;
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

function friendlyError(code: string, message: string): string {
	if (code === "UNSUPPORTED_FORMAT") {
		return "This file type is not supported yet. Try JPEG, PNG, WebP, PDF, or DOCX.";
	}
	if (code === "FILE_TOO_LARGE")
		return "This file is over the 256 MB per-file limit.";
	if (code === "BATCH_TOO_LARGE")
		return "This batch exceeds the 1 GB in-memory limit.";
	if (code === "CANCELLED") return "Processing was cancelled.";
	return message || "The file could not be processed.";
}

function severityClasses(severity: Severity): string {
	if (severity === "high") return "border-danger/35 bg-danger/10 text-danger";
	if (severity === "medium")
		return "border-warning/35 bg-warning/10 text-warning";
	return "border-success/35 bg-success/10 text-success";
}

function SeverityDot({ severity }: { severity: Severity }) {
	const color =
		severity === "high"
			? "bg-danger"
			: severity === "medium"
				? "bg-warning"
				: "bg-success";
	return (
		<span
			className={`inline-block size-2 rounded-full ${color}`}
			aria-hidden="true"
		/>
	);
}

function RiskSummary({ report }: { report: MetadataReport }) {
	const items: Array<{ severity: Severity; label: string; count: number }> = [
		{ severity: "high", label: "high", count: report.riskSummary.high },
		{ severity: "medium", label: "medium", count: report.riskSummary.medium },
		{ severity: "low", label: "low", count: report.riskSummary.low },
	];
	return (
		<div className="flex flex-wrap items-center gap-3 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
			{items.map((item) => (
				<span className="inline-flex items-center gap-1.5" key={item.severity}>
					<SeverityDot severity={item.severity} />
					{item.count} {item.label}
				</span>
			))}
		</div>
	);
}

function ReportView({ report }: { report: MetadataReport }) {
	return (
		<div className="border-line border-t px-4 pb-5 pt-4 sm:px-5">
			<div className="mb-4 flex items-center justify-between gap-3">
				<p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
					Metadata report
				</p>
				<p className="font-mono text-[10px] text-faint">
					{formatBytes(report.byteLength)} scanned
				</p>
			</div>
			{report.entries.length === 0 ? (
				<div className="rounded-compact border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">
					No supported metadata was found in this file.
				</div>
			) : (
				<div className="space-y-5">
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
									{CATEGORY_LABELS[category]}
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
	const severity = entry.risk?.severity;
	const coordinates = gpsCoordinates(entry);
	return (
		<div className="px-3.5 py-3 sm:px-4">
			<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
				<div className="min-w-0">
					<p className="text-sm font-medium text-text">{entry.label}</p>
					<p className="mt-1 break-words text-sm leading-6 text-muted">
						{coordinates
							? formatGpsCoordinates(coordinates[0], coordinates[1])
							: entry.value}
					</p>
					{coordinates ? (
						<GpsMap latitude={coordinates[0]} longitude={coordinates[1]} />
					) : null}
				</div>
				{severity ? (
					<span
						className={`inline-flex shrink-0 items-center gap-1.5 rounded-pill border px-2 py-1 font-mono text-[9px] uppercase tracking-[0.08em] ${severityClasses(severity)}`}
					>
						<SeverityDot severity={severity} />
						{severity}
					</span>
				) : null}
			</div>
			{entry.risk ? (
				<p className="mt-2 max-w-3xl text-xs leading-5 text-faint">
					{riskText(entry.risk.code, entry.risk.params)}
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
	const severity =
		entry.category === "privacy" ? entry.risk?.severity : undefined;
	return (
		<li
			className={`flex items-center gap-2 rounded-small border px-2.5 py-2 text-xs ${
				state === "removed"
					? "border-danger/20 bg-danger/10 text-danger line-through"
					: "border-success/20 bg-success/10 text-success"
			}`}
		>
			{severity ? <SeverityDot severity={severity} /> : null}
			<span className="min-w-0 truncate">{entry.label}</span>
		</li>
	);
}

function ReceiptView({
	receipt,
	report,
}: {
	receipt: CleanReceipt;
	report: MetadataReport;
}) {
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
							? "Verified: no supported privacy metadata remains"
							: "Verification needs attention"}
					</p>
					<p className="mt-1 text-xs leading-5 text-muted">
						{receipt.removed.length} field
						{receipt.removed.length === 1 ? "" : "s"} removed. Rendering
						metadata is retained when needed to preserve the file.
					</p>
				</div>
			</div>
			<div className="mt-4 grid gap-3 sm:grid-cols-2" data-receipt-diff="true">
				<div className="rounded-compact border border-line bg-bg p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
							Before
						</h3>
						<span className="font-mono text-[9px] text-faint">
							{report.entries.length} fields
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
						<p className="mt-2 text-xs text-faint">No fields found.</p>
					)}
				</div>
				<div className="rounded-compact border border-line bg-bg p-3">
					<div className="flex items-center justify-between gap-3">
						<h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
							After
						</h3>
						<span className="font-mono text-[9px] text-faint">
							{receipt.retained.length} fields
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
							No supported metadata remains.
						</p>
					)}
				</div>
			</div>
			{receipt.warnings.length > 0 ? (
				<div className="mt-4 rounded-compact border border-warning/30 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
					<strong>Notices:</strong> {receipt.warnings.join("; ")}
				</div>
			) : null}
		</div>
	);
}

function FileCard({
	item,
	onToggle,
	onClean,
	onRemove,
	onDownload,
}: {
	item: FileItem;
	onToggle: () => void;
	onClean: () => void;
	onRemove: () => void;
	onDownload: () => void;
}) {
	const isWorking =
		item.status === "queued" ||
		item.status === "reading" ||
		item.status === "cleaning";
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
									{item.report.format}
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
								{STATUS_LABELS[item.status]}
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
						<button
							className="rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover"
							type="button"
							onClick={onClean}
						>
							Clean
						</button>
					) : null}
					{item.status === "cleaned" && item.cleanedBytes ? (
						<button
							className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover"
							type="button"
							onClick={onDownload}
						>
							<Download className="size-3.5" aria-hidden="true" />
							Download
						</button>
					) : null}
					{item.report ? (
						<button
							className="inline-flex size-9 items-center justify-center rounded-control border border-line-strong bg-surface-2 text-muted hover:bg-surface-hover hover:text-text"
							type="button"
							onClick={onToggle}
							aria-expanded={item.expanded}
							aria-label={`${item.expanded ? "Hide" : "Show"} report for ${item.file.name}`}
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
						aria-label={`Remove ${item.file.name}`}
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
					{friendlyError(item.error.code, item.error.message)}
				</div>
			) : null}
			{item.expanded && item.report ? (
				<ReportView report={item.report} />
			) : null}
			{item.receipt && item.report ? (
				<ReceiptView receipt={item.receipt} report={item.report} />
			) : null}
		</article>
	);
}

export function MetadataWorkspace() {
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

	const updateItem = useCallback((id: string, update: Partial<FileItem>) => {
		setItems((current) =>
			current.map((item) => (item.id === id ? { ...item, ...update } : item)),
		);
		if (update.status) {
			setItems((current) => {
				const item = current.find((i) => i.id === id);
				if (item)
					setAnnouncement(
						`${item.file.name}: ${STATUS_LABELS[update.status as FileStatus]}`,
					);
				return current;
			});
		}
	}, []);

	const processFile = useCallback(
		(item: FileItem) => {
			if (item.file.size > 256 * 1024 * 1024) {
				updateItem(item.id, {
					status: "error",
					error: {
						code: "FILE_TOO_LARGE",
						message: "File is larger than 256 MB.",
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
								message: "The file could not be processed.",
							},
						});
				});
		},
		[pool, updateItem],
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
				.clean(item.file)
				.then((result) =>
					updateItem(id, {
						status: "cleaned",
						cleanedBytes: result.bytes,
						receipt: result.receipt,
						expanded: true,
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
								message: "The file could not be cleaned.",
							},
						});
				});
		},
		[items, pool, updateItem],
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
			if (item.cleanedBytes)
				downloadBytes(
					item.cleanedBytes,
					cleanedName(item.file.name),
					item.file.type || "application/octet-stream",
				);
		},
		[downloadBytes],
	);

	const downloadAll = useCallback(async () => {
		const cleaned = items.filter(
			(item): item is FileItem & { cleanedBytes: Uint8Array } =>
				Boolean(item.cleanedBytes),
		);
		if (cleaned.length < 2) return;
		try {
			const bytes = await pool.zip(
				cleaned.map((item) => ({
					name: cleanedName(item.file.name),
					bytes: item.cleanedBytes,
				})),
			);
			downloadBytes(bytes, "maralys-cleaned.zip", "application/zip");
		} catch (error: unknown) {
			setNotice(
				error instanceof Error
					? error.message
					: "The ZIP could not be created.",
			);
		}
	}, [downloadBytes, items, pool]);

	const handleDrop = (event: React.DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setDragging(false);
		addFiles(event.dataTransfer.files);
	};

	const cleanedCount = items.filter(
		(item) => item.status === "cleaned" && item.cleanedBytes,
	).length;
	const inspectedCount = items.filter(
		(item) => item.status === "inspected",
	).length;

	return (
		<div className="mt-14 sm:mt-18" id="file-panel">
			<span className="sr-only" aria-live="polite" aria-atomic="true">
				{announcement}
			</span>
			<div className="flex items-center justify-between border-line border-b px-5 py-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted sm:px-6">
				<span>Inspection field</span>
				<span className="inline-flex items-center gap-1.5">
					<span
						className="size-1.5 rounded-full bg-success"
						aria-hidden="true"
					/>
					Local only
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
					aria-label="Choose files to inspect"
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
						Drop files to inspect
					</p>
					<p className="mt-2 text-sm text-muted">
						or choose from your device · JPEG, PNG, WebP, PDF, DOCX
					</p>
					<p className="mt-5 font-mono text-[10px] uppercase tracking-[0.1em] text-faint">
						Nothing is uploaded
					</p>
				</button>
			</div>
			{notice ? (
				<div className="mt-4 flex items-center justify-between gap-3 rounded-compact border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
					<span>{notice}</span>
					<button
						type="button"
						className="text-xs underline"
						onClick={() => setNotice(null)}
					>
						Dismiss
					</button>
				</div>
			) : null}
			{items.length > 0 ? (
				<div className="mt-6 space-y-3" aria-live="polite">
					<div className="flex flex-wrap items-center justify-between gap-3 px-1">
						<p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
							{items.length} file{items.length === 1 ? "" : "s"} in field
						</p>
						<div className="flex items-center gap-2">
							{inspectedCount > 0 ? (
								<button
									type="button"
									onClick={cleanAll}
									className="rounded-control border border-line-strong bg-surface-2 px-3 py-2 text-xs font-medium text-text hover:bg-surface-hover"
								>
									Clean all ({inspectedCount})
								</button>
							) : null}
							{cleanedCount >= 2 ? (
								<button
									type="button"
									onClick={() => void downloadAll()}
									className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-2 text-xs font-medium text-accent-text hover:bg-accent-hover"
								>
									<Download className="size-3.5" aria-hidden="true" />
									Download all (ZIP)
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
							onRemove={() => removeFile(item.id)}
							onDownload={() => downloadOne(item)}
						/>
					))}
				</div>
			) : null}
		</div>
	);
}
