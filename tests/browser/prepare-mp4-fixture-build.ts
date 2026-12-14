import { installRouteBudget } from "./install-route-budget";
import { prepareUploadFixture } from "./prepare-upload-fixture";

const mode = Bun.argv[4];
const { root, replaceOnce, build } = await prepareUploadFixture("MP4");
await replaceOnce(
	"scripts/start.ts",
	'SILUET_SERVER_BODY_SIZE_LIMIT: "32000000"',
	'SILUET_SERVER_BODY_SIZE_LIMIT: "60000000"',
);
for (const flag of [
	"localMp4Qualified",
	"localMp4AudioQualified",
	"localMiniMp4Qualified",
	"localFlashMp4Qualified",
]) {
	await replaceOnce(
		"src/lib/server/services/file-edit/mp4-qualification.ts",
		`export const ${flag}: boolean = false;`,
		`export const ${flag}: boolean = true;`,
	);
}
if (mode === "--route-budget") {
	await installRouteBudget(root);
} else if (mode !== undefined) {
	throw new Error("Unknown fixture mode.");
}

await build();
