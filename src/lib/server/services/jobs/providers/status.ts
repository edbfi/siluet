import type { ImageJob } from "../../../db/image-job-store";
import type { providerStore } from "../../../db/provider-store";
import type { TaskObservation } from "../../../providers/image-job";

type Credential = NonNullable<Awaited<ReturnType<ReturnType<typeof providerStore>["credential"]>>>;
type Observation = TaskObservation & {
	taskId?: string;
	progress?: number | null;
	fallback?: string | null;
	distinctOutput?: (url: string) => boolean;
};

/** Bind the original credential before reserving a read. Only the reserved job can be sent. */
export type StatusReader = (
	credential: Credential,
) => ((job: ImageJob) => Promise<Observation>) | null;

export const held = { kind: "paused", reason: "held-contract", retryAfter: null } as const;
