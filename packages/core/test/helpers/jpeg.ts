/**
 * Synthetic JPEG builders for tests. We construct every byte so invariants are
 * exactly assertable: known EXIF/GPS/orientation/sentinel values, a controlled
 * scan tail, and optional ICC / COM / unknown-APPn segments.
 *
 * The EXIF block is a hand-built little-endian TIFF with IFD0, an Exif SubIFD,
 * and (optionally) a GPS IFD, wired together with the standard pointer tags so
 * ExifReader parses it the same way it would a camera file.
 */

const LE = true;

type IfdTypeName = "BYTE" | "ASCII" | "SHORT" | "LONG" | "RATIONAL";

const TYPE_CODE: Record<IfdTypeName, number> = {
	BYTE: 1,
	ASCII: 2,
	SHORT: 3,
	LONG: 4,
	RATIONAL: 5,
};
const TYPE_SIZE: Record<IfdTypeName, number> = {
	BYTE: 1,
	ASCII: 1,
	SHORT: 2,
	LONG: 4,
	RATIONAL: 8,
};

interface Entry {
	tag: number;
	type: IfdTypeName;
	/** ASCII: the string (null terminator added). Otherwise numeric values;
	 *  RATIONAL is a flat [num, den, num, den, ...] list. */
	data: string | number[];
}

function entryCount(e: Entry): number {
	if (e.type === "ASCII") {
		return (e.data as string).length + 1;
	}
	const nums = e.data as number[];
	return e.type === "RATIONAL" ? nums.length / 2 : nums.length;
}

/** Serialize an entry's value bytes (the actual data, not the IFD slot). */
function entryPayload(e: Entry): Uint8Array {
	if (e.type === "ASCII") {
		const s = e.data as string;
		const buf = new Uint8Array(s.length + 1);
		for (let i = 0; i < s.length; i += 1) {
			buf[i] = s.charCodeAt(i);
		}
		buf[s.length] = 0;
		return buf;
	}
	const nums = e.data as number[];
	const buf = new Uint8Array(entryCount(e) * TYPE_SIZE[e.type]);
	const dv = new DataView(buf.buffer);
	if (e.type === "BYTE") {
		nums.forEach((n, i) => {
			buf[i] = n & 0xff;
		});
	} else if (e.type === "SHORT") {
		nums.forEach((n, i) => {
			dv.setUint16(i * 2, n, LE);
		});
	} else if (e.type === "LONG") {
		nums.forEach((n, i) => {
			dv.setUint32(i * 4, n, LE);
		});
	} else {
		// RATIONAL: pairs of LONGs.
		nums.forEach((n, i) => {
			dv.setUint32(i * 4, n, LE);
		});
	}
	return buf;
}

function ifdByteSize(entryCountN: number): number {
	return 2 + 12 * entryCountN + 4;
}

/**
 * Write one IFD at `ifdOffset`. External data (payloads > 4 bytes) is appended
 * to `dataChunks` starting at absolute `dataCursor`; returns the advanced
 * cursor. Offsets are relative to the TIFF start.
 */
function writeIfd(
	entries: Entry[],
	dataCursorStart: number,
	dataChunks: Uint8Array[],
): { ifd: Uint8Array; dataCursorEnd: number } {
	const ifd = new Uint8Array(ifdByteSize(entries.length));
	const dv = new DataView(ifd.buffer);
	dv.setUint16(0, entries.length, LE);
	let dataCursor = dataCursorStart;

	entries.forEach((e, i) => {
		const base = 2 + i * 12;
		dv.setUint16(base, e.tag, LE);
		dv.setUint16(base + 2, TYPE_CODE[e.type], LE);
		dv.setUint32(base + 4, entryCount(e), LE);
		const payload = entryPayload(e);
		if (payload.length <= 4) {
			for (let b = 0; b < payload.length; b += 1) {
				ifd[base + 8 + b] = payload[b] as number;
			}
		} else {
			dv.setUint32(base + 8, dataCursor, LE);
			const padded =
				payload.length % 2 === 0
					? payload
					: (() => {
							const p = new Uint8Array(payload.length + 1);
							p.set(payload);
							return p;
						})();
			dataChunks.push(padded);
			dataCursor += padded.length;
		}
	});
	// next-IFD offset = 0
	dv.setUint32(2 + entries.length * 12, 0, LE);
	return { ifd, dataCursorEnd: dataCursor };
}

