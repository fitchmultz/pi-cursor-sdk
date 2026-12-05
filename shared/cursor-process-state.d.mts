export interface CursorProcessStateOptions<T> {
	matches?: (value: unknown) => value is T;
	mirrorProcess?: boolean;
}

export declare function processState<T>(
	key: string,
	init: () => T,
	options?: ((value: unknown) => value is T) | CursorProcessStateOptions<T>,
): T;
