import { scrubSensitiveText } from "../../shared/cursor-sensitive-text.mjs";

/**
 * @typedef {string | null | undefined} SecretInput
 */

/**
 * @param {string} prefix
 * @returns {(message: string, secrets?: SecretInput | readonly SecretInput[]) => never}
 */
export function createScriptFail(prefix) {
	return (message, secrets = []) => {
		const secretList = Array.isArray(secrets) ? secrets : [secrets];
		let scrubbed = scrubSensitiveText(message);
		for (const secret of secretList) {
			if (typeof secret === "string" && secret.length > 0) {
				scrubbed = scrubSensitiveText(scrubbed, secret);
			}
		}
		console.error(`${prefix}: ${scrubbed}`);
		process.exit(1);
	};
}
