import { prepareOfflineFixture } from "./prepare-offline-fixture";

const { mode, replaceOnce, build } = await prepareOfflineFixture("Seedance extension");
if (mode !== "--extension") throw new Error("Seedance extension fixtures require --extension.");

await replaceOnce(
	"src/lib/server/services/file-edit/mp4-qualification.ts",
	"export const localExtensionQualified: boolean = false;",
	"export const localExtensionQualified: boolean = true;",
);
await build();
