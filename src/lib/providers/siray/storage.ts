import { createHash, createHmac } from "node:crypto";
import { type DriverContext, ProviderError, type UploadFile } from "../../core/driver";
import { isObject, type JsonObject } from "../../core/json";
import { failure, request } from "../http";

// The API documentation does not describe uploads. This follows the official SDKs, such as
// https://github.com/siray-ai/siray-python

const defaultRegion = "cn-bj";

const printable = (value: unknown) =>
	typeof value === "string" && /^[\x21-\x7e]+$/.test(value) ? value : undefined;

/** The address without a slash at its end. The SDKs also take a host alone. */
function endpoint(value: unknown) {
	const text = printable(value);
	const address = text?.includes("://") ? text : `https://${text}`;
	if (!text || !URL.canParse(address)) return undefined;
	const { protocol, username, password, search, hash, origin, pathname } = new URL(address);
	if (protocol !== "https:" || username || password || search || hash) return undefined;
	return origin + pathname.replace(/\/+$/, "");
}

/** Where the provider lets one file go. Its error never quotes the reply, which holds credentials. */
function readPlace(data: JsonObject, name: string) {
	const credentials = isObject(data.credentials) ? data.credentials : {};
	const id = printable(credentials.access_key_id);
	const secret = printable(credentials.access_key_secret);
	const token = printable(credentials.security_token);
	const region = printable(credentials.region || defaultRegion);
	const bucket = printable(data.bucket_name);
	const folder = data.upload_path ? printable(data.upload_path) : "";
	const upload = endpoint(data.upload_endpoint);
	const access = endpoint(data.access_endpoint);
	const path = [...(folder ?? "").split("/").filter(Boolean), name];
	const isSafe = ![bucket, ...path].some((part) => part === "." || part === "..");
	if (!id || !secret || !token || !region || !bucket || !upload || folder === undefined || !isSafe)
		throw new ProviderError("unavailable", "The provider named no usable place for the file.");
	if (!access)
		throw new ProviderError("unavailable", "The provider named no address to read the file from.");
	const key = path.map(encode).join("/");
	return {
		credentials: { id, secret, region },
		token,
		target: new URL(`${upload}/${encode(bucket)}/${key}`),
		link: `${access}/${key}`,
	};
}

/** The signature needs these characters escaped as well. */
const encode = (part: string) =>
	encodeURIComponent(part).replace(
		/[!'()*]/g,
		(sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
	);

/**
 * The `Authorization` for a PUT with these headers, whose names are in lower case.
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
 */
export function signPut(
	target: URL,
	headers: Record<"x-amz-date" | "x-amz-content-sha256", string> & Record<string, string>,
	{ id, secret, region }: { id: string; secret: string; region: string },
) {
	const signed: Record<string, string> = { ...headers, host: target.host };
	const names = Object.keys(signed).sort();
	const time = headers["x-amz-date"];
	const scope = [time.slice(0, 8), region, "s3", "aws4_request"];
	const canonical = [
		"PUT",
		target.pathname,
		"",
		...names.map((name) => `${name}:${signed[name]}`),
		"",
		names.join(";"),
		headers["x-amz-content-sha256"],
	].join("\n");
	const digest = createHash("sha256").update(canonical).digest("hex");
	const key = scope.reduce<string | Buffer>(
		(last, part) => createHmac("sha256", last).update(part).digest(),
		`AWS4${secret}`,
	);
	const signature = createHmac("sha256", key)
		.update(["AWS4-HMAC-SHA256", time, scope.join("/"), digest].join("\n"))
		.digest("hex");
	return `AWS4-HMAC-SHA256 Credential=${id}/${scope.join("/")},SignedHeaders=${names.join(";")},Signature=${signature}`;
}

/** The SHA-256 of a file, read as a stream. The storage compares it with what arrives. */
export async function hashFile(file: UploadFile) {
	const hash = createHash("sha256");
	let size = 0;
	try {
		for await (const chunk of file.stream()) {
			hash.update(chunk);
			size += chunk.byteLength;
		}
	} catch {
		size = -1;
	}
	if (size !== file.size)
		throw new ProviderError("unavailable", "The whole file could not be read.");
	return hash.digest("hex");
}

/** Sends the file to the place in `data` and returns its link. */
export async function store(
	context: DriverContext,
	data: JsonObject,
	file: UploadFile,
	sha256: string,
) {
	const { credentials, token, target, link } = readPlace(data, file.name);
	const headers = {
		"content-type": file.type,
		"x-amz-content-sha256": sha256,
		"x-amz-date": new Date().toISOString().replace(/[-:]|\.\d+/g, ""),
		"x-amz-security-token": token,
	};
	const { ok, status, retryAfterMs } = await request(context, target.href, {
		method: "PUT",
		headers: {
			...headers,
			"Content-Length": String(file.size),
			Authorization: signPut(target, headers, credentials),
		},
		body: file.stream(),
	});
	if (ok) return link;
	if (status === 413 || status === 429) throw failure(status, "", retryAfterMs);
	// A 401 or 403 is about the temporary credentials, not the owner's key.
	throw new ProviderError("unavailable", `The provider's storage answered with HTTP ${status}.`);
}
