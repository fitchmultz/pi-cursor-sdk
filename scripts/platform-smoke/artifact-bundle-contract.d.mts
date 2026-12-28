export declare const PLATFORM_ARTIFACT_BUNDLE_START: "PLATFORM_LIVE_BUNDLE_JSON_START";
export declare const PLATFORM_ARTIFACT_BUNDLE_END: "PLATFORM_LIVE_BUNDLE_JSON_END";
export declare const PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER: "PLATFORM_LIVE_BUNDLE_FILE_JSON=";
export declare const PLATFORM_ARTIFACT_BUNDLE_PATH: ".platform-artifact-bundle.gz";

export declare const MAX_BUNDLE_FILE_BYTES: number;
export declare const MAX_COMPRESSED_BUNDLE_BYTES: number;
export declare const MAX_INFLATED_BUNDLE_JSON_BYTES: number;
export declare const MAX_BUNDLE_FILE_COUNT: number;
export declare const MAX_BUNDLE_AGGREGATE_BYTES: number;
export declare const MAX_BUNDLE_PATH_BYTES: number;
export declare const MAX_BUNDLE_PATH_COMPONENTS: number;

export declare function decodeCanonicalBase64(value: unknown, exactDecodedSize: number): Buffer | undefined;
export declare function isCanonicalPlatformBundlePath(path: unknown): boolean;
