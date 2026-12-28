export function makeCursorSdkStallCutReason(
	frame = "/repo/node_modules/@cursor/sdk/dist/esm/110.js:1:1",
): DOMException {
	const reason = new DOMException("the stall detector cut the stream: no activity for 25 ms", "AbortError");
	reason.stack = `${reason.name}: ${reason.message}\n    at ${frame}`;
	return Object.defineProperty(reason, "cursorStallCut", { value: true });
}

/** Shape exercised against the installed vendored transport by the transport contract test. */
export function makeCursorSdkStallCutConnectError(
	frame?: string,
): Error & { name: string; code: number; rawMessage: string } {
	const reason = makeCursorSdkStallCutReason(frame);
	return Object.assign(new Error(`[canceled] ${reason.message}`, { cause: reason }), {
		name: "ConnectError",
		code: 1,
		rawMessage: reason.message,
	});
}

export function makeWindowsCursorSdkStallCutConnectError(): Error & {
	name: string;
	code: number;
	rawMessage: string;
} {
	return makeCursorSdkStallCutConnectError(String.raw`C:\repo\node_modules\@cursor\sdk\dist\esm\110.js:1:1`);
}
