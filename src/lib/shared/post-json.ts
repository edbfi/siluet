/** Post JSON to one of Siluet's own routes. A string is an already serialized body. */
export const postJson = (path: string, body: object | string) =>
	fetch(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
