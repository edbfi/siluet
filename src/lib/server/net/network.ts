import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicHost } from "./public-address";

/** The two things Siluet asks of the outside network. Tests replace them. */
export type Network = {
	resolve(hostname: string): Promise<string>;
	request(url: URL, init: BunFetchRequestInit): Promise<Response>;
};

export const network: Network = {
	resolve: async (hostname) => (await lookup(hostname)).address,
	request: (url, init) => fetch(url, init),
};

/** The address is not one Siluet may contact. */
export class BlockedAddress extends Error {
	constructor() {
		super("The address is not a public HTTPS address.");
	}
}

/**
 * Look the host up once and check the result. The request then goes to exactly that address, so a
 * second lookup cannot lead it into the local network.
 * https://bun.com/docs/runtime/networking/fetch#connecting-to-a-specific-address
 */
export async function pin(url: URL, { resolve }: Network) {
	if (url.protocol !== "https:" || url.username || url.password || !isPublicHost(url.hostname))
		throw new BlockedAddress();
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	const address = isIP(hostname) ? hostname : await resolve(hostname);
	const family = isIP(address);
	const literal = new URL(family === 6 ? `https://[${address}]` : `https://${address}`).hostname;
	if (!family || !isPublicHost(literal)) throw new BlockedAddress();
	const target = new URL(url);
	target.hostname = literal;
	return { target, host: url.host, hostname };
}

/** Request options that keep a pinned request on its address and its reply as sent. */
export const pinnedInit = ({ hostname }: { hostname: string }) =>
	({
		redirect: "manual",
		credentials: "omit",
		keepalive: false,
		proxy: false,
		decompress: false,
		tls: { serverName: hostname, rejectUnauthorized: true },
	}) satisfies BunFetchRequestInit;
