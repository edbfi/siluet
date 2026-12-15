import { queueRevision } from "../../../../shared/media-catalog/image-queue";
import type { ProviderId } from "../../../../shared/providers/connections";
import { poyoImageAdapter } from "../../../db/file-positions";
import toapisImageContracts from "../../../providers/toapis/image-contracts.json";

type Adapter = { adapter: string; statusRoute: string };
type Contracts = { image: Adapter & { revision: string }; video: Adapter };

const poyoStatus = "GET /api/generate/status/{task_id}";

// Both claim creation and recovery use the same stored adapter identifiers.
export const contracts = {
	poyo: {
		image: { adapter: poyoImageAdapter, statusRoute: poyoStatus, revision: queueRevision },
		video: { adapter: "poyo-video-v1", statusRoute: poyoStatus },
	},
	toapis: {
		image: {
			adapter: "toapis-image-v1",
			statusRoute: "GET /v1/images/generations/{task_id}",
			revision: toapisImageContracts.revision,
		},
		video: { adapter: "toapis-video-v1", statusRoute: "GET /v1/videos/generations/{task_id}" },
	},
} as const satisfies Record<ProviderId, Contracts>;

export function contractsFor(provider: string) {
	return Object.hasOwn(contracts, provider) ? contracts[provider as ProviderId] : undefined;
}
