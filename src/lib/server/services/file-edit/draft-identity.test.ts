import { expect, test } from "bun:test";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";

const file = {
	kind: "file",
	role: "start",
	attachment: "attached-once",
	stage: {
		draft: "staging-draft",
		handle: "handle",
		deadline: 100,
		mime: "image/png",
		size: 40,
		transform: "none",
		digest: "a".repeat(64),
	},
	mode: { revision: 1, rotated: false, width: 10, height: 20 },
	profile: "still",
	uploadContract: "image",
} as const;
const link = { kind: "url", role: "guide", url: " https://example.net/%2F?s=1&b=2 " } as const;
const draft: ResolvedDraft = {
	provider: "poyo",
	credentialRevision: 7,
	model: "model",
	route: "POST /submit",
	operation: "frames",
	contract: "contract",
	prompt: " keep spaces ",
	options: { output: { n: 1, choices: [1, "2"] }, watermark: false },
	cleaning: { enabled: true, revision: 1 },
	slots: [link, file],
};

test("canonical options, trimmed URLs and a renewed preparation retain the same identity", () => {
	const renewed = { ...file.stage, draft: "another-stage", handle: "new", deadline: 200 };
	const again = draftIdentity({
		...draft,
		options: { watermark: false, output: { choices: [1, "2"], n: 1 } },
		slots: [
			{ ...link, url: link.url.trim() },
			{ ...file, stage: renewed },
		],
	});
	expect(again).toEqual(draftIdentity(draft));
	expect(again.fingerprint).toMatch(/^[a-f0-9]{64}$/);
	expect(JSON.stringify(again)).not.toContain("example.net");
});

test("bind every resolved input including roles, attachment identity and the prepared facts", () => {
	const original = draftIdentity(draft).fingerprint;
	for (const change of [
		{ provider: "toapis" as const },
		{ credentialRevision: 8 },
		{ model: "next" },
		{ route: "POST /other" },
		{ operation: "edit" },
		{ contract: "repinned" },
		{ prompt: draft.prompt.trim() },
		{ options: { output: { n: 2, choices: [1, "2"] }, watermark: false } },
		{ options: { output: { n: 1, choices: ["2", 1] }, watermark: false } },
		{ cleaning: { enabled: true, revision: 2 } },
		{ slots: [file, link] },
		{ slots: [{ ...link, url: link.url.replace("2F", "2f") }, file] },
		{ slots: [{ ...link, role: "start" }, file] },
		...[
			{ role: "end" },
			{ attachment: "reattached" },
			{ profile: "other-profile" },
			{ uploadContract: "other-transfer" },
			{ mode: { ...file.mode, width: 11 } },
			{ stage: { ...file.stage, digest: "b".repeat(64) } },
			{ stage: { ...file.stage, size: 41 } },
			{ stage: { ...file.stage, mime: "image/jpeg" as const } },
			{ stage: { ...file.stage, transform: "original" as const } },
		].map((fields) => ({ slots: [link, { ...file, ...fields }] })),
	]) {
		expect(draftIdentity({ ...draft, ...change }).fingerprint).not.toBe(original);
	}
});

test("group only compatible transfers in first-slot order across URL gaps", () => {
	const same = { ...file, role: "end", attachment: "another" };
	const { files } = draftIdentity({
		...draft,
		slots: [
			link,
			file,
			link,
			same,
			{ ...same, uploadContract: "role-specific" },
			{ ...same, stage: { ...file.stage, size: 41 } },
			{ ...same, stage: { ...file.stage, mime: "image/jpeg" } },
			{ ...same, stage: { ...file.stage, digest: "b".repeat(64) } },
		],
	});
	expect(files).toEqual([
		{ position: 2, first: 2 },
		{ position: 4, first: 2 },
		{ position: 5, first: 5 },
		{ position: 6, first: 6 },
		{ position: 7, first: 7 },
		{ position: 8, first: 8 },
	]);
});
