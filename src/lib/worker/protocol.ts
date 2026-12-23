import type {
	CleanOptions,
	CleanReceipt,
	FieldEdit,
	MetadataReport,
} from "@nometa/core";

export type WorkerRequest =
	| { kind: "inspect"; id: string; file: File }
	| { kind: "clean"; id: string; file: File; options?: CleanOptions }
	| {
			kind: "edit";
			id: string;
			file: File;
			fields: FieldEdit[];
			options?: CleanOptions;
	  }
	| {
			kind: "zip";
			id: string;
			files: Array<{ name: string; bytes: Uint8Array }>;
	  };

export type WorkerResponse =
	| { kind: "inspected"; id: string; report: MetadataReport }
	| {
			kind: "cleaned";
			id: string;
			bytes: Uint8Array;
			receipt: CleanReceipt;
			report: MetadataReport;
	  }
	| {
			kind: "edited";
			id: string;
			bytes: ArrayBuffer;
			receipt: CleanReceipt;
			report: MetadataReport;
	  }
	| { kind: "zipped"; id: string; bytes: Uint8Array }
	| { kind: "error"; id: string; code: string; message: string };