export interface ExifOptions {
	make?: string;
	model?: string;
	software?: string;
	dateTime?: string;
	dateTimeOriginal?: string;
	artist?: string;
	serial?: string;
	orientation?: number;
	gps?: { latDeg: [number, number, number]; lonDeg: [number, number, number] };
}

/** Build the APP1 EXIF payload (identifier + TIFF). */
function buildExifPayload(opts: ExifOptions): Uint8Array {
	const ifd0: Entry[] = [];
	if (opts.make) ifd0.push({ tag: 0x010f, type: "ASCII", data: opts.make });
	if (opts.model) ifd0.push({ tag: 0x0110, type: "ASCII", data: opts.model });
	if (opts.orientation !== undefined) {
		ifd0.push({ tag: 0x0112, type: "SHORT", data: [opts.orientation] });
	}
	if (opts.software) {
		ifd0.push({ tag: 0x0131, type: "ASCII", data: opts.software });
	}
	if (opts.dateTime) {
		ifd0.push({ tag: 0x0132, type: "ASCII", data: opts.dateTime });
	}
	if (opts.artist) ifd0.push({ tag: 0x013b, type: "ASCII", data: opts.artist });

	const exifSub: Entry[] = [];
	if (opts.dateTimeOriginal) {
		exifSub.push({ tag: 0x9003, type: "ASCII", data: opts.dateTimeOriginal });
	}
	if (opts.serial) {
		// 0xA431 BodySerialNumber (ExifReader names it *SerialNumber-matching).
		exifSub.push({ tag: 0xa431, type: "ASCII", data: opts.serial });
	}

	const gps: Entry[] = [];
	if (opts.gps) {
		gps.push({ tag: 0x0001, type: "ASCII", data: "N" });
		gps.push({
			tag: 0x0002,
			type: "RATIONAL",
			data: [
				opts.gps.latDeg[0],
				1,
				opts.gps.latDeg[1],
				1,
				opts.gps.latDeg[2],
				1,
			],
		});
		gps.push({ tag: 0x0003, type: "ASCII", data: "E" });
		gps.push({
			tag: 0x0004,
			type: "RATIONAL",
			data: [
				opts.gps.lonDeg[0],
				1,
				opts.gps.lonDeg[1],
				1,
				opts.gps.lonDeg[2],
				1,
			],
		});
	}

	// Add pointer tags to IFD0 only when the target IFD has entries.
	const hasExif = exifSub.length > 0;
	const hasGps = gps.length > 0;

	// Compute offsets (relative to TIFF start). Order: IFD0, ExifSub, GPS.
	const ifd0Count = ifd0.length + (hasExif ? 1 : 0) + (hasGps ? 1 : 0);
	const ifd0Offset = 8;
	const exifOffset = ifd0Offset + ifdByteSize(ifd0Count);
	const gpsOffset = exifOffset + (hasExif ? ifdByteSize(exifSub.length) : 0);
	const dataStart = gpsOffset + (hasGps ? ifdByteSize(gps.length) : 0);

	if (hasExif) ifd0.push({ tag: 0x8769, type: "LONG", data: [exifOffset] });
	if (hasGps) ifd0.push({ tag: 0x8825, type: "LONG", data: [gpsOffset] });

	// TIFF header.
	const header = new Uint8Array(8);
	const hdv = new DataView(header.buffer);
	header[0] = 0x49; // 'I'
	header[1] = 0x49; // 'I' (little-endian)
	hdv.setUint16(2, 0x002a, LE);
	hdv.setUint32(4, ifd0Offset, LE);

	const dataChunks: Uint8Array[] = [];
	let cursor = dataStart;
	const w0 = writeIfd(ifd0, cursor, dataChunks);
	cursor = w0.dataCursorEnd;
	let exifBytes: Uint8Array = new Uint8Array(0);
	if (hasExif) {
		const w = writeIfd(exifSub, cursor, dataChunks);
		exifBytes = w.ifd;
		cursor = w.dataCursorEnd;
	}
	let gpsBytes: Uint8Array = new Uint8Array(0);
	if (hasGps) {
		const w = writeIfd(gps, cursor, dataChunks);
		gpsBytes = w.ifd;
		cursor = w.dataCursorEnd;
	}

	const dataArea = concat(dataChunks);
	const tiff = concat([header, w0.ifd, exifBytes, gpsBytes, dataArea]);

	const identifier = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
	return concat([identifier, tiff]);
}

function concat(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((n, p) => n + p.length, 0);
	const out = new Uint8Array(total);
	let pos = 0;
	for (const p of parts) {
		out.set(p, pos);
		pos += p.length;
	}
	return out;
}

