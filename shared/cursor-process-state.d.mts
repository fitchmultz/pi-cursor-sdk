export declare function processState<T>(key: string, init: () => T, isValid: (value: unknown) => value is T): T;
