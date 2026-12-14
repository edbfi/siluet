import { installRouteBudget } from "./install-route-budget";
import { prepareUploadFixture } from "./prepare-upload-fixture";

// Measure the ordinary Mini path with only the loopback guard and S2 instrumentation.
const { root, build } = await prepareUploadFixture("WAV");
await installRouteBudget(root);
await build();
