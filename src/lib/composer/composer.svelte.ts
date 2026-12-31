import { createContext } from "svelte";
import { newAttachmentId } from "#lib/core/attachment.ts";
import { jobLimit, type Provider } from "#lib/core/contract.ts";
import type { EnhancerConfig } from "#lib/core/enhancer.ts";
import { type Request as PriceRequest, unsetForPrice } from "#lib/core/estimate.ts";
import { type Field, fieldAt, labelAt, readForm } from "#lib/core/form/fields.ts";
import { readableHelp } from "#lib/core/form/help.ts";
import { kindOfFile, type MediaKind } from "#lib/core/form/media.ts";
import {
	attachmentIds,
	buildRequest,
	findReserved,
	type Path,
	replaceFiles,
	type Value,
	type Values,
} from "#lib/core/form/request.ts";
import { isObject, type Json, type JsonObject } from "#lib/core/json.ts";
import { type ModelKey, type ModelSpec, modelKey, reservedFor } from "#lib/core/model.ts";
import { related } from "#lib/core/model-names.ts";
import type { Estimate, Price } from "#lib/core/price.ts";
import { priceNeeds, priceText } from "#lib/core/price-text.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { arrange } from "./arrange.ts";
import { type Attachment, readSeconds, type Upload } from "./attachments.ts";
import type { PromptReview } from "./prompt-review.svelte.ts";
import { carry, isOnlyFiles, place, touched, withLinks } from "./values.ts";

/** What the user set and the chosen model does not take. It is offered to the next one. */
type LeftOut = {
	/** By field name, until the user edits a field of that name. */
	values: Record<string, { field: Field; value: Value }>;
	/** Files without a place in the request. */
	files: string[];
};
const nothingLeft: LeftOut = { values: {}, files: [] };

export type Draft = {
	model?: ModelKey;
	values: Values;
	leftOut?: LeftOut;
	attachments: Attachment[];
	/** Files that were added outside the form, which takes them in. */
	arrived?: string[];
	/** The request as edited in Request details, while its text differs from the form's. */
	json?: { text: string; error?: string };
	/** Jobs for each Send, as typed. */
	jobs?: string;
	/** The job whose task this request continues. */
	continues?: string;
};
export const emptyDraft: Draft = { values: {}, attachments: [] };

/** One press of Send. */
export type Sending = {
	/** Used again only when the same press is retried over the network. */
	sendId: string;
	model: ModelKey;
	input: JsonObject;
	/** The files that stand in `input` by their ID. */
	attachments: Attachment[];
	jobs: number;
	/** For one job, as shown when it was sent. */
	estimate: Estimate;
	continues?: string;
};

/** Sends that did not get through, and what to do about them. */
type FailedSends = {
	count: number;
	/** How many may have arrived all the same. */
	unknown: number;
	/** Why the last one failed. */
	message: string;
	retry: () => void;
	dismiss: () => void;
};

export type Issue = { path: Path; message: string; missing?: Path[]; length?: true };
export type Validator = (schema: JsonSchema, value: Json) => Issue[];
type Estimator = (
	price: Price,
	request: {
		input: JsonObject;
		schema: JsonSchema;
		/** Length of each attached clip, by the text that stands for it in the input. */
		clipSeconds: Record<string, number>;
	},
) => Estimate;

/** An earlier job that a task ID field can point to. */
type EarlierJob = { task: string; title: string; model: ModelKey };

export type ComposerProps = {
	enhancer?: EnhancerConfig & { creativeSuggestions: boolean };
	review: PromptReview;
	/** The text connection is not the one in `enhancer` any more. */
	onenhancerchange: () => Promise<unknown>;
	/** The models of one studio. */
	models: ModelSpec[];
	providers: Provider[];
	/** Bind it to keep a draft while the user is elsewhere, or to fill the form from an earlier job. */
	draft?: Draft;
	uploads?: Record<string, Upload>;
	/** Siluet does not answer, and a send is being repeated. */
	reconnecting?: boolean;
	failedSends?: FailedSends;
	earlierJobs?: EarlierJob[];
	recentModels?: ModelKey[];
	validate: Validator;
	estimate: Estimator;
	onsend: (sending: Sending) => void;
	/** Show how the jobs from this page are doing. */
	onprogress: () => void;
	/** A local file was added. Its upload can start. */
	onattach: (attachment: Attachment) => void;
	/** The draft has no more use for a file. Jobs that were already sent may still need it. */
	ondetach: (id: string) => void;
	/** Upload a file again. `unchanged`: with the metadata that could not be removed. */
	onretry: (id: string, unchanged: boolean) => void;
};

