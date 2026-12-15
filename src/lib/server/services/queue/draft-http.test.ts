import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import {
	samplingRepresentative as model,
	samplingRequest,
} from "../../../../../tests/fixtures/gemini-sampling";
import { fileAction } from "../file-edit/http";
import { queueAction } from "./http";

const file = {
	kind: "file",
	stage: {
		mime: "image/png",
		transform: "original",
		draft: crypto.randomUUID(),
		handle: crypto.randomUUID(),
		digest: "a".repeat(64),
		size: 3,
		deadline: 1_800_000_000_000,
	},
};

for (const action of ["review", "submit"] as const) {
	for (const staged of [false, true]) {
		const operation = staged ? "reference-image-edit" : "text-to-image";
		const endpoint = `/image/${staged ? "file-" : ""}${action === "review" ? "review" : "queue"}`;
		async function post(literals: string) {
			const seen: unknown[] = [];
			const batch =
				action === "review"
					? {
							composer: crypto.randomUUID(),
							revision: 1,
							attachments: staged ? [crypto.randomUUID()] : [],
						}
					: undefined;
			const observations: unknown[] = [];
			const service = {
				observe: async (_owner: string, editor: unknown) => {
					observations.push(editor);
					return null;
				},
				[action]: async (_owner: unknown, input: unknown) => {
					seen.push(input);
					return { ok: true };
				},
			};
			const body = JSON.stringify({
				batch,
				operationKey: {
					provider: "toapis",
					route: "POST /v1/images/generations",
					model,
					operation,
				},
				draft: {
					model,
					operation,
					prompt: "Clouds",
					options: { size: "1:1", ...samplingRequest(model, {}).options, literal: null },
					...(staged && { references: [file] }),
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: action === "submit",
				...(action === "submit" && { token: "reviewed" }),
			}).replace('"literal":null', literals);
			const event = {
				request: new Request(`https://studio.test${endpoint}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				}),
				locals: {
					owner: "creator",
					session: { username: "creator", digest: "d".repeat(64) },
					studio: { queue: service, files: service },
				},
			} as unknown as RequestEvent;
			const response = staged
				? await fileAction(event, action, "image")
				: await queueAction(event, action);
			expect(observations).toEqual(batch ? [{ ...batch, session: "d".repeat(64) }] : []);
			return { status: response.status, seen };
		}

		if (action === "review") {
			test(`${endpoint} observes the revision even when option validation cannot finish`, async () => {
				const nested = `${"[".repeat(10_000)}null${"]".repeat(10_000)}`;
				expect(await post(`"unrelated":${nested}`)).toEqual({ status: 400, seen: [] });
			});
		}
		test.each(['"metadata.temperature":1e-400', '"metadata.topP":0.10000000000000001'])(
			`${endpoint} refuses lossy JSON %s before dispatch`,
			async (literals) => {
				expect(await post(literals)).toEqual({ status: 400, seen: [] });
			},
		);
		test(`${endpoint} keeps equivalent JSON sampling numbers`, async () => {
			const { status, seen } = await post(
				'"metadata.temperature":-0,"metadata.topP":1e-400,"metadata.topP":9.500e-1',
			);
			expect(status).toBe(200);
			expect(seen).toMatchObject([
				{ draft: { options: { "metadata.temperature": -0, "metadata.topP": 0.95 } } },
			]);
		});
	}
}
