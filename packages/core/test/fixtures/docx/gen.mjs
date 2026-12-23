// Generate minimal but valid DOCX fixtures for the DOCX module tests.
// Run once on the Arch host: `node test/fixtures/docx/gen.mjs`.
// The .docx outputs are committed; this script is kept for regeneration.
//
// A minimal valid OPC package needs: [Content_Types].xml, _rels/.rels,
// word/document.xml, word/_rels/document.xml.rels, and (optionally) docProps.
// Each variant adds the parts that carry a specific metadata class, keyed by a
// searchable SENTINEL_* string so tests can assert both structural removal and
// raw-byte absence.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";

const HERE = dirname(fileURLToPath(import.meta.url));
// ZIP timestamps must fall in 1980-2099; use the earliest allowed instant so
// repacked fixtures never leak a real wall-clock time.
const FIXED_MTIME = new Date("1980-01-01T00:00:00Z");

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const CT_DEFAULT = {
	rels: "application/vnd.openxmlformats-package.relationships+xml",
	xml: "application/xml",
	jpeg: "image/jpeg",
};
const CT_OVERRIDE = {
	document: [
		"/word/document.xml",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
	],
	core: [
		"/docProps/core.xml",
		"application/vnd.openxmlformats-package.core-properties+xml",
	],
	app: [
		"/docProps/app.xml",
		"application/vnd.openxmlformats-officedocument.extended-properties+xml",
	],
	custom: [
		"/docProps/custom.xml",
		"application/vnd.openxmlformats-officedocument.custom-properties+xml",
	],
	comments: [
		"/word/comments.xml",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
	],
	settings: [
		"/word/settings.xml",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml",
	],
	people: [
		"/word/people.xml",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml",
	],
	header1: [
		"/word/header1.xml",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
	],
};

function contentTypes(overrideKeys, { jpeg = false } = {}) {
	const defaults = [
		`<Default Extension="rels" ContentType="${CT_DEFAULT.rels}"/>`,
		`<Default Extension="xml" ContentType="${CT_DEFAULT.xml}"/>`,
	];
	if (jpeg) {
		defaults.push(
			`<Default Extension="jpeg" ContentType="${CT_DEFAULT.jpeg}"/>`,
		);
	}
	const overrides = overrideKeys.map((k) => {
		const [part, type] = CT_OVERRIDE[k];
		return `<Override PartName="${part}" ContentType="${type}"/>`;
	});
	return (
		XML_DECL +
		`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.join("")}${overrides.join("")}</Types>`
	);
}

const REL_TYPE = {
	officeDocument:
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
	core: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
	app: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties",
	custom:
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties",
	comments:
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
	settings:
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings",
	people: "http://schemas.microsoft.com/office/2011/relationships/people",
	header:
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
	image:
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
};

function relationships(rels) {
	const body = rels
		.map(
			(r) =>
				`<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`,
		)
		.join("");
	return (
		XML_DECL +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
	);
}

// --- Part builders ---------------------------------------------------------

function coreXml({
	creator = "",
	lastModifiedBy = "",
	title = "",
	revision = "",
	created = "",
	modified = "",
} = {}) {
	const parts = [];
	if (creator) parts.push(`<dc:creator>${creator}</dc:creator>`);
	if (lastModifiedBy)
		parts.push(`<cp:lastModifiedBy>${lastModifiedBy}</cp:lastModifiedBy>`);
	if (title) parts.push(`<dc:title>${title}</dc:title>`);
	if (revision) parts.push(`<cp:revision>${revision}</cp:revision>`);
	if (created)
		parts.push(
			`<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>`,
		);
	if (modified)
		parts.push(
			`<dcterms:modified xsi:type="dcterms:W3CDTF">${modified}</dcterms:modified>`,
		);
	return (
		XML_DECL +
		`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${parts.join("")}</cp:coreProperties>`
	);
}

function appXml({
	application = "Microsoft Office Word",
	company = "",
	manager = "",
	totalTime = "",
	appVersion = "16.0000",
	template = "Normal.dotm",
} = {}) {
	const parts = [`<Application>${application}</Application>`];
	if (template) parts.push(`<Template>${template}</Template>`);
	if (totalTime) parts.push(`<TotalTime>${totalTime}</TotalTime>`);
	if (company) parts.push(`<Company>${company}</Company>`);
	if (manager) parts.push(`<Manager>${manager}</Manager>`);
	parts.push(`<AppVersion>${appVersion}</AppVersion>`);
	return (
		XML_DECL +
		`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${parts.join("")}</Properties>`
	);
}

