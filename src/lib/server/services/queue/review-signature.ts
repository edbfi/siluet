import { createHash, timingSafeEqual } from "node:crypto";
import type { Installation } from "../../db/installation";
import { reviewSignerIn } from "../../db/review-signature";

const uuid = (version: 4 | 5 | 6 | 7 | 8) =>
	`[0-9a-f]{8}-[0-9a-f]{4}-${version}[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}`;
const token = (version: 4 | 5 | 6 | 7 | 8) =>
	new RegExp(`^(${uuid(version)})\\.([a-f0-9]{64})\\.([a-f0-9]{64})$`);
export const reviewIdV4 = new RegExp(`^${uuid(4)}$`);
export const tokenFormat = token(4);
export const h3Token = token(5);
const h3Id = new RegExp(`^${uuid(5)}$`);
export const productionToken = token(8);
export const sharedToken = token(7);
const sharedId = new RegExp(`^${uuid(7)}$`);
const reserved = new RegExp(`^${uuid(8)}$`);

// A routing marker, never authority. Match originalClaimSql in db/set-retry.ts.
export const isProductionSeedream = (id: string) => reserved.test(id);

export const isProductionH3 = (id: string) => h3Id.test(id);
export const isSharedOriginal = (id: string) => sharedId.test(id);
// Shared delivery admits only the single-video kind. The signed claim is checked separately.
export const isOriginalVideoId = (id: string) => isProductionH3(id) || isSharedOriginal(id);
export const isProductionOriginal = (id: string) =>
	isProductionSeedream(id) || isOriginalVideoId(id);

// RFC 9562 UUIDv5, network byte order. The random name never includes creator data.
const h3Namespace = Buffer.from("5ac8c7c351f744ee8f3197353f690228", "hex");
export function h3ReviewId(name: string = crypto.randomUUID()) {
	const hash = createHash("sha1").update(h3Namespace).update(name, "utf8").digest();
	hash[6] = (hash[6] & 15) | 0x50;
	hash[8] = (hash[8] & 63) | 0x80;
	const id = hash.toString("hex", 0, 16);
	return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join(
		"-",
	);
}

// RFC 9562 UUIDv7. Keep UUIDv4's variant and all 74 random bits after the version.
export function sharedReviewId(now: number) {
	if (!Number.isInteger(now) || now < 0 || now > 0xffffffffffff)
		throw new RangeError("Invalid shared Review timestamp");
	const time = now.toString(16).padStart(12, "0");
	return `${time.slice(0, 8)}-${time.slice(8)}-7${crypto.randomUUID().slice(15)}`;
}

export function productionReviewId() {
	// Preserve the variant and all 122 random bits.
	const id = crypto.randomUUID();
	return `${id.slice(0, 14)}8${id.slice(15)}`;
}

export function reviewSigner(installation: Installation) {
	return installation.use(reviewSignerIn);
}

export const wanToken = token(6);
export const wanId = new RegExp(`^${uuid(6)}$`);

// RFC 9562 UUIDv6. Timestamp in 100 ns units since the Gregorian epoch.
// Fresh random sequence and multicast node for every Review, including within a millisecond.
export function wanReviewId(now: number) {
	const time = (BigInt(Math.trunc(now)) * 10000n + 0x01b21dd213814000n)
		.toString(16)
		.padStart(15, "0");
	const random = crypto.getRandomValues(Buffer.alloc(8));
	random[0] = (random[0] & 63) | 0x80;
	random[2] |= 1;
	return [
		time.slice(0, 8),
		time.slice(8, 12),
		`6${time.slice(12)}`,
		random.toString("hex", 0, 2),
		random.toString("hex", 2),
	].join("-");
}

export function sameContract(stored: string, expected: string) {
	const bytes = Buffer.from(stored);
	const signed = Buffer.from(expected);
	return bytes.length === signed.length && timingSafeEqual(bytes, signed);
}
