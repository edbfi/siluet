import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { filePlaceholder } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { parseReviewToken } from "./acceptance";
import {
	acceptedFileBinding,
	derivedFileBinding,
	r1bReviewSignature,
	signedSlots,
} from "./accepted-binding";
import { parseFileRequest } from "./request";

const key = Buffer.alloc(32, 7);
const mac = (...parts: unknown[]) =>
	createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
const stage = {
	draft: "11111111-1111-4111-8111-111111111111",
	handle: "22222222-2222-4222-8222-222222222222",
	digest: "a".repeat(64),
	size: 10,
	mime: "image/png",
	transform: "none",
	deadline: 1000,
};
const token = "file2.33333333-3333-4333-8333-333333333333.t.s";
const r1bBody = {
	draft: {
		...createSeedreamDraft("poyo", "edit"),
		prompt: "Draw a peaceful meadow",
		references: [{ kind: "upload", url: filePlaceholder }],
	},
	stage,
	count: 1,
	retryLimit: 0,
	acceptUnknown: true,
	token,
};

test("over-limit ToAPIs file edits parse only for replay of a claimed Review", () => {
	const draft = { ...createSeedreamDraft("toapis", "edit"), prompt: "x".repeat(5001) };
	for (const body of [
		{ ...r1bBody, draft: { ...draft, references: r1bBody.draft.references } },
		{
			draft: { ...draft, references: [{ kind: "file", stage }] },
			count: 1,
			retryLimit: 0,
			acceptUnknown: true,
			token: token.replace("file2", "file3"),
		},
	]) {
		expect(parseFileRequest(body)).toBeNull();
		expect(parseFileRequest(body, "submit")).toMatchObject({
			replayOnly: true,
			input: { prompt: draft.prompt },
		});
	}
});

test("an R1b body keeps the exact binding and first-use signature R1b computed", () => {
	const live = parseFileRequest(r1bBody);
	if (!live || "error" in live || "derived" in live || "derivedVideoFile" in live)
		throw new Error("Expected an R1b request.");
	// Computed by 446f584's accepted-binding.ts and queue.ts `signature` for this body.
	expect(acceptedFileBinding(mac, "creator", token, live)).toBe(
		"7d8196c833b823bef86bcd9498595b5184d42c67ca0ca8ab216fd92f0953baa4",
	);
	expect(
		r1bReviewSignature(
			mac,
			"33333333-3333-4333-8333-333333333333",
			"t".repeat(64),
			"creator",
			"session-digest",
			live,
		),
	).toBe("cab257f4cea4a40a5c272d51a6ef69aee0d287590ce9a4ed4abfc869dce32d50");
});

test("a version 3 binding signs every slot in order, each file with its own draft", () => {
	const other = {
		...stage,
		draft: "44444444-4444-4444-8444-444444444444",
		handle: "55555555-5555-4555-8555-555555555555",
		digest: "b".repeat(64),
	};
	const body = (references: unknown[]) => ({
		draft: { ...r1bBody.draft, references },
		count: 1,
		retryLimit: 0,
		acceptUnknown: true,
	});
	const url = { kind: "url", url: "https://images.example.com/b.png" };
	const a = parseFileRequest(body([{ kind: "file", stage }, url, { kind: "file", stage: other }]));
	const b = parseFileRequest(body([{ kind: "file", stage: other }, url, { kind: "file", stage }]));
	if (
		!a ||
		"error" in a ||
		"derived" in a ||
		"derivedVideoFile" in a ||
		!b ||
		"error" in b ||
		"derived" in b ||
		"derivedVideoFile" in b
	)
		throw new Error("Expected requests.");
	const v3 = "file3.33333333-3333-4333-8333-333333333333.t.s";
	expect(acceptedFileBinding(mac, "creator", v3, a)).not.toBe(
		acceptedFileBinding(mac, "creator", v3, b),
	);
	expect(acceptedFileBinding(mac, "creator", v3, a)).not.toBe(
		acceptedFileBinding(mac, "creator", v3, { ...a, acceptUnknown: false }),
	);
});

test("a derived file binding hashes the slots, key, draft and consent, never the request", () => {
	const body = {
		draft: {
			model: "wan-2.7-image",
			operation: "reference-image-edit",
			prompt: "Fold these into one scene",
			options: {},
			references: [{ kind: "file", stage }],
		},
		operationKey: {
			provider: "poyo",
			model: "wan-2.7-image",
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: true,
		token: "derived-file1.33333333-3333-4333-8333-333333333333.t.s",
	};
	const live = parseFileRequest(body);
	if (!live || "error" in live || !("derived" in live))
		throw new Error("Expected a derived request.");
	const bound = derivedFileBinding(mac, "creator", body.token, live);
	expect(
		derivedFileBinding(mac, "creator", body.token, { ...live, acceptUnknown: false }),
	).not.toBe(bound);
	expect(derivedFileBinding(mac, "other", body.token, live)).not.toBe(bound);
	expect(
		derivedFileBinding(mac, "creator", body.token, {
			...live,
			draft: { ...live.draft, prompt: "Another scene" },
		}),
	).not.toBe(bound);
	// The D4 acknowledgement binds its own claim; without it the binding is the one G5 stored.
	expect(live.acknowledgeD4).toBe(false);
	expect(derivedFileBinding(mac, "creator", body.token, { ...live, acknowledgeD4: false })).toBe(
		bound,
	);
	const acknowledged = derivedFileBinding(mac, "creator", body.token, {
		...live,
		acknowledgeD4: true,
	});
	expect(acknowledged).not.toBe(bound);
	expect(acknowledged).toBe(
		mac(
			"derived-file-accepted-d4-v1",
			"creator",
			body.token,
			signedSlots(live.slots),
			live.key,
			live.draft,
			1,
			0,
			true,
			true,
		),
	);
	// The action reaches the shape check: a Review never carries it, a submit only as true.
	expect(parseFileRequest({ ...body, acknowledgeD4: true }, "review")).toBeNull();
	expect(parseFileRequest({ ...body, acknowledgeD4: false }, "submit")).toBeNull();
	expect(parseFileRequest({ ...body, acknowledgeD4: true }, "submit")).toMatchObject({
		acknowledgeD4: true,
	});
});

test("file Reviews exclude reserved IDs before binding lookup", () => {
	const id = "abcdef01-2345-8678-9abc-def012345678";
	const token = `file3.${id}.${"a".repeat(64)}.${"b".repeat(64)}`;
	expect(parseReviewToken(token, "file3")).toBeNull();
});
