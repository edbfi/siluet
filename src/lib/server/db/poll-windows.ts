import type { ProviderId } from "../../shared/providers/connections";

/**
 * The image polling window (G13c): `image_job.poll_deadline`'s CHECK accepts 120 s or 300 s from
 * the job's base (its claim before acknowledgement, its durable acknowledgement after), so each
 * provider's window can be either without another migration.
 *
 * 300 s is twice the slowest typical single image a queueable row documents (Kling Image 4.0:
 * "one 8K image about 2.5 minutes", pinned page snapshot `a6728387…`), the same 2× the 600 s
 * video window gives Poyo.ai's "Videos: 90-300 seconds".
 *
 * ToAPIs: 300 s under G13c. The guide cited in that decision (`tasks/image-status.md`,
 * `b04bbdc8…`) described queries across models and channels as free. The 2026-12-11 guide
 * (`6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f`, lines 445–455)
 * says querying does not charge within the section for models that support the billing
 * mode described there. The 2026-12-10 pin (`0b5564d8…`) already used that scope.
 * Query charges outside it are undocumented.
 * The guide illustrates a 120 s polling wait and recommends 5–10 s or slower with jitter
 * and honoring Retry-After (470–475, 530). Queries have their own bucket:
 * `rate-limits/async-tasks.md` (`e2caf22b…`, 2026-12-11, line 23) lists 3,000 RPM for
 * the default group.
 *
 * Poyo.ai: 300 s, by the owner's direction (2026-12-01) to check for 5 minutes and keep
 * checking in cycles (G13e). `status.md` (`05a97f39a230efc7233ec8bb0e5d7711ef0002f0d4b802d6cd9a818a670f4ef0`),
 * `image-status.md` (`cf439b0ab5bc06c703a00aff90c543b830643de6fb30f0e3214e7e1db0dc0aa4`),
 * `error-codes.md` (`89d9ba01…`) and the public pricing page do not say whether a status query is
 * billed; the owner chose continuous checking knowing this. Rows acknowledged before keep 120 s.
 */
export const imagePollWindowMs = {
	poyo: 300_000,
	toapis: 300_000,
} satisfies Record<ProviderId, number>;

export const videoJobPollingWindowMs = 600_000;
/** A video claim's window before acknowledgement, the value its pre-acknowledgement rows keep. */
export const videoClaimWindowMs = 120_000;