/** Wrap a payload as an APPn/COM marker segment (length includes itself). */
function markerSegment(marker: number, payload: Uint8Array): Uint8Array {
	const segLen = payload.length + 2;
	if (segLen > 0xffff) {
		throw new Error("segment payload too large for a single marker");
	}
	const seg = new Uint8Array(4 + payload.length);
	seg[0] = 0xff;
	seg[1] = marker;
	seg[2] = (segLen >> 8) & 0xff;
	seg[3] = segLen & 0xff;
	seg.set(payload, 4);
	return seg;
}

function ascii(s: string): Uint8Array {
	const b = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i += 1) b[i] = s.charCodeAt(i);
	return b;
}

/** Minimal but well-formed ICC profile payload for an APP2 segment (0 tags). */
function buildIccPayload(): Uint8Array {
	const profile = new Uint8Array(132); // 128-byte header + 4-byte tag count(0)
	const dv = new DataView(profile.buffer);
	dv.setUint32(0, profile.length, false); // profile size (big-endian)
	// 'acsp' signature at offset 36.
	profile[36] = 0x61;
	profile[37] = 0x63;
	profile[38] = 0x73;
	profile[39] = 0x70;
	// tag count already 0 at offset 128.
	const marker = ascii("ICC_PROFILE\0");
	const payload = new Uint8Array(marker.length + 2 + profile.length);
	payload.set(marker, 0);
	payload[marker.length] = 1; // chunk number
	payload[marker.length + 1] = 1; // chunk total
	payload.set(profile, marker.length + 2);
	return payload;
}

const JFIF_PAYLOAD = concat([
	ascii("JFIF\0"),
	new Uint8Array([0x01, 0x02, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
]);

// Minimal structural segments. Content need not decode; lengths must be exact.
function structuralSegment(marker: number, payloadLen: number): Uint8Array {
	const payload = new Uint8Array(payloadLen);
	for (let i = 0; i < payloadLen; i += 1) payload[i] = i & 0xff;
	return markerSegment(marker, payload);
}

export interface JpegBuildOptions {
	exif?: ExifOptions;
	icc?: boolean;
	comment?: string;
	unknownApp?: { marker: number; payload: string };
	/** Scan bytes (SOS payload + entropy data). Kept opaque and byte-exact. */
	scan?: Uint8Array;
}

/**
 * Assemble a full synthetic JPEG:
 * SOI, APP0(JFIF), [APP1 EXIF], [APP2 ICC], [unknown APPn], [COM],
 * DQT, SOF0, DHT, SOS + scan, EOI.
 */
export function buildJpeg(opts: JpegBuildOptions = {}): Uint8Array {
	const parts: Uint8Array[] = [];
	parts.push(new Uint8Array([0xff, 0xd8])); // SOI
	parts.push(markerSegment(0xe0, JFIF_PAYLOAD)); // APP0 JFIF
	if (opts.exif) {
		parts.push(markerSegment(0xe1, buildExifPayload(opts.exif)));
	}
	if (opts.icc) {
		parts.push(markerSegment(0xe2, buildIccPayload()));
	}
	if (opts.unknownApp) {
		parts.push(
			markerSegment(opts.unknownApp.marker, ascii(opts.unknownApp.payload)),
		);
	}
	if (opts.comment !== undefined) {
		parts.push(markerSegment(0xfe, ascii(opts.comment)));
	}
	parts.push(structuralSegment(0xdb, 67)); // DQT (1 table)
	parts.push(structuralSegment(0xc0, 17)); // SOF0 (baseline, dummy)
	parts.push(structuralSegment(0xc4, 20)); // DHT (dummy)

	// SOS: FF DA + length + header. Scan data + EOI follow, outside the length.
	const sosHeader = new Uint8Array([0x00, 0x01, 0x01, 0x00, 0x3f, 0x00]);
	parts.push(markerSegment(0xda, sosHeader));
	const scan =
		opts.scan ?? new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
	parts.push(scan);
	parts.push(new Uint8Array([0xff, 0xd9])); // EOI

	return concat(parts);
}

/** Find a needle byte sequence in a buffer (for sentinel-absence assertions). */
export function bufferContains(haystack: Uint8Array, needle: string): boolean {
	const n = ascii(needle);
	if (n.length === 0) return true;
	outer: for (let i = 0; i + n.length <= haystack.length; i += 1) {
		for (let j = 0; j < n.length; j += 1) {
			if (haystack[i + j] !== n[j]) continue outer;
		}
		return true;
	}
	return false;
}