function customXml() {
	return (
		XML_DECL +
		`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
		`<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="SENTINEL_CUSTOM_NAME"><vt:lpwstr>SENTINEL_CUSTOM_VALUE</vt:lpwstr></property>` +
		`</Properties>`
	);
}

const W_NS =
	'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const W15_NS =
	'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';

function documentXml(bodyInner) {
	return `${XML_DECL}<w:document ${W_NS}><w:body>${bodyInner}</w:body></w:document>`;
}

const PLAIN_BODY = `<w:p><w:r><w:t>BODY_TEXT_SENTINEL</w:t></w:r></w:p>`;

const TRACKED_BODY =
	`<w:p>` +
	`<w:ins w:id="1" w:author="SENTINEL_TC_AUTHOR" w:date="2020-01-01T00:00:00Z"><w:r><w:t>INSERTED_TEXT</w:t></w:r></w:ins>` +
	`<w:del w:id="2" w:author="SENTINEL_TC_AUTHOR2" w:date="2020-01-02T00:00:00Z"><w:r><w:delText>DELETED_TEXT</w:delText></w:r></w:del>` +
	`<w:r><w:t>KEPT_TEXT</w:t></w:r>` +
	`</w:p>`;

const COMMENT_BODY =
	`<w:p>` +
	`<w:commentRangeStart w:id="1"/>` +
	`<w:r><w:t>COMMENTED_TEXT</w:t></w:r>` +
	`<w:commentRangeEnd w:id="1"/>` +
	`<w:r><w:commentReference w:id="1"/></w:r>` +
	`</w:p>`;

function header1Xml() {
	return (
		XML_DECL +
		`<w:hdr ${W_NS}><w:p>` +
		`<w:ins w:id="9" w:author="SENTINEL_HEADER_AUTHOR" w:date="2020-03-03T00:00:00Z"><w:r><w:t>HEADER_INSERTED</w:t></w:r></w:ins>` +
		`</w:p></w:hdr>`
	);
}

function commentsXml() {
	return (
		XML_DECL +
		`<w:comments ${W_NS}>` +
		`<w:comment w:id="1" w:author="SENTINEL_COMMENT_AUTHOR" w:date="2020-01-01T00:00:00Z" w:initials="SC">` +
		`<w:p><w:r><w:t>COMMENT_BODY_TEXT</w:t></w:r></w:p>` +
		`</w:comment></w:comments>`
	);
}

function peopleXml() {
	return (
		XML_DECL +
		`<w15:people ${W_NS} ${W15_NS}>` +
		`<w15:person w15:author="SENTINEL_PERSON">` +
		`<w15:presenceInfo w15:providerId="None" w15:userId="SENTINEL_PERSON"/>` +
		`</w15:person></w15:people>`
	);
}

function settingsXml() {
	return (
		XML_DECL +
		`<w:settings ${W_NS}>` +
		`<w:rsids>` +
		`<w:rsidRoot w:val="SENTINEL_RSID"/>` +
		`<w:rsid w:val="00AB12CD"/>` +
		`<w:rsid w:val="SENTINEL_RSID"/>` +
		`</w:rsids></w:settings>`
	);
}

// --- Minimal EXIF JPEG (for embedded-media reporting) ----------------------

function asciiBytes(s) {
	const b = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i += 1) b[i] = s.charCodeAt(i);
	return b;
}

/** Build a tiny JPEG whose APP1 EXIF IFD0 carries a Make string. */
function exifJpeg(make) {
	const makeBytes = asciiBytes(`${make}\0`);
	// TIFF: header(8) + IFD0(count=1, one entry, next=0) + data area (Make).
	const ifdCount = 1;
	const ifdSize = 2 + 12 * ifdCount + 4;
	const dataOffset = 8 + ifdSize;
	const tiff = new Uint8Array(dataOffset + makeBytes.length);
	const dv = new DataView(tiff.buffer);
	tiff[0] = 0x49; // 'I'
	tiff[1] = 0x49; // 'I' little-endian
	dv.setUint16(2, 0x002a, true);
	dv.setUint32(4, 8, true); // IFD0 at offset 8
	dv.setUint16(8, ifdCount, true);
	// Entry: tag=0x010F (Make), type=2 (ASCII), count=len, valueOffset=dataOffset
	dv.setUint16(10, 0x010f, true);
	dv.setUint16(12, 2, true);
	dv.setUint32(14, makeBytes.length, true);
	dv.setUint32(18, dataOffset, true);
	dv.setUint32(22, 0, true); // next IFD = 0
	tiff.set(makeBytes, dataOffset);

	const identifier = asciiBytes("Exif\0\0");
	const payload = new Uint8Array(identifier.length + tiff.length);
	payload.set(identifier, 0);
	payload.set(tiff, identifier.length);

	const segLen = payload.length + 2;
	const app1 = new Uint8Array(4 + payload.length);
	app1[0] = 0xff;
	app1[1] = 0xe1;
	app1[2] = (segLen >> 8) & 0xff;
	app1[3] = segLen & 0xff;
	app1.set(payload, 4);

	// SOI + APP1 + EOI is enough for ExifReader to read the APP1 metadata.
	const soi = new Uint8Array([0xff, 0xd8]);
	const eoi = new Uint8Array([0xff, 0xd9]);
	const out = new Uint8Array(soi.length + app1.length + eoi.length);
	out.set(soi, 0);
	out.set(app1, soi.length);
	out.set(eoi, soi.length + app1.length);
	return out;
}

// --- Package assembly ------------------------------------------------------

function zipDocx(files) {
	const zippable = {};
	for (const [name, data] of Object.entries(files)) {
		const bytes = typeof data === "string" ? strToU8(data) : data;
		zippable[name] = [bytes, { mtime: FIXED_MTIME, level: 6 }];
	}
	return zipSync(zippable);
}

function write(name, files) {
	const bytes = zipDocx(files);
	const path = join(HERE, name);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, bytes);
	console.log(
		`wrote ${name} (${bytes.length} bytes, ${Object.keys(files).length} parts)`,
	);
}

// core-props.docx
write("core-props.docx", {
	"[Content_Types].xml": contentTypes(["document", "core", "app"]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
		{ id: "rId2", type: REL_TYPE.core, target: "docProps/core.xml" },
		{ id: "rId3", type: REL_TYPE.app, target: "docProps/app.xml" },
	]),
	"word/document.xml": documentXml(PLAIN_BODY),
	"word/_rels/document.xml.rels": relationships([]),
	"docProps/core.xml": coreXml({
		creator: "SENTINEL_CREATOR",
		lastModifiedBy: "SENTINEL_LASTMODBY",
		title: "DOC_TITLE",
		revision: "3",
		created: "2020-01-01T00:00:00Z",
		modified: "2020-06-01T00:00:00Z",
	}),
	"docProps/app.xml": appXml({ company: "SENTINEL_COMPANY", totalTime: "123" }),
});

// tracked-changes.docx (document + header part both carry authors)
write("tracked-changes.docx", {
	"[Content_Types].xml": contentTypes(["document", "core", "app", "header1"]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
		{ id: "rId2", type: REL_TYPE.core, target: "docProps/core.xml" },
		{ id: "rId3", type: REL_TYPE.app, target: "docProps/app.xml" },
	]),
	"word/document.xml": documentXml(TRACKED_BODY),
	"word/_rels/document.xml.rels": relationships([
		{ id: "rId10", type: REL_TYPE.header, target: "header1.xml" },
	]),
	"word/header1.xml": header1Xml(),
	"docProps/core.xml": coreXml({ creator: "SENTINEL_CREATOR" }),
	"docProps/app.xml": appXml(),
});

// comments.docx (comments.xml + people.xml + refs in document.xml)
write("comments.docx", {
	"[Content_Types].xml": contentTypes([
		"document",
		"core",
		"app",
		"comments",
		"people",
	]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
		{ id: "rId2", type: REL_TYPE.core, target: "docProps/core.xml" },
		{ id: "rId3", type: REL_TYPE.app, target: "docProps/app.xml" },
	]),
	"word/document.xml": documentXml(COMMENT_BODY),
	"word/_rels/document.xml.rels": relationships([
		{ id: "rId11", type: REL_TYPE.comments, target: "comments.xml" },
		{ id: "rId12", type: REL_TYPE.people, target: "people.xml" },
	]),
	"word/comments.xml": commentsXml(),
	"word/people.xml": peopleXml(),
	"docProps/core.xml": coreXml({ creator: "SENTINEL_CREATOR" }),
	"docProps/app.xml": appXml(),
});

// rsids.docx (settings.xml with rsids)
write("rsids.docx", {
	"[Content_Types].xml": contentTypes(["document", "core", "app", "settings"]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
		{ id: "rId2", type: REL_TYPE.core, target: "docProps/core.xml" },
		{ id: "rId3", type: REL_TYPE.app, target: "docProps/app.xml" },
	]),
	"word/document.xml": documentXml(PLAIN_BODY),
	"word/_rels/document.xml.rels": relationships([
		{ id: "rId13", type: REL_TYPE.settings, target: "settings.xml" },
	]),
	"word/settings.xml": settingsXml(),
	"docProps/core.xml": coreXml({ creator: "SENTINEL_CREATOR" }),
	"docProps/app.xml": appXml(),
});

// custom-props.docx
write("custom-props.docx", {
	"[Content_Types].xml": contentTypes(["document", "core", "app", "custom"]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
		{ id: "rId2", type: REL_TYPE.core, target: "docProps/core.xml" },
		{ id: "rId3", type: REL_TYPE.app, target: "docProps/app.xml" },
		{ id: "rId4", type: REL_TYPE.custom, target: "docProps/custom.xml" },
	]),
	"word/document.xml": documentXml(PLAIN_BODY),
	"word/_rels/document.xml.rels": relationships([]),
	"docProps/core.xml": coreXml({ creator: "SENTINEL_CREATOR" }),
	"docProps/app.xml": appXml(),
	"docProps/custom.xml": customXml(),
});

// everything.docx (all classes + embedded EXIF JPEG)
write("everything.docx", {
	"[Content_Types].xml": contentTypes(
		[
			"document",
			"core",
			"app",
			"custom",
			"comments",
			"people",
			"settings",
			"header1",
		],
		{ jpeg: true },
	),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
		{ id: "rId2", type: REL_TYPE.core, target: "docProps/core.xml" },
		{ id: "rId3", type: REL_TYPE.app, target: "docProps/app.xml" },
		{ id: "rId4", type: REL_TYPE.custom, target: "docProps/custom.xml" },
	]),
	"word/document.xml": documentXml(
		`${TRACKED_BODY + COMMENT_BODY}<w:p><w:r><w:drawing/></w:r></w:p>`,
	),
	"word/_rels/document.xml.rels": relationships([
		{ id: "rId10", type: REL_TYPE.header, target: "header1.xml" },
		{ id: "rId11", type: REL_TYPE.comments, target: "comments.xml" },
		{ id: "rId12", type: REL_TYPE.people, target: "people.xml" },
		{ id: "rId13", type: REL_TYPE.settings, target: "settings.xml" },
		{ id: "rId14", type: REL_TYPE.image, target: "media/image1.jpeg" },
	]),
	"word/header1.xml": header1Xml(),
	"word/comments.xml": commentsXml(),
	"word/people.xml": peopleXml(),
	"word/settings.xml": settingsXml(),
	"word/media/image1.jpeg": exifJpeg("SENTINEL_MEDIA_CAM"),
	"docProps/core.xml": coreXml({
		creator: "SENTINEL_CREATOR",
		lastModifiedBy: "SENTINEL_LASTMODBY",
		title: "DOC_TITLE",
		revision: "5",
		created: "2020-01-01T00:00:00Z",
		modified: "2020-06-01T00:00:00Z",
	}),
	"docProps/app.xml": appXml({
		company: "SENTINEL_COMPANY",
		manager: "SENTINEL_MANAGER",
		totalTime: "999",
	}),
	"docProps/custom.xml": customXml(),
});

// clean.docx (baseline: no identity, no comments/tracked changes; docProps omitted)
write("clean.docx", {
	"[Content_Types].xml": contentTypes(["document"]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
	]),
	"word/document.xml": documentXml(PLAIN_BODY),
	"word/_rels/document.xml.rels": relationships([]),
});

// malformed/not-a-zip.bin
{
	const path = join(HERE, "malformed", "not-a-zip.bin");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, Buffer.from("this is not a zip file at all\n"));
	console.log("wrote malformed/not-a-zip.bin");
}

// malformed/zip-without-document.docx (valid Wordprocessing OPC package with
// its declared word/document.xml part missing)
write("malformed/zip-without-document.docx", {
	"[Content_Types].xml": contentTypes(["document"]),
	"_rels/.rels": relationships([
		{ id: "rId1", type: REL_TYPE.officeDocument, target: "word/document.xml" },
	]),
	"readme.txt": "no word/document.xml here",
});

console.log("done");
