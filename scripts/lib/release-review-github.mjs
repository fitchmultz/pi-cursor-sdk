import assert from "node:assert/strict";

/**
 * @typedef {Record<string, unknown> & { draft: boolean, prerelease: boolean, tag_name: string }} PublishedGitHubRelease
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} repository
 * @param {string | undefined} token
 * @returns {Promise<PublishedGitHubRelease>}
 */
export async function latestPublishedRelease(repository, token) {
	assert.ok(
		typeof token === "string" && token.length > 0,
		"GH_TOKEN is required to fetch the latest published release",
	);
	const path = `/repos/${repository}/releases/latest`;
	const response = await fetch(`https://api.github.com${path}`, {
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${token}`,
			"X-GitHub-Api-Version": "2022-11-28",
		},
	});
	assert.ok(response.ok, `GitHub release request failed: ${response.status} ${path}`);
	/** @type {unknown} */
	const body = await response.json();
	assert.ok(
		isRecord(body) &&
			typeof body["draft"] === "boolean" &&
			typeof body["prerelease"] === "boolean" &&
			typeof body["tag_name"] === "string",
		`Unexpected GitHub release payload from ${path}`,
	);
	return {
		...body,
		draft: body["draft"],
		prerelease: body["prerelease"],
		tag_name: body["tag_name"],
	};
}
