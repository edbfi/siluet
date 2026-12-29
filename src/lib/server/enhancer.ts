import { sql } from "drizzle-orm";
import type { EnhanceInput, EnhanceResult, EnhancerConfig } from "../core/enhancer";
import { complete, includesTextEndpoint } from "../providers/text";
import type { Diagnostics } from "./diagnostics";
import type { Network } from "./net/network";
import { createProviderFetch } from "./net/provider-fetch";
import { isPublicHost } from "./net/public-address";
import { readPreference } from "./preferences";
import { messagesFor, parseAnswer } from "./prompt-templates";
import { takeStart } from "./rate-limits";
import type { Connection, Storage } from "./storage/storage";

type Credentials = Omit<EnhancerConfig, "revision"> & { key: string };
type Row = { revision: number; sealed: string | null };
const changed = "This connection changed. Reopen Prompt enhancer settings to review it.";
const lane = { provider: "prompt-enhancer", kind: "submit" } as const;
const limit = { count: 12, perMs: 60_000 };

function canonicalBase(value: string) {
	const text = value.trim();
	if (text.length > 2048 || !/^https:\/\/[^/]/i.test(text) || /[\s\\?#\p{Cc}]/u.test(text))
		return null;
	const url = URL.parse(text);
	if (
		!url ||
		url.username ||
		url.password ||
		!isPublicHost(url.hostname) ||
		includesTextEndpoint(url)
	)
		return null;
	return url.href.replace(/\/+$/, "");
}

export function createEnhancer(
	storage: Storage,
	{
		diagnostics,
		network,
		signal,
		now = Date.now,
	}: { diagnostics?: Diagnostics; network?: Network; signal?: AbortSignal; now?: () => number },
) {
	const fetch = createProviderFetch({
		network,
		signal,
		maxBytes: 512 * 1024,
		bounds: { connectMs: 30_000, stallMs: 30_000, replyMs: 90_000 },
		// The connection is private, and even a request ID can echo the prompt or key.
		onExchange({ failure, status, ms }) {
			if (!failure && (status ?? 0) < 400) return;
			diagnostics?.record({
				level: "warning",
				type: "enhancer.request",
				message: failure
					? `The text request failed (${failure}).`
					: `The text provider returned HTTP ${status}.`,
				detail: { status, ms },
			});
		},
	});

	async function connection(db: Pick<Connection, "get">) {
		const row = await db.get<Row>(sql`SELECT revision, sealed FROM enhancer WHERE singleton=1`);
		const revision = row?.revision ?? 0;
		const json = row?.sealed && storage.secrets.open("enhancer", [revision], row.sealed);
		return { revision, credentials: json ? (JSON.parse(json) as Credentials) : null };
	}

	function update(revision: number, input: Credentials | null) {
		return storage.transaction(async (tx) => {
			const stored = await connection(tx);
			if (stored.revision !== revision) return changed;
			const next = revision + 1;
			let sealed = null;
			if (input) {
				const base = canonicalBase(input.base);
				if (!base)
					return "Enter a public HTTPS base URL without credentials, query, fragment or /chat/completions.";
				const model = input.model.trim();
				if (!model || model.length > 512 || /\p{Cc}/u.test(model)) return "Enter a valid model ID.";
				const saved = stored.credentials;
				const key = input.key.trim() || (saved?.base === base && saved.key);
				if (!key || key.length > 1024 || !/^[!-~]+$/.test(key))
					return "Enter the API key for this base URL.";
				if (model.includes(key) || base.includes(key))
					return "Keep the API key out of the model ID and base URL.";
				sealed = storage.secrets.seal(
					"enhancer",
					[next],
					JSON.stringify({ base, model, key, early: input.early }),
				);
			}
			await tx.run(sql`INSERT INTO enhancer VALUES (1, ${next}, ${sealed})
				ON CONFLICT (singleton) DO UPDATE SET revision=excluded.revision, sealed=excluded.sealed`);
			return null;
		});
	}

	/** Commit only a receipt and a rate start. A lost answer must never trigger another charge. */
	function claim(input: EnhanceInput) {
		return storage.transaction(async (tx) => {
			const { credentials, revision } = await connection(tx);
			if (revision !== input.revision)
				return {
					error: "Connection changed. Check the text model before continuing.",
					changed: true as const,
				};
			if (!credentials) return { error: "Set up the prompt enhancer in Settings first." };
			if (input.action === "format" && input.instructions.trim() && !credentials.early)
				return { error: "Format the prompt before adding instructions." };
			if (input.action === "suggest" && !(await readPreference(tx, "creativeSuggestions")))
				return { error: "Turn on Creative suggestions in Settings → Privacy first." };
			if (await tx.get(sql`SELECT 1 FROM enhancement WHERE id=${input.requestId}`))
				return { error: "This request was already started. It was not repeated." };
			if (!(await takeStart(tx, lane, limit, now())).taken)
				return { error: "Too many prompt requests. Wait a minute before sending another." };
			await tx.run(sql`INSERT INTO enhancement VALUES (${input.requestId})`);
			return credentials;
		});
	}

	return {
		async read(): Promise<EnhancerConfig> {
			const { credentials, revision } = await storage.use(connection);
			return {
				base: credentials?.base ?? "",
				model: credentials?.model ?? "",
				early: credentials?.early ?? false,
				revision,
			};
		},
		save: (input: EnhancerConfig & { key: string }) => update(input.revision, input),
		disconnect: (revision: number) => update(revision, null),
		async request(input: EnhanceInput, stop?: AbortSignal): Promise<EnhanceResult> {
			const saved = await claim(input);
			if ("error" in saved) return saved;
			const { key, base, model } = saved;
			const deadline = AbortSignal.timeout(120_000);
			const context = { fetch, key, signal: stop ? AbortSignal.any([stop, deadline]) : deadline };
			try {
				const reply = await complete(context, base, model, messagesFor(input));
				if ("error" in reply) return reply;
				const result = parseAnswer(input, reply.content);
				// Suggestions are decoded from JSON, which can escape part of the key.
				const text = "critique" in result ? [result.critique, ...result.ideas] : [reply.content];
				if (text.some((part) => part.includes(key)))
					return { error: "The provider included private information in its reply." };
				return result;
			} catch {
				return {
					error: "No usable reply arrived. Check your provider before sending another request.",
				};
			}
		},
	};
}
