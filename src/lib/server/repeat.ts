import type { JobDetail, RepeatOffer, RepeatRequest, SendRequest } from "../core/contract";
import type { Driver } from "../core/driver";
import { estimate } from "../core/estimate";
import { readForm } from "../core/form/fields";
import { attachmentIds, withLinks } from "../core/form/request";
import { type ModelSpec, modelKey, reservedFor } from "../core/model";
import type { Estimate } from "../core/price";
import { findReserved } from "../core/reserved";
import { validate } from "../core/validate";
import type { Attachments } from "./jobs/attachments";
import { textsIn } from "./jobs/private-text";
import type { createViews } from "./jobs/views";
import { Refused } from "./refused";

const matches = (a: Estimate, b: Estimate) =>
	a.known && b.known && a.amount === b.amount && a.currency === b.currency && a.basis === b.basis;

/** The button and the send both ask the same question. Only the server reads the original request. */
export function createRepeat({
	catalog,
	drivers,
	attachments,
	views,
}: {
	catalog: { models: ModelSpec[]; builtAt: string };
	drivers: readonly Driver[];
	attachments: Pick<Attachments, "retained">;
	views: Pick<ReturnType<typeof createViews>, "detail" | "unreliablePrices">;
}) {
	async function check(job: JobDetail) {
		const { output, input } = job;
		const review = (reason: string) => ({ output, reason });
		if (job.continues || job.state === "continued" || job.state === "needs-input")
			return review("This task cannot be repeated.");
		if (job.state === "uncertain")
			return review("Check the provider’s answer before sending again.");
		if (job.state !== "done") return review("Only completed jobs can be generated again.");
		if (!input) return review("This job has no saved prompt.");
		const key = modelKey(job.model);
		const { models, builtAt } = catalog;
		const spec = models.find((model) => modelKey(model) === key);
		const driver = drivers.find(({ id }) => id === job.model.provider);
		if (!spec || !driver) return review("Choose another model in the draft.");
		const reserved = reservedFor(spec, driver.reservedFields);
		const fields = readForm(spec.input, reserved);
		if (
			spec.possiblyWithdrawn ||
			spec.output !== output ||
			findReserved(input, reserved) ||
			Object.keys(input).some((name) => !fields.some((field) => field.name === name)) ||
			validate(spec.input, withLinks(input)).length
		)
			return review("Review the model’s settings in the draft.");
		if (
			textsIn(input).some((text) =>
				/^\s*(?:[a-z][a-z\d+.-]*:\/\/|https?:|data:|blob:|\/\/)/i.test(text),
			)
		)
			return review("Check the input links in the draft.");
		if (fields.some(({ name, control }) => control.kind === "task" && input[name] != null))
			return review("Check the earlier task in the draft.");

		const files = attachmentIds(input);
		const clipSeconds: Record<string, number> = {};
		if (files.length) {
			const stored = await attachments.retained(job.job);
			if (!driver.upload || files.some((id) => !stored.some((file) => file.id === id)))
				return review("A saved input is missing. Check the draft.");
			for (const { id, seconds } of stored) if (seconds !== undefined) clipSeconds[id] = seconds;
		}
		const unreliable = await views.unreliablePrices(builtAt);
		if (catalog.builtAt !== builtAt)
			return review("The catalog changed. Review the price in the draft.");
		const price = spec.price && estimate(spec.price, { input, schema: spec.input, clipSeconds });
		if (!price?.known || unreliable.has(key)) return review("Review the price in the draft.");
		if (!matches(price, job.estimate))
			return review("The price has changed. Check it in the draft.");
		return { output, estimate: price, clipSeconds };
	}

	return {
		async offer(job: JobDetail): Promise<RepeatOffer> {
			const current = await check(job);
			if ("reason" in current) return current;
			return { output: current.output, estimate: current.estimate };
		},
		async request({ repeat, sendId, estimate }: RepeatRequest): Promise<SendRequest> {
			const job = await views.detail(repeat);
			if (!job) throw new Refused(404, "This job is no longer here.");
			const catalogBuiltAt = catalog.builtAt;
			const current = await check(job);
			if ("reason" in current) throw new Refused(409, current.reason);
			if (!job.input || !matches(estimate, current.estimate))
				throw new Refused(409, "Check the request and price in the draft.");
			const files = [...new Set(attachmentIds(job.input))];
			return {
				sendId,
				model: job.model,
				input: job.input,
				attachments: files,
				clipSeconds: current.clipSeconds,
				held: files,
				jobs: 1,
				estimate: current.estimate,
				catalogBuiltAt,
			};
		},
	};
}
