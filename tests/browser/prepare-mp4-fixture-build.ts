import { installRouteBudget } from "./install-route-budget";
import { prepareOfflineFixture } from "./prepare-offline-fixture";

const { root, mode, build } = await prepareOfflineFixture("MP4");
if (mode !== "--route-budget") throw new Error("MP4 fixtures require --route-budget.");

await installRouteBudget(root);
await build();
