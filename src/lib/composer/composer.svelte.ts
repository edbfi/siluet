import { createContext } from "svelte";
import { newAttachmentId } from "#lib/core/attachment.ts";
import { jobLimit, type Provider } from "#lib/core/contract.ts";
import type { EnhancerConfig } from "#lib/core/enhancer.ts";
import { type Field, hasText, labelAt, readForm } from "#lib/core/form/fields.ts";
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
import type { JsonSchema } from "#lib/core/schema.ts";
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
	/** It holds text that the user entered. */
	written?: boolean;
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

export type Issue = { path: Path; message: string; length?: true };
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

const isWritten = (fields: Field[], values: Values, leftOut: LeftOut) =>
	Object.entries(touched(fields, values)).some(([name, value]) =>
		hasText(fieldNamed(fields, name), value),
	) || Object.values(leftOut.values).some(({ field, value }) => hasText(field, value));

/** The draft and everything that follows from it. */
export class Composer {
	readonly #read: () => Omit<ComposerProps, "draft">;
	readonly #bound: { draft: Draft };
	/** Jobs handed over since the page opened. */
	requested = $state(0);
	/** Why a file was not added. */
	fileNotice = $state("");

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
	readonly request = $derived.by(() => buildRequest(this.draft.values));
	readonly #issues = $derived.by(() =>
		this.spec ? this.#props.validate(this.spec.input, withLinks(this.request)) : [],
	);
	/** Everything the provider may refuse, in words. It never stops a send. */
	readonly warnings = $derived.by(() =>
		this.#issues.map(
			({ path, message }) => `${labelAt(this.fields, path) || "This request"} ${message}.`,
		),
	);
	/** Names what the user set and this model does not take. */
	readonly leftOut = $derived.by(() => {
		const { values, files } = this.draft.leftOut ?? nothingLeft;
		const used = new Set(attachmentIds(this.request));
		return [
			...Object.values(values).flatMap(({ field, value }) =>
				isOnlyFiles(value) ? [] : field.label,
			),
			...files.flatMap((id) => (used.has(id) ? [] : (this.attachment(id)?.name ?? []))),
		];
	});
	readonly estimate = $derived.by(() => {
		if (!this.spec?.price) return;
		const clipSeconds = Object.fromEntries(
			this.draft.attachments.flatMap(({ id, seconds }) => (seconds ? [[id, seconds]] : [])),
		);
		return this.#props.estimate(this.spec.price, {
			input: this.request,
			schema: this.spec.input,
			clipSeconds,
		});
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
		this.#update({ values, leftOut: next, written: isWritten(this.fields, values, next) });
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
			written: isWritten(fields, next.values, left),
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
		const seconds = await readSeconds(file, kind);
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

	#detachUnused() {
		const { values, leftOut = nothingLeft } = this.draft;
		const others = Object.values(leftOut.values).flatMap(({ value }) => attachmentIds(value));
		const used = new Set([...attachmentIds(values), ...others, ...leftOut.files]);
		const unused = this.draft.attachments.filter(({ id }) => !used.has(id));
		if (!unused.length) return;
		this.#update({ attachments: this.draft.attachments.filter(({ id }) => used.has(id)) });
		for (const { id } of unused) this.#props.ondetach(id);
	}

	/** Hands over a copy of the draft as it is now. The draft itself does not change. */
	send() {
		if (!this.spec || !this.provider?.connected) return;
		const { provider, operation, id } = this.spec;
		const input = buildRequest(this.draft.values);
		const used = new Set(attachmentIds(input));
		this.requested += this.jobs;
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
