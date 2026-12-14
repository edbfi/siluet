import { installRouteBudget } from "./install-route-budget";
import { prepareOfflineFixture } from "./prepare-offline-fixture";

// Measure the ordinary Mini path with only the loopback guard and S2 instrumentation.
const { root, build } = await prepareOfflineFixture("WAV");
await installRouteBudget(root);
await build();
