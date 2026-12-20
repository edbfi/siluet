import {
	isTaskId,
	statusTimeoutMs,
	submitTimeoutMs,
} from "../../src/lib/server/providers/image-job";

const route = "https://api.toapis.com/v1/videos/generations";

async function request(url: string, init: RequestInit) {
	const read = globalThis.fetch;
	if (Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) !== read)
		throw new Error("Missing provider fixture transport.");
	const signal = AbortSignal.timeout(init.method === "POST" ? submitTimeoutMs : statusTimeoutMs);
	return read(url, { ...init, credentials: "omit", redirect: "error", signal });
}

// Only the disposable qualification build supplies these callbacks to the adapter.
export const happyWanPairCallbacks = {
	respond(body: unknown) {
		return request(route, {
			method: "POST",
			headers: { Accept: "application/json", "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	},
	async status(taskId: string) {
		if (!isTaskId(taskId)) throw new Error("Unexpected fixture task ID.");
		return request(`${route}/${taskId}`, {
			method: "GET",
			headers: { Accept: "application/json" },
		});
	},
};
