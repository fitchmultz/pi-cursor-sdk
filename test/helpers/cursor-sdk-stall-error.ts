export function makeCursorSdkStallCutReason() {
	const reason = new DOMException("the stall detector cut the stream: no activity for 25 ms", "AbortError");
	reason.stack = `${reason.name}: ${reason.message}\n    at /repo/node_modules/@cursor/sdk/dist/esm/110.js:1:1`;
	return Object.defineProperty(reason, "cursorStallCut", { value: true });
}

/** Shape exercised against the installed vendored transport by the transport contract test. */
export function makeCursorSdkStallCutConnectError() {
	const reason = makeCursorSdkStallCutReason();
	return Object.assign(new Error(`[canceled] ${reason.message}`, { cause: reason }), {
		name: "ConnectError",
		code: 1,
		rawMessage: reason.message,
	});
}
