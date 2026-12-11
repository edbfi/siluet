import type { ProviderId } from "../../shared/providers/connections";

/**
 * The image polling window (G13c): `image_job.poll_deadline`'s CHECK accepts 120 s or 300 s from
 * the job's base (its claim before acknowledgement, its durable acknowledgement after), so each
 * provider's window can be either without another migration.
 *
 * 300 s is twice the slowest typical single image a queueable row documents (Kling Image 4.0:
 * "one 8K image about 2.5 minutes", pinned page snapshot `7231163a…`), the same 2× the 600 s
 * video window gives Poyo.ai's "Videos: 90-300 seconds".
 *
 * ToAPIs: 300 s, because a status query is documented as free. `tasks/image-status.md`
 * (SHA-256 `b04bbdc8678308b8bb12f54e6538b4c95b8f8a27f2a85102bf3f1d02f3df163a`), "Billing Status and
 * Spend Tracking": "These billing rules apply to image-task queries across models and channels."
 * … "Querying does not charge, add charges, refund, or recalculate using current model prices."
 * Queries have their own rate bucket (`rate-limits/async-tasks.md`, `c4d45942…`: "asynchronous
 * task status queries … 3,000" RPM).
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
