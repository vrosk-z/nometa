import { CoreError } from "./errors";
import type { EditableKey, FieldEdit } from "./format";
import type { RetainedEntry } from "./report";

/**
 * Shared little-endian TIFF/EXIF builder. Generalizes the old single-tag
 * orientation stub into a full IFD0 + optional Exif sub-IFD + optional GPS
 * sub-IFD block, used by the JPEG (APP1), PNG (eXIf) and WebP (EXIF) writers.
 *
 * The output is a raw TIFF stream beginning with the "II" byte-order header.
 * JPEG prepends the "Exif\0\0" identifier via {@link exifIdentifierPrefix};
 * PNG/WebP embed the raw TIFF directly.
 *
 * Only rendering-safe and user-edited fields are ever written. Software
 * (0x0131) is privacy metadata and is NEVER emitted here.
 */

/** The image fields an EXIF write can carry, already validated and normalized. */
export interface ImageEditFields {
	/** IFD0 Artist (0x013B). */
	artist?: string;
	/** IFD0 Copyright (0x8298). */
	copyright?: string;
	/** IFD0 ImageDescription (0x010E). */
	description?: string;
	/** IFD0 DateTime (0x0132), EXIF form "YYYY:MM:DD HH:MM:SS". */
	dateTime?: string;
	/** Exif sub-IFD DateTimeOriginal (0x9003), EXIF form. */
	dateTimeOriginal?: string;
	/** GPS position in signed decimal degrees. */
	gps?: { lat: number; lon: number };
}

/** TIFF type codes. */
const TYPE = {
	BYTE: 1,
	ASCII: 2,
	SHORT: 3,
	LONG: 4,
	RATIONAL: 5,
} as const;

interface IfdEntry {
	tag: number;
	type: number;
	count: number;
	/** Raw value bytes (length === count * typeSize). */
	data: Uint8Array;
}

const utf8 = new TextEncoder();

function asciiEntry(tag: number, text: string): IfdEntry {
	const body = utf8.encode(text);
	const data = new Uint8Array(body.length + 1); // NUL terminator
	data.set(body, 0);
	return { tag, type: TYPE.ASCII, count: data.length, data };
}

function shortEntry(tag: number, values: number[]): IfdEntry {
	const data = new Uint8Array(values.length * 2);
	const dv = new DataView(data.buffer);
	values.forEach((v, i) => {
		dv.setUint16(i * 2, v, true);
	});
	return { tag, type: TYPE.SHORT, count: values.length, data };
}

function longEntry(tag: number, values: number[]): IfdEntry {
	const data = new Uint8Array(values.length * 4);
	const dv = new DataView(data.buffer);
	values.forEach((v, i) => {
		dv.setUint32(i * 4, v >>> 0, true);
	});
	return { tag, type: TYPE.LONG, count: values.length, data };
}

function byteEntry(tag: number, values: number[]): IfdEntry {
	return {
		tag,
		type: TYPE.BYTE,
		count: values.length,
		data: Uint8Array.from(values),
	};
}

/** RATIONAL entry: `pairs` are [numerator, denominator] tuples. */
function rationalEntry(tag: number, pairs: [number, number][]): IfdEntry {
	const data = new Uint8Array(pairs.length * 8);
	const dv = new DataView(data.buffer);
	pairs.forEach(([num, den], i) => {
		dv.setUint32(i * 8, num >>> 0, true);
		dv.setUint32(i * 8 + 4, den >>> 0, true);
	});
	return { tag, type: TYPE.RATIONAL, count: pairs.length, data };
}

/** Bytes an IFD table occupies: count(2) + 12 per entry + next-IFD offset(4). */
function ifdByteSize(entryCount: number): number {
	return 2 + 12 * entryCount + 4;
}

/** A [numerator, denominator] RATIONAL pair. */
type Rational = [number, number];

