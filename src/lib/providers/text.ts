import type { DriverContext } from "../core/driver";
import { isObject } from "../core/json";
import { postJson, request } from "./http";

const path = "/chat/completions";

export function includesTextEndpoint(url: URL) {
	return url.pathname.replace(/\/+$/, "").toLowerCase().endsWith(path);
}

/** One OpenAI-compatible text request. Error bodies may contain the key or the prompt. */
export async function complete(
	context: DriverContext,
	base: string,
	model: string,
	messages: { role: string; content: string }[],
): Promise<{ content: string } | { error: string }> {
	const reply = await request(context, base + path, postJson({ model, messages, stream: false }));
	if (reply.status === 401 || reply.status === 403)
		return { error: "Check the API key and model access in Prompt enhancer settings." };
	if (reply.status === 429)
		return { error: "The text provider is limiting requests. Wait before sending another." };
	if (!reply.ok) return { error: `The text provider returned HTTP ${reply.status}.` };

	const choices = !reply.body?.error && reply.body?.choices;
	const first = Array.isArray(choices) ? choices[0] : null;
	const incomplete = "The text provider returned no complete suggestion.";
	if (
		!isObject(first) ||
		first.error ||
		first.finish_reason === "error" ||
		first.finish_reason === "length" ||
		first.finish_reason === "content_filter"
	)
		return { error: incomplete };
	const { message } = first;
	if (
		!isObject(message) ||
		message.refusal ||
		typeof message.content !== "string" ||
		!message.content.trim()
	)
		return { error: incomplete };
	return { content: message.content };
}
