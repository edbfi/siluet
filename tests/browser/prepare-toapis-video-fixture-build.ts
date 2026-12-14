import { prepareToapisFixture } from "./toapis-fixture-build";

const { inject, build } = await prepareToapisFixture("video");
// Keep the ordinary server descriptors untouched. Only the fixture resolver can issue these rows.
await inject(
	"src/lib/server/services/queue/derived-video/rows.ts",
	`import { museCandidateFor } from "../../../providers/toapis/muse";`,
	"toapis: toapisVideoDescriptorFor,",
	"toapis: (key) => museCandidateFor(key) ?? toapisVideoDescriptorFor(key),",
);
await inject(
	"src/lib/shared/media-catalog/picker.ts",
	`import { museComposers } from "./muse";`,
	"of toapisVideoRows)",
	"of [...toapisVideoRows, ...museComposers])",
);
await inject(
	"scripts/media-catalog/queue.ts",
	`import { museComposers } from "../../src/lib/shared/media-catalog/muse";`,
	"const rows: readonly VideoComposerRow[] = toapisVideoRows;",
	"const rows: readonly VideoComposerRow[] = [...toapisVideoRows, ...museComposers];",
);
await build(
	'import { renderToapisVideoComposer, toapisVideoComposerPath } from "./scripts/media-catalog/queue"; await Bun.write(toapisVideoComposerPath, renderToapisVideoComposer());',
);
