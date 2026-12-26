import assert from "node:assert/strict";

export async function latestPublishedRelease(repository, token) {
	assert.ok(token, "GH_TOKEN is required to fetch the latest published release");
	const path = `/repos/${repository}/releases/latest`;
	const response = await fetch(`https://api.github.com${path}`, {
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${token}`,
			"X-GitHub-Api-Version": "2022-11-28",
		},
	});
	assert.ok(response.ok, `GitHub release request failed: ${response.status} ${path}`);
	return response.json();
}