/** Convert signed decimal degrees to EXIF [deg, min, sec] RATIONAL triples. */
function gpsRationals(decimal: number): [Rational, Rational, Rational] {
	const abs = Math.abs(decimal);
	const deg = Math.floor(abs);
	const minFull = (abs - deg) * 60;
	const min = Math.floor(minFull);
	const sec = (minFull - min) * 60;
	// Seconds carried at 1/10000" precision keeps the round-trip well under the
	// 1e-4 degree tolerance the verifier uses.
	return [
		[deg, 1],
		[min, 1],
		[Math.round(sec * 10000), 10000],
	];
}

/**
 * Build a raw little-endian TIFF stream from the given fields and (optional)
 * original orientation. Orientation is written only when non-default (!== 1),
 * matching the strip policy: a default orientation carries no rendering intent.
 */
export function buildTiff(
	fields: ImageEditFields,
	orientation: number | undefined,
): Uint8Array {
	const ifd0: IfdEntry[] = [];
	if (fields.description !== undefined) {
		ifd0.push(asciiEntry(0x010e, fields.description));
	}
	if (orientation !== undefined && orientation !== 1) {
		ifd0.push(shortEntry(0x0112, [orientation]));
	}
	if (fields.dateTime !== undefined) {
		ifd0.push(asciiEntry(0x0132, fields.dateTime));
	}
	if (fields.artist !== undefined) {
		ifd0.push(asciiEntry(0x013b, fields.artist));
	}
	if (fields.copyright !== undefined) {
		ifd0.push(asciiEntry(0x8298, fields.copyright));
	}

	const exif: IfdEntry[] = [];
	if (fields.dateTimeOriginal !== undefined) {
		exif.push(asciiEntry(0x9003, fields.dateTimeOriginal));
	}

	const gps: IfdEntry[] = [];
	if (fields.gps) {
		const latRef = fields.gps.lat >= 0 ? "N" : "S";
		const lonRef = fields.gps.lon >= 0 ? "E" : "W";
		gps.push(byteEntry(0x0000, [2, 3, 0, 0])); // GPSVersionID
		gps.push(asciiEntry(0x0001, latRef));
		gps.push(rationalEntry(0x0002, gpsRationals(fields.gps.lat)));
		gps.push(asciiEntry(0x0003, lonRef));
		gps.push(rationalEntry(0x0004, gpsRationals(fields.gps.lon)));
	}

	const hasExif = exif.length > 0;
	const hasGps = gps.length > 0;
	// Pointer placeholders join IFD0 before offsets are known; their values are
	// patched in once the table sizes fix the sub-IFD positions.
	if (hasExif) ifd0.push(longEntry(0x8769, [0]));
	if (hasGps) ifd0.push(longEntry(0x8825, [0]));

	const byTag = (a: IfdEntry, b: IfdEntry) => a.tag - b.tag;
	ifd0.sort(byTag);
	exif.sort(byTag);
	gps.sort(byTag);

	const ifd0Off = 8;
	const ifd0Size = ifdByteSize(ifd0.length);
	const exifOff = ifd0Off + ifd0Size;
	const exifSize = hasExif ? ifdByteSize(exif.length) : 0;
	const gpsOff = exifOff + exifSize;
	const gpsSize = hasGps ? ifdByteSize(gps.length) : 0;
	const dataOff = gpsOff + gpsSize;

	if (hasExif) {
		const ptr = ifd0.find((e) => e.tag === 0x8769);
		if (ptr) new DataView(ptr.data.buffer).setUint32(0, exifOff, true);
	}
	if (hasGps) {
		const ptr = ifd0.find((e) => e.tag === 0x8825);
		if (ptr) new DataView(ptr.data.buffer).setUint32(0, gpsOff, true);
	}

	// Emit the three IFD tables into a contiguous buffer [8, dataOff); overflow
	// values (ASCII strings, RATIONALs) collect in a shared region from dataOff.
	const tables = new Uint8Array(dataOff - 8);
	const tablesView = new DataView(tables.buffer);
	const overflow: number[] = [];
	let cursor = dataOff;

	const emitEntry = (pos: number, e: IfdEntry): void => {
		tablesView.setUint16(pos, e.tag, true);
		tablesView.setUint16(pos + 2, e.type, true);
		tablesView.setUint32(pos + 4, e.count, true);
		if (e.data.length <= 4) {
			for (let i = 0; i < 4; i += 1) {
				tablesView.setUint8(pos + 8 + i, e.data[i] ?? 0);
			}
		} else {
			tablesView.setUint32(pos + 8, cursor, true);
			for (const b of e.data) overflow.push(b);
			cursor += e.data.length;
			if (e.data.length % 2 === 1) {
				overflow.push(0); // pad overflow to an even boundary
				cursor += 1;
			}
		}
	};

	const writeTable = (absOffset: number, entries: IfdEntry[]): void => {
		let p = absOffset - 8; // index into `tables`
		tablesView.setUint16(p, entries.length, true);
		p += 2;
		for (const e of entries) {
			emitEntry(p, e);
			p += 12;
		}
		tablesView.setUint32(p, 0, true); // next-IFD offset: none
	};

	writeTable(ifd0Off, ifd0);
	if (hasExif) writeTable(exifOff, exif);
	if (hasGps) writeTable(gpsOff, gps);

	const out = new Uint8Array(dataOff + overflow.length);
	const dv = new DataView(out.buffer);
	out[0] = 0x49; // 'I'
	out[1] = 0x49; // 'I' little-endian
	dv.setUint16(2, 0x002a, true); // TIFF magic
	dv.setUint32(4, ifd0Off, true); // offset to IFD0
	out.set(tables, 8);
	out.set(Uint8Array.from(overflow), dataOff);
	return out;
}

