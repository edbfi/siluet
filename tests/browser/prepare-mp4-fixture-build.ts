import { installRouteBudget } from "./install-route-budget";
import { prepareOfflineFixture } from "./prepare-offline-fixture";

const { root, mode, build } = await prepareOfflineFixture("MP4");
if (mode === "--route-budget") {
	await installRouteBudget(root);
} else if (mode !== undefined) {
	throw new Error("Unknown fixture mode.");
}

await build();
