/**
 * One stored file, whatever signs or spells its link: host and path without the scheme, query or
 * fragment. A store can sign the same file again, so a submitted clip or sound that comes back can
 * differ in its query alone.
 *
 * When two addresses may name one file, this treats them as one. Each escape is read as its byte,
 * so `%2F` is `/` and a malformed escape leaves the others readable. Default ports, repeated
 * slashes and a trailing slash make no difference. That can withhold an honest result, which is
 * safer than saving the creator's own file as one.
 */
export function mediaFile(url: URL) {
	const port = url.port === "443" || url.port === "80" ? "" : url.port;
	const path = url.pathname
		.replace(/%([0-9a-f]{2})/gi, (_, byte) => String.fromCharCode(Number.parseInt(byte, 16)))
		.replace(/\/+/g, "/")
		.replace(/\/$/, "");
	return `${url.hostname.replace(/\.$/, "")}${port && `:${port}`}${path}`;
}
