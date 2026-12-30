import type { Stats } from "node:fs";
import type { writeExtractedFilesAnchored } from "./artifact-anchored-extract.mjs";

export type Identity = {
	dev: number | bigint;
	ino: number | bigint;
};

export type Directory = {
	path: string;
	stat: Stats;
	descriptor: number;
	immutable: boolean;
	created: boolean;
};

export type DirectorySnapshot = Omit<Directory, "descriptor"> & {
	descriptor?: number;
};

export type Report = (path: string, parents: undefined, root: string) => void;
export type Files = Parameters<typeof writeExtractedFilesAnchored>[1];
export type FileSnapshot =
	| {
			ok: true;
			content: Buffer;
	  }
	| {
			ok: false;
			reason: string;
			size?: number;
	  };

export declare function reverifyDirectory(directory: DirectorySnapshot): boolean;
export declare function reverifyDirectories(directories: Directory[]): boolean;
export declare function openRegularFileNoFollow(path: string, parentDirectories?: Directory[]): number;
export declare function boundedFileSnapshot(
	path: string,
	maxBytes?: number,
	parentDirectories?: Directory[],
): FileSnapshot;
export declare function openTrustedDirectory(
	path: string,
	options?: {
		immutable?: boolean;
		created?: boolean;
	},
): Directory;
export declare function walkArtifactTree(
	root: string,
	handlers: {
		directoryRead: Report;
		fileRead: Report;
		nonRegular: Report;
		file: (path: string, parents: Directory[], root: string) => void;
	},
): void;
export declare function writeExtractedFiles(outputDir: string, files: Files): string;
export declare function writeBundleSpillFile(path: string, content: Uint8Array): void;
export declare function writeAtomicUtf8FileSync(outPath: string, content: string): void;
