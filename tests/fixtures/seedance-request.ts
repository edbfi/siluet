import type { CheckFetch } from "../../src/lib/server/providers/connection-check";
import { task } from "./poyo-video";
import { providerFixtureKeys } from "./provider-connections";
import { fetchSeedanceFixture } from "./seedance-preload";

const submit = "https://api.poyo.ai/api/generate/submit";
const balance = "https://api.poyo.ai/api/user/balance";
const status = `https://api.poyo.ai/api/generate/status/${task}`;

function refuse(): never {
	throw new Error("Unexpected Seedance fixture request.");
}

// Match the wire independently of the production builder, including order and duplicates.
function checkedBody(body: unknown) {
	if (typeof body !== "string" || body.length > 65536) refuse();
	const { prompt, duration, resolution } = JSON.parse(body)?.input ?? {};
	if (
		typeof prompt !== "string" ||
		!prompt ||
		prompt !== prompt.trim() ||
		Array.from(prompt).length > 10000 ||
		(duration !== 5 && duration !== 10) ||
		(resolution !== "720p" && resolution !== "1080p") ||
		body !==
			JSON.stringify({
				model: "seedance-1.0-pro",
				input: { prompt, duration, resolution, enable_safety_checker: false },
			})
	)
		refuse();
	return body;
}

function checkedHeaders(source: RequestInit["headers"], post: boolean) {
	const bearer = `Bearer ${providerFixtureKeys.poyo}`;
	const json = "application/json";
	if (source instanceof Headers) {
		const copy = new Headers(source);
		if (
			Array.from(copy).length !== (post ? 3 : 2) ||
			copy.get("authorization") !== bearer ||
			copy.get("accept") !== json ||
			(post && copy.get("content-type") !== json)
		)
			refuse();
		return copy;
	}
	// Only Connect uses a plain record.
	if (
		!source ||
		post ||
		Object.getPrototypeOf(source) !== Object.prototype ||
		Reflect.ownKeys(source).length !== 2 ||
		!Object.hasOwn(source, "Authorization") ||
		!Object.hasOwn(source, "Accept") ||
		Reflect.get(source, "Authorization") !== bearer ||
		Reflect.get(source, "Accept") !== json
	)
		refuse();
	return new Headers({ Authorization: bearer, Accept: json });
}

export const seedanceRequest: CheckFetch = async (url, init) => {
	const post = url === submit;
	if (!post && url !== balance && url !== status) refuse();
	const fields = ["method", "headers", "redirect", "signal"];
	if (post) fields.push("keepalive", "body");
	if (
		Object.getPrototypeOf(init) !== Object.prototype ||
		Reflect.ownKeys(init).length !== fields.length ||
		!fields.every((key) => Object.hasOwn(init, key))
	)
		refuse();
	const { method, headers, redirect, signal } = init;
	if (
		method !== (post ? "POST" : "GET") ||
		redirect !== "error" ||
		!(signal instanceof AbortSignal) ||
		(url !== balance && !(headers instanceof Headers)) ||
		(post && init.keepalive !== false)
	)
		refuse();
	const copy = checkedHeaders(headers, post);
	const payload = post ? { keepalive: false, body: checkedBody(init.body) } : {};
	if (signal.aborted) refuse();
	return fetchSeedanceFixture(url, {
		method,
		headers: copy,
		redirect,
		signal,
		credentials: "omit",
		proxy: false,
		...payload,
	});
};
