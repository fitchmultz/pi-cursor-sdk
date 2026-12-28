export type Check = {
	id: string;
	fn: () => boolean;
	error?: string | undefined;
};

export type AssertionCheckResult = {
	id: string;
	ok: boolean;
	error?: string | undefined;
};

export type AssertionsReport = {
	ok: boolean;
	checks: AssertionCheckResult[];
	writtenAt: string;
};

export declare function runAssertions(dir: string, checks: Check[]): AssertionsReport;
export declare function parseJSONL(path: string): unknown[];
export declare function findSessionJSONL(sessionDir: string): string | null;
export declare function assertContains(text: string, substring: string, id: string): Check;
export declare function assertFileExists(path: string, id: string): Check;
export declare function assertJSONLToolCalls(jsonlPath: string, expectedTools: Array<{ name: string }>): Check;