/** The 6-byte "Exif\0\0" identifier that prefixes a JPEG APP1 EXIF payload. */
export function exifIdentifierPrefix(): Uint8Array {
	return Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
}

// --- Validation / mapping ---------------------------------------------------

/** Image-editable keys. Anything else is rejected for image formats. */
const IMAGE_KEYS = new Set<EditableKey>([
	"author.name",
	"author.copyright",
	"description",
	"timestamp.original",
	"timestamp.modified",
	"gps.position",
]);

const EXIF_DATE = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const ISO_DATE =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
	if (month === 2) {
		return isLeapYear(year) ? 29 : 28;
	}
	return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function assertValidDateTime(
	key: EditableKey,
	value: string,
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
): void {
	const valid =
		month >= 1 &&
		month <= 12 &&
		day >= 1 &&
		day <= daysInMonth(year, month) &&
		hour >= 0 &&
		hour <= 23 &&
		minute >= 0 &&
		minute <= 59 &&
		second >= 0 &&
		second <= 59;
	if (!valid) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${key}" is not a valid date: ${value}`,
		);
	}
}

/**
 * Normalize a date value to the EXIF "YYYY:MM:DD HH:MM:SS" form. Accepts either
 * that native EXIF form or any ISO 8601 string (converted in UTC). Rejects
 * impossible calendar dates/times (e.g. month 13 or Feb 30) before Date can
 * normalize them. Throws INVALID_EDIT_VALUE naming the offending key.
 */
export function toExifDateTime(key: EditableKey, value: string): string {
	const exifMatch = EXIF_DATE.exec(value);
	if (exifMatch) {
		assertValidDateTime(
			key,
			value,
			Number(exifMatch[1]),
			Number(exifMatch[2]),
			Number(exifMatch[3]),
			Number(exifMatch[4]),
			Number(exifMatch[5]),
			Number(exifMatch[6]),
		);
		return value;
	}
	const isoMatch = ISO_DATE.exec(value);
	if (isoMatch) {
		assertValidDateTime(
			key,
			value,
			Number(isoMatch[1]),
			Number(isoMatch[2]),
			Number(isoMatch[3]),
			isoMatch[4] === undefined ? 0 : Number(isoMatch[4]),
			isoMatch[5] === undefined ? 0 : Number(isoMatch[5]),
			isoMatch[6] === undefined ? 0 : Number(isoMatch[6]),
		);
	}
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${key}" is not a valid date: ${value}`,
		);
	}
	const p = (n: number) => String(n).padStart(2, "0");
	return (
		`${date.getUTCFullYear()}:${p(date.getUTCMonth() + 1)}:${p(date.getUTCDate())} ` +
		`${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}`
	);
}

