import type { MirrorDownloads } from "../../drift/fetch";
import { documentLimit, mirrorFileLimit, specPath } from "../../drift/mirror";
import { errorText } from "../../drift/report";
import type { Baseline } from "../../drift/sources";
import { indexedSpecs, sha256 } from "../../project";

/** The revision HEAD names in a Git smart-HTTP ref advertisement. */
export function headRevision(advertisement: string) {
	for (let at = 0; at < advertisement.length; ) {
		const length = Number.parseInt(advertisement.slice(at, at + 4), 16);
		if (!/^[0-9a-f]{4}$/.test(advertisement.slice(at, at + 4)) || (length > 0 && length < 4))
			throw new Error("The ref advertisement is malformed.");
		if (length === 0) {
			at += 4;
			continue;
		}
		const line = advertisement.slice(at + 4, at + length);
		const match = /^([0-9a-f]{40}) HEAD(?:\0|\n)/.exec(line);
		if (match) return match[1];
		at += length;
	}
	throw new Error("The ref advertisement names no HEAD.");
}

/** Fetch the Poyo.ai catalog and docs index, leaving the listed specs for the shared batches. */
export async function fetchPoyoCatalog(
	record: Baseline["record"],
	revision: "head" | "pinned",
	{ get, save, fetchTo, failures }: MirrorDownloads,
) {
	// The pinned upstream URL names the repository and the artifact path around the revision.
	const [repository, artifact] = record.catalog.upstream
		.replace("https://raw.githubusercontent.com/", "")
		.split(`/${record.catalog.revision}/`);
	let rev: string | undefined = record.catalog.revision;
	if (revision === "head") {
		const refsUrl = `https://github.com/${repository}.git/info/refs?service=git-upload-pack`;
		const refs = await get(refsUrl, mirrorFileLimit);
		try {
			rev = refs === undefined ? undefined : headRevision(refs);
		} catch (error) {
			failures.push({ url: refsUrl, reason: errorText(error) });
			rev = undefined;
		}
	}
	if (rev) {
		save("revision", `${rev}\n`);
		const text = await fetchTo(
			`https://raw.githubusercontent.com/${repository}/${rev}/${artifact}`,
			"capability-catalog.json",
			mirrorFileLimit,
		);
		// A head catalog that differs from the pin is compared entry by entry with the pinned one.
		if (revision === "head" && text !== undefined && sha256(text) !== record.catalog.upstreamSha256)
			await fetchTo(record.catalog.upstream, "pinned-capability-catalog.json", mirrorFileLimit);
	}

	const index = await fetchTo(record.openapi.index, "llms.txt", documentLimit);
	let listed: string[] = [];
	try {
		listed = index === undefined ? [] : indexedSpecs(index);
	} catch (error) {
		failures.push({ url: record.openapi.index, reason: errorText(error) });
	}
	const origin = new URL(record.openapi.index).origin;
	return listed.map((path) => () => {
		const target = specPath(path);
		if (target === null) {
			failures.push({ url: path, reason: "unsafe spec path, not fetched" });
			return Promise.resolve();
		}
		return fetchTo(`${origin}${path}`, target, documentLimit);
	});
}