/** Edited JSON can hold a name that the form does not list. */
const fieldNamed = (fields: Field[], name: string): Field =>
	fields.find((field) => field.name === name) ?? {
		name,
		label: name,
		required: false,
		schema: {},
		control: { kind: "json" },
	};

/** The draft and everything that follows from it. */
export class Composer {
	readonly #read: () => Omit<ComposerProps, "draft">;
	readonly #bound: { draft: Draft };
	/** Jobs handed over since the page opened. */
	requested = $state(0);
	/** Why a file was not added. */
	fileNotice = $state("");
	/** Send was pressed while the request lacked something, and it still does. */
	sentLacking = $state(false);
	/** Attached clips whose length the browser is still reading. */
	#reading = $state.raw<string[]>([]);

	constructor(read: () => Omit<ComposerProps, "draft">, bound: { draft: Draft }) {
		this.#read = read;
		this.#bound = bound;
	}

	get #props() {
		return this.#read();
	}

	readonly enhancer = $derived.by(() => this.#props.enhancer);
	readonly review = $derived.by(() => this.#props.review);
	readonly draft = $derived.by(() => this.#bound.draft);
	readonly spec = $derived.by(() => {
		const { model } = this.draft;
		const key = model && modelKey(model);
		return key ? this.#props.models.find((spec) => modelKey(spec) === key) : undefined;
	});
	readonly provider = $derived.by(() =>
		this.#props.providers.find(({ id }) => id === this.spec?.provider),
	);
	readonly #reserved = $derived.by(() => reservedFor(this.spec, this.provider?.reservedFields));
	readonly fields = $derived.by(() => (this.spec ? readForm(this.spec.input, this.#reserved) : []));
	/** The options that most requests need, and the rest, in the order they are shown. */
	readonly arranged = $derived.by(() => arrange(this.fields));
	readonly request = $derived.by(() => buildRequest(this.draft.values));
	readonly #checked = $derived.by(() =>
		this.spec ? this.#props.validate(this.spec.input, withLinks(this.request)) : [],
	);
	/** What is wrong with the values that are set. */
	readonly #issues = $derived.by(() =>
		this.#checked
			.filter(({ missing }) => !missing)
			.map(({ path, message }) => ({
				path,
				message: message.replace(
					/`([^`]+)`/g,
					(_, name) => fieldAt(this.fields, [...path, name])?.label ?? name,
				),
			})),
	);
	/** Everything the provider may refuse, in words. It never stops a send. */
	readonly warnings = $derived.by(() =>
		this.#issues.map(
			({ path, message }) => `${labelAt(this.fields, path) || "This request"} ${message}.`,
		),
	);
	/** What the request still lacks. Each entry holds the fields that can provide it. */
	readonly needed = $derived.by(() => {
		const places = this.#checked.flatMap(({ missing }) => (missing ? [missing] : []));
		const byKey = new Map(places.map((paths) => [JSON.stringify(paths), paths]));
		return this.#asShown([...byKey.values()], ([path = []]) => path).map((paths) =>
			paths.map((path) => ({ path, label: labelAt(this.fields, path) })),
		);
	});
	/** Names what the user set and this model does not take. */
	readonly leftOut = $derived.by(() => {
		const { values } = this.draft.leftOut ?? nothingLeft;
		return Object.values(values).flatMap(({ field, value }) =>
			isOnlyFiles(value) ? [] : field.label,
		);
	});
	/** Files of the draft without a place in the request. */
	readonly waiting = $derived.by(() => {
		const { files } = this.draft.leftOut ?? nothingLeft;
		const used = new Set(attachmentIds(this.request));
		return files.flatMap((id) => (used.has(id) ? [] : (this.attachment(id) ?? [])));
	});
	readonly #priced = $derived.by(() => ({
		input: this.request,
		schema: this.spec?.input ?? {},
		clipSeconds: Object.fromEntries(
			this.draft.attachments.flatMap(({ id, seconds }) => (seconds ? [[id, seconds]] : [])),
		),
	}));
	readonly estimate = $derived.by(
		() => this.spec?.price && this.#props.estimate(this.spec.price, this.#priced),
	);
	/** The price beside Send, or what it waits for when that is certain. */
	readonly priceLine = $derived.by(() => {
		const price = this.spec?.price;
		const text = priceText(this.estimate, this.jobs);
		if (!price || this.estimate?.known) return { text };
		const unsetIn = (request: PriceRequest) => {
			const unset = unsetForPrice(price, request);
			return unset.every((path) => fieldAt(this.fields, path)) ? unset : [];
		};
		const unset = unsetIn(this.#priced);
		if (unset.length)
			return {
				text: priceNeeds(
					this.#asShown(unset, (path) => path).map((path) => labelAt(this.fields, path)),
				),
				waits: true,
			};
		// Any length will do to see whether the clips are all that the price waits for.
		const used = attachmentIds(this.request);
		const loading = this.draft.attachments.flatMap(({ id, kind, saved, seconds }) =>
			saved && kind === "video" && seconds === undefined && this.upload(id)?.state !== "failed"
				? [id]
				: [],
		);
		const reading = [...this.#reading, ...loading].filter((id) => used.includes(id));
		const read = {
			...this.#priced,
			clipSeconds: {
				...Object.fromEntries(reading.map((id) => [id, 1])),
				...this.#priced.clipSeconds,
			},
		};
		const waits =
			reading.length > 0 && (this.#props.estimate(price, read).known || unsetIn(read).length > 0);
		return waits ? { text: "Reading the clip’s length…", waits } : { text };
	});
	readonly jobsText = $derived.by(() => this.draft.jobs ?? "1");
	readonly jobsValid = $derived.by(() => {
		const jobs = Number(this.jobsText);
		return Number.isInteger(jobs) && jobs >= 1 && jobs <= jobLimit;
	});
	/** A task can be continued only once. */
	readonly jobs = $derived.by(() =>
		this.jobsValid && !this.draft.continues ? Number(this.jobsText) : 1,
	);
	readonly failedSends = $derived.by(() => this.#props.failedSends);
	readonly reconnecting = $derived.by(() => !!this.#props.reconnecting);
	/** Names of files in the request that did not upload. Their jobs would wait for them. */
	readonly missingFiles = $derived.by(() =>
		attachmentIds(this.request).flatMap((id) =>
			this.upload(id)?.state === "failed" ? (this.attachment(id)?.name ?? []) : [],
		),
	);
	readonly jsonText = $derived.by(
		() => this.draft.json?.text ?? JSON.stringify(this.request, null, 2),
	);
	readonly jsonError = $derived.by(() => this.draft.json?.error);
	readonly earlierJobs = $derived.by(() =>
		(this.#props.earlierJobs ?? []).filter(({ model }) => this.spec && related(model, this.spec)),
	);

	#reservedOf(spec: ModelSpec) {
		const provider = this.#props.providers.find(({ id }) => id === spec.provider);
		return reservedFor(spec, provider?.reservedFields);
	}

	/** Puts what belongs to fields into the order in which the form shows those. */
	#asShown<Entry>(entries: Entry[], pathOf: (entry: Entry) => Path) {
		const names = [...this.arranged.common, ...this.arranged.more].map(({ name }) => name);
		const rank = (entry: Entry) => names.indexOf(String(pathOf(entry)[0]));
		return entries.toSorted((a, b) => rank(a) - rank(b));
	}

	#update(change: Partial<Draft>) {
		this.#bound.draft = { ...this.draft, ...change };
	}

	setJobs(jobs: string) {
		this.#update({ jobs });
	}

	/** Takes a change made in the form. */
	change(values: Values) {
		const kept = new Set(attachmentIds(values));
		const removed = new Set(attachmentIds(this.draft.values).filter((id) => !kept.has(id)));
		this.#setValues(values, removed);
		this.settleJson();
		this.fileNotice = "";
		this.#detachUnused();
	}

	/** An edit replaces what was left out under the same name. */
	#setValues(values: Values, removed = new Set<string>()) {
		const { values: before, leftOut = nothingLeft } = this.draft;
		const rest = Object.entries(leftOut.values).flatMap(([name, { field, value }]) => {
			if (JSON.stringify(values[name]) !== JSON.stringify(before[name])) return [];
			const kept = replaceFiles(value, (id) => (removed.has(id) ? undefined : id));
			if (isOnlyFiles(kept) && !attachmentIds(kept).length) return [];
			return [[name, { field, value: kept }] as const];
		});
		const next = { ...leftOut, values: Object.fromEntries(rest) };
		this.#update({ values, leftOut: next });
		if (!this.needed.length) this.sentLacking = false;
	}

	chooseModel(spec: ModelSpec) {
		const { values, attachments, leftOut = nothingLeft } = this.draft;
		const set = touched(this.fields, values);
		const offered = {
			...Object.fromEntries(
				Object.entries(set).map(([name, value]) => [
					name,
					{ field: fieldNamed(this.fields, name), value },
				]),
			),
			// The user has not edited these since, so what stands in their place is not a choice.
			...leftOut.values,
		};
		const offeredValues = Object.fromEntries(
			Object.entries(offered).map(([name, { value }]) => [name, value]),
		);
		const files = [
			...new Set([...attachmentIds(offeredValues), ...attachmentIds(set), ...leftOut.files]),
		];
		const fields = readForm(spec.input, this.#reservedOf(spec));
		this.fileNotice = "";
		this.sentLacking = false;
		const next = carry(
			offeredValues,
			files,
			fields,
			// A text of the wrong length goes along, since only the user can shorten it well.
			(field, value) =>
				this.#props
					.validate(field.schema, withLinks(buildRequest({ value }).value ?? null))
					.every(({ length }) => length),
			(id) => attachments.find((attachment) => attachment.id === id)?.kind,
		);
		const placed = new Set(attachmentIds(next.values));
		const left: LeftOut = {
			values: Object.fromEntries(
				Object.entries(offered).filter(([name]) => next.leftOut.includes(name)),
			),
			files: files.filter((id) => !placed.has(id)),
		};
		const { provider, operation, id } = spec;
		this.#update({
			model: { provider, operation, id },
			values: next.values,
			leftOut: left,
			json: undefined,
			continues: undefined,
		});
	}

	/** Reads edited JSON. The form changes only when the text is a request that can be sent. */
	editJson(text: string) {
		let error: string | undefined;
		try {
			const input: Json = JSON.parse(text);
			const reserved = findReserved(input, this.#reserved);
			if (!isObject(input)) error = "The request must be an object in braces.";
			else if (reserved) error = `Siluet sets ${reserved} itself. Remove it here.`;
			else this.#setValues(input);
		} catch {
			error = "This is not complete JSON.";
		}
		this.#update({ json: { text, error } });
	}

	/** Shows the form's request again. */
	resetJson() {
		this.#update({ json: undefined });
	}

	/** Tidies valid JSON once the user is done with it. */
	settleJson() {
		if (this.draft.json && !this.draft.json.error) this.resetJson();
	}

	reloadEnhancer() {
		return this.#props.onenhancerchange();
	}

	attachment(id: string) {
		return this.draft.attachments.find((attachment) => attachment.id === id);
	}

	upload(id: string) {
		return this.#props.uploads?.[id];
	}

	retryUpload(id: string, unchanged = false) {
		this.#props.onretry(id, unchanged);
	}

	/** A provider's text in the user's words, without an opening that repeats what it stands beside. */
	helpText(text: string | undefined, beside: string, path: Path = []) {
		if (!text) return;
		const help = readableHelp(text, this.fields, path);
		if (!help.toLowerCase().startsWith(beside.toLowerCase())) return help;
		const rest = help.slice(beside.length);
		const [end] = /^(?:\.(?=\s|$)|:?(?=\s*(?:\n|$)))\s*/.exec(rest) ?? [];
		return end === undefined ? help : rest.slice(end.length) || undefined;
	}

	/** Problems with a field's own value. A missing value is only mentioned beside Send. */
	issuesAt(path: Path, inside: boolean) {
		return this.#issues
			.filter(
				(issue) =>
					(inside ? issue.path.length >= path.length : issue.path.length === path.length) &&
					path.every((step, at) => issue.path[at] === step),
			)
			.map(({ message }) => message);
	}

	/** Registers a file and starts its upload. The caller puts the ID into the request. */
	attach(file: File, kind: MediaKind) {
		const attachment: Attachment = { id: newAttachmentId(), name: file.name, kind, file };
		this.#update({ attachments: [...this.draft.attachments, attachment] });
		this.#props.onattach(attachment);
		if (kind !== "image") void this.#measure(attachment.id, file, kind);
		return attachment.id;
	}

	async #measure(id: string, file: File, kind: "video" | "audio") {
		this.#reading = [...this.#reading, id];
		const seconds = await readSeconds(file, kind).finally(() => {
			this.#reading = this.#reading.filter((other) => other !== id);
		});
		if (seconds)
			this.#update({
				attachments: this.draft.attachments.map((attachment) =>
					attachment.id === id ? { ...attachment, seconds } : attachment,
				),
			});
	}

	/** Adds files that were dropped or pasted outside a particular slot. */
	addFiles(files: File[]) {
		if (!this.spec) return;
		let notice = "";
		for (const file of files) {
			const kind = kindOfFile(file);
			const { values } = this.draft;
			// The slot is found first, so a file without one is never uploaded.
			const free = kind && place(this.fields, values, "", kind);
			if (!kind) notice = `${file.name} is not an image, video or audio file.`;
			else if (!free) notice = `This model has no free place for ${file.name}.`;
			else this.change(place(this.fields, values, this.attach(file, kind), kind) ?? values);
		}
		this.fileNotice = notice;
	}

	/** Takes in files added outside the form. Each gets a free place or waits for one. Returns the last. */
	settle() {
		const { arrived = [], values, leftOut = nothingLeft } = this.draft;
		const used = new Set(attachmentIds(values));
		const files = [...new Set([...leftOut.files, ...arrived.filter((id) => !used.has(id))])];
		this.#update({ arrived: undefined, leftOut: { ...leftOut, files } });
		for (const id of arrived) this.useWaiting(id);
		return arrived.at(-1);
	}

	/** The request with a waiting file in the first free place that takes it, if there is one. */
	#withWaiting(id: string) {
		// Unfinished JSON replaces the form's request once it is complete, and would lose the file.
		if (this.jsonError) return;
		const file = this.waiting.find((attachment) => attachment.id === id);
		return file && place(this.fields, this.draft.values, id, file.kind);
	}
	/** Whether the model has a place for just this kind of file, free or not. A named element is none. */
	takes({ id, kind }: Attachment) {
		return !!place(this.fields, {}, id, kind);
	}
	fits(id: string) {
		return !!this.#withWaiting(id);
	}
	useWaiting(id: string) {
		const values = this.#withWaiting(id);
		if (!values) return;
		this.#stopWaiting(id);
		this.change(values);
	}
	removeWaiting(id: string) {
		this.#stopWaiting(id);
		this.#setValues(this.draft.values, new Set([id]));
		this.#detachUnused();
	}
	#stopWaiting(id: string) {
		const { leftOut = nothingLeft } = this.draft;
		const files = leftOut.files.filter((file) => file !== id);
		this.#update({ leftOut: { ...leftOut, files } });
	}

	#detachUnused() {
		const { values, leftOut = nothingLeft } = this.draft;
		const others = Object.values(leftOut.values).flatMap(({ value }) => attachmentIds(value));
		const used = new Set([...attachmentIds(values), ...others, ...leftOut.files]);
		const unused = this.draft.attachments.filter(({ id }) => !used.has(id));
		if (!unused.length) return;
		this.#update({ attachments: this.draft.attachments.filter(({ id }) => used.has(id)) });
		for (const { id } of unused) this.#props.ondetach(id);
	}

	showProgress() {
		this.#props.onprogress();
	}

	/** Hands over a copy of the draft as it is now. The draft itself does not change. */
	send() {
		if (!this.spec || !this.provider?.connected) return;
		const { provider, operation, id } = this.spec;
		const input = buildRequest(this.draft.values);
		const used = new Set(attachmentIds(input));
		this.requested += this.jobs;
		this.sentLacking = this.needed.length > 0;
		this.#props.onsend({
			sendId: crypto.randomUUID(),
			model: { provider, operation, id },
			input,
			attachments: this.draft.attachments
				.filter((attachment) => used.has(attachment.id))
				.map((attachment) => ({ ...attachment })),
			jobs: this.jobs,
			estimate: this.estimate ?? { known: false, text: "" },
			continues: this.draft.continues,
		});
	}
}

export const [getComposer, setComposer] = createContext<Composer>();
