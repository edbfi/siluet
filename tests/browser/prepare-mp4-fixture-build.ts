import { installRouteBudget } from "./install-route-budget";
import { prepareOfflineFixture } from "./prepare-offline-fixture";

const { root, mode, replaceOnce, build } = await prepareOfflineFixture("MP4");
await replaceOnce(
	"src/lib/server/services/file-edit/mp4-qualification.ts",
	"export const localFlashMp4Qualified: boolean = false;",
	"export const localFlashMp4Qualified: boolean = true;",
);
if (mode === "--route-budget") {
	await installRouteBudget(root);
} else if (mode !== undefined) {
	throw new Error("Unknown fixture mode.");
}

await build();
