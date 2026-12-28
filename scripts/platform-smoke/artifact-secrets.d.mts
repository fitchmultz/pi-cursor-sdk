export declare const SECRET_PATTERNS: Array<[RegExp, string, string]>;
export declare function redactSecrets(text: unknown): string;
export declare function scanArtifactSecrets(path: string, content: string | Buffer): string[];
export declare function isStructuredArtifactViolation(violation: string): boolean;
export declare function structuredArtifactViolations(path: string, content: string | Buffer): string[];
export declare function isBinaryArtifactContent(value: unknown): boolean;
export declare function scanForSecrets(value: unknown): string[];
