import { createContext } from "svelte";
import { isObject, type Json, type JsonObject } from "#lib/core/json.ts";
import { type ModelKey, type ModelSpec, modelKey } from "#lib/core/model.ts";
import type { Estimate } from "#lib/core/price.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { type Attachment, newAttachmentId, readSeconds, type Upload } from "./attachments.ts";
import { labelAt, readForm } from "./fields.ts";
import { kindOfFile, type MediaKind } from "./media.ts";
import { type Provider, reservedFor } from "./models.ts";
import type { Estimator } from "./price.ts";
import {
	attachmentIds,
	buildRequest,
	carry,
	findReserved,
	type Path,
	place,
	replaceFiles,
	touched,
	type Values,
	withLinks,
} from "./values.ts";

export type Draft = {
	model?: ModelKey;
	values: Values;
	attachments: Attachment[];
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
export type FailedSends = {
	count: number;
	/** Why the last one failed. */
	message: string;
	retry: () => void;
	dismiss: () => void;
};

export type Issue = { path: Path; message: string };
export type Validator = (schema: JsonSchema, value: Json) => Issue[];

/** An earlier job that a task ID field can point to. */
export type EarlierJob = { task: string; title: string; provider: string };

export type ComposerProps = {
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

export const jobLimit = 20;

/** The draft and everything that follows from it. */
export class Composer {
	readonly #props: ComposerProps;
	/** Values set for other models, offered again when a model takes them. */
	#earlier: Values = {};
	/** What the user typed as JSON, while it differs from the form. */
	#json = $state<{ text: string; error?: string }>();
	/** Jobs handed over since the page opened. */
	requested = $state(0);
	/** Why a file was not added. */
	fileNotice = $state("");

	constructor(props: ComposerProps) {
		this.#props = props;
	}

	readonly draft = $derived.by(() => this.#props.draft ?? emptyDraft);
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
	readonly jsonText = $derived.by(() => this.#json?.text ?? JSON.stringify(this.request, null, 2));
	readonly jsonError = $derived.by(() => this.#json?.error);
	readonly earlierJobs = $derived.by(() =>
		(this.#props.earlierJobs ?? []).filter(({ provider }) => provider === this.spec?.provider),
	);

	#reservedOf(spec: ModelSpec) {
		const provider = this.#props.providers.find(({ id }) => id === spec.provider);
		return reservedFor(spec, provider?.reservedFields);
	}

	#update(change: Partial<Draft>) {
		this.#props.draft = { ...this.draft, ...change };
	}

	setJobs(jobs: string) {
		this.#update({ jobs });
	}

	/** Takes a change made in the form. */
	change(values: Values) {
		const kept = new Set(attachmentIds(values));
		const removed = new Set(attachmentIds(this.draft.values).filter((id) => !kept.has(id)));
		if (removed.size)
			this.#earlier = replaceFiles(this.#earlier, (id) =>
				removed.has(id) ? undefined : id,
			) as Values;
		this.#update({ values });
		if (!this.#json?.error) this.#json = undefined;
		this.fileNotice = "";
		this.#detachUnused();
	}

	chooseModel(spec: ModelSpec) {
		const { values, attachments } = this.draft;
		const known = new Set(this.fields.map((field) => field.name));
		const others = Object.entries(this.#earlier).filter(([name]) => !known.has(name));
		this.#earlier = { ...Object.fromEntries(others), ...touched(this.fields, values) };
		this.#json = undefined;
		this.fileNotice = "";
		const next = carry(
			this.#earlier,
			readForm(spec.input, this.#reservedOf(spec)),
			(field, value) =>
				!this.#props.validate(field.schema, withLinks(buildRequest({ value }).value ?? null))
					.length,
			(id) => attachments.find((attachment) => attachment.id === id)?.kind,
		);
		const { provider, operation, id } = spec;
		this.#update({ model: { provider, operation, id }, values: next, continues: undefined });
	}

	/** Reads edited JSON. The form changes only when the text is a request that can be sent. */
	editJson(text: string) {
		let error: string | undefined;
		try {
			const input: Json = JSON.parse(text);
			const reserved = findReserved(input, this.#reserved);
			if (!isObject(input)) error = "The request must be an object in braces.";
			else if (reserved) error = `Siluet sets ${reserved} itself. Remove it here.`;
			else this.#update({ values: input });
		} catch {
			error = "This is not complete JSON.";
		}
		this.#json = { text, error };
	}

	/** Shows the form's request again. */
	resetJson() {
		this.#json = undefined;
	}

	/** Tidies valid JSON once the user is done with it. */
	settleJson() {
		if (!this.#json?.error) this.#json = undefined;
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
		const used = new Set([...attachmentIds(this.draft.values), ...attachmentIds(this.#earlier)]);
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
