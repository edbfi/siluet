import { prepareToapisFixture } from "./toapis-fixture-build";

const { inject, build } = await prepareToapisFixture("video");
// Keep the ordinary server descriptors untouched. Only the fixture resolver can issue these rows.
await inject(
	"src/lib/server/services/queue/derived-video/rows.ts",
	`import { happyWanCandidateFor } from "../../../providers/toapis/happywan";
import { museCandidateFor } from "../../../providers/toapis/muse";`,
	"toapis: toapisVideoQueueRowFor,",
	"toapis: (key) => happyWanCandidateFor(key) ?? museCandidateFor(key) ?? toapisVideoQueueRowFor(key),",
);
await inject(
	"src/lib/shared/media-catalog/picker.ts",
	`import { happyWanComposers } from "./happywan";
import { museComposers } from "./muse";`,
	"of toapisVideoRows)",
	"of [...toapisVideoRows, ...happyWanComposers, ...museComposers])",
);
await inject(
	"scripts/media-catalog/queue.ts",
	`import { happyWanComposers } from "../../src/lib/shared/media-catalog/happywan";
import { museComposers } from "../../src/lib/shared/media-catalog/muse";`,
	"const rows: readonly VideoComposerRow[] = toapisVideoRows;",
	"const rows: readonly VideoComposerRow[] = [...toapisVideoRows, ...happyWanComposers, ...museComposers];",
);
await build(
	'import { renderToapisVideoComposer, toapisVideoComposerPath } from "./scripts/media-catalog/queue"; await Bun.write(toapisVideoComposerPath, renderToapisVideoComposer());',
);
