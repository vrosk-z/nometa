import type { CleanOptions, CleanReceipt, MetadataReport } from "@maralys/core";

export type WorkerRequest =
	| { kind: "inspect"; id: string; file: File }
	| { kind: "clean"; id: string; file: File; options?: CleanOptions }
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
	  }
	| { kind: "zipped"; id: string; bytes: Uint8Array }
	| { kind: "error"; id: string; code: string; message: string };
