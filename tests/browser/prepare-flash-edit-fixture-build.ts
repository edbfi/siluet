import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	flashEditAdmission,
	flashEditBlocker,
	flashEditReviewEvidence,
} from "../../src/lib/server/providers/toapis/flash-edit";
import { prepareOfflineFixture } from "./prepare-offline-fixture";

if (flashEditBlocker({ ...flashEditAdmission, qualified: true }))
	throw new Error("The current pins do not match the reviewed Flash edit fixture.");

// Keep the historical URL contract isolated from the measured local composer.
const { root, replaceOnce, build } = await prepareOfflineFixture("Flash edit");
const provider = "src/lib/server/providers/toapis/flash-edit.ts";
const source = await readFile(join(root, provider), "utf8");
if (
	!source.includes(flashEditReviewEvidence.page) ||
	!source.includes(flashEditReviewEvidence.statusGuide) ||
	!source.includes(flashEditReviewEvidence.pricingGuide) ||
	!source.includes("qualified: false,")
)
	throw new Error("The requested tree does not contain the held Flash fixture terms.");
await replaceOnce(
	"src/lib/server/services/file-edit/mp4-qualification.ts",
	"export const localFlashMp4Qualified: boolean = true;",
	"export const localFlashMp4Qualified: boolean = false;",
);
await replaceOnce(provider, "qualified: false,", "qualified: true,");
await build();
