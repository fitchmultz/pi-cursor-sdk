export interface CursorProcessStateOptions {
	mirrorProcess?: boolean;
}

export declare function processState<T>(
	key: string,
	init: () => T,
	options?: CursorProcessStateOptions,
): T;
