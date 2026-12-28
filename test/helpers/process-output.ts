import { Console } from "node:console";
import { vi } from "vitest";

export function collectOutput(backpressure = false): {
	stdout: Buffer[];
	stderr: Buffer[];
	restore: () => void;
} {
	const originalConsole = globalThis.console;
	globalThis.console = new Console({ stdout: process.stdout, stderr: process.stderr, colorMode: false });
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	const spies = (
		[
			[process.stdout, stdout],
			[process.stderr, stderr],
		] as const
	).map(([stream, chunks]) =>
		vi
			.spyOn(stream, "write")
			.mockImplementation(
				(
					chunk: string | Uint8Array,
					encoding?: BufferEncoding | ((error?: Error | null) => void),
					callback?: (error?: Error | null) => void,
				) => {
					chunks.push(
						typeof chunk === "string"
							? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8")
							: Buffer.from(chunk),
					);
					(typeof encoding === "function" ? encoding : callback)?.();
					return !backpressure;
				},
			),
	);
	return {
		stdout,
		stderr,
		restore(): void {
			for (const spy of spies) {
				spy.mockRestore();
			}
			globalThis.console = originalConsole;
		},
	};
}
