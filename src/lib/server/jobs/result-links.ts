import type { Storage } from "../storage/storage";

/** Where a result's file can be fetched. Anyone with such a link can, so links are stored sealed. */
export type Links = { url: string; fallbackUrl?: string };

export const sealLinks = (
	{ secrets }: Storage,
	job: string,
	position: number,
	{ url, fallbackUrl }: Links,
) => secrets.seal("result-link", [job, position], JSON.stringify({ url, fallbackUrl }));

export function openLinks({ secrets }: Storage, job: string, position: number, sealed: string) {
	const opened = secrets.open("result-link", [job, position], sealed);
	return opened ? (JSON.parse(opened) as Links) : null;
}