/** Parse a "lat,lon" GPS value into signed decimals, validating the ranges. */
export function parseGps(value: string): { lat: number; lon: number } {
	const parts = value.split(",");
	if (parts.length !== 2) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "gps.position" must be "lat,lon": ${value}`,
		);
	}
	const lat = Number.parseFloat((parts[0] ?? "").trim());
	const lon = Number.parseFloat((parts[1] ?? "").trim());
	if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "gps.position": GPS latitude out of range [-90,90]: ${value}`,
		);
	}
	if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "gps.position": GPS longitude out of range [-180,180]: ${value}`,
		);
	}
	return { lat, lon };
}

/**
 * Validate and map a FieldEdit list onto {@link ImageEditFields}. Keys not
 * applicable to image formats throw INVALID_EDIT_VALUE naming the key.
 */
export function parseImageFields(fields: FieldEdit[]): ImageEditFields {
	const out: ImageEditFields = {};
	for (const f of fields) {
		if (!IMAGE_KEYS.has(f.key)) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Field "${f.key}" is not applicable to image formats.`,
			);
		}
		switch (f.key) {
			case "author.name":
				out.artist = f.value;
				break;
			case "author.copyright":
				out.copyright = f.value;
				break;
			case "description":
				out.description = f.value;
				break;
			case "timestamp.original":
				out.dateTimeOriginal = toExifDateTime(f.key, f.value);
				break;
			case "timestamp.modified":
				out.dateTime = toExifDateTime(f.key, f.value);
				break;
			case "gps.position":
				out.gps = parseGps(f.value);
				break;
		}
	}
	return out;
}

/** Reconstruct the signed decimal a reader will recompute from our rationals. */
function gpsRoundTrip(decimal: number): number {
	const [deg, min, sec] = gpsRationals(decimal);
	const magnitude = deg[0] + min[0] / 60 + sec[0] / sec[1] / 3600;
	return decimal < 0 ? -magnitude : magnitude;
}

/**
 * Build the `user-edit` retained entries for image formats. Values mirror what
 * `inspect` re-derives from the written bytes (raw strings for text fields, the
 * EXIF datetime form for timestamps, `"lat, lon"` at 6 decimals for GPS), so the
 * receipt's retained list matches the post-edit report exactly.
 */
export function imageEditRetained(fields: ImageEditFields): RetainedEntry[] {
	const out: RetainedEntry[] = [];
	if (fields.description !== undefined) {
		out.push({
			id: "description.exif",
			category: "privacy",
			key: "description",
			label: "Image description",
			value: fields.description,
			retainReason: "user-edit",
		});
	}
	if (fields.artist !== undefined) {
		out.push({
			id: "author.name",
			category: "privacy",
			key: "author.name",
			label: "Author",
			value: fields.artist,
			retainReason: "user-edit",
		});
	}
	if (fields.copyright !== undefined) {
		out.push({
			id: "author.copyright",
			category: "privacy",
			key: "author.copyright",
			label: "Copyright",
			value: fields.copyright,
			retainReason: "user-edit",
		});
	}
	if (fields.dateTimeOriginal !== undefined) {
		out.push({
			id: "timestamp.original",
			category: "privacy",
			key: "timestamp.original",
			label: "Original date/time",
			value: fields.dateTimeOriginal,
			retainReason: "user-edit",
		});
	}
	if (fields.dateTime !== undefined) {
		out.push({
			id: "timestamp.modified",
			category: "privacy",
			key: "timestamp.modified",
			label: "Modification date/time",
			value: fields.dateTime,
			retainReason: "user-edit",
		});
	}
	if (fields.gps) {
		const latStr = gpsRoundTrip(fields.gps.lat).toFixed(6);
		const lonStr = gpsRoundTrip(fields.gps.lon).toFixed(6);
		out.push({
			id: "gps.position",
			category: "privacy",
			key: "gps.position",
			label: "GPS position",
			value: `${latStr}, ${lonStr}`,
			retainReason: "user-edit",
		});
	}
	return out;
}
