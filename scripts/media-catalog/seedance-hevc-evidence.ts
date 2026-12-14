import { c2Host } from "../../src/lib/server/providers/poyo/c2-evidence";
import type { WatchedPage } from "./drift/sources";

export const seedanceHevcFramePage = {
	...c2Host,
	kind: "evidence-source",
	note: "C2 Seedance 2.5 text frame evidence",
} as const satisfies WatchedPage;
