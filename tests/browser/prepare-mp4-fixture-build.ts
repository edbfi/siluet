import { installRouteBudget } from "./install-route-budget";
import { prepareUploadFixture } from "./prepare-upload-fixture";

const { root, mode, replaceOnce, build } = await prepareUploadFixture("MP4");
for (const flag of ["localMp4AudioQualified", "localMiniMp4Qualified", "localFlashMp4Qualified"]) {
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
