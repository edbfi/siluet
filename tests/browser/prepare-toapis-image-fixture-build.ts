import { prepareToapisFixture } from "./toapis-fixture-build";

const { build } = await prepareToapisFixture("image");
// Use the pinned page and G10's own projection writers in the guarded archive.
await build(`
import { museImagePage } from "./src/lib/server/providers/toapis/muse-image.fixture";
import { toapisAdmittedPages } from "./src/lib/shared/media-catalog/toapis/descriptors";
import * as derive from "./scripts/media-catalog/toapis-derive";

if (toapisAdmittedPages.some(page => page.models.includes("muse-image")))
	throw new Error("Muse Image is already admitted.");
toapisAdmittedPages.push(museImagePage);
await Bun.write(derive.toapisPickerPath, derive.renderToapisPicker());
await Bun.write(derive.toapisQueuePath, derive.renderToapisQueue());
await Bun.write(derive.toapisSchemasPath, derive.renderToapisSchemas());
await Bun.write(derive.toapisContractsPath, derive.renderToapisContracts());
`);
