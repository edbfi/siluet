import type { Installation } from "../../db/installation";
import { reviewSignerIn } from "../../db/review-signature";

const uuid = (version: 4 | 8) =>
	`[0-9a-f]{8}-[0-9a-f]{4}-${version}[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}`;
const token = (version: 4 | 8) =>
	new RegExp(`^(${uuid(version)})\\.([a-f0-9]{64})\\.([a-f0-9]{64})$`);
export const reviewIdV4 = new RegExp(`^${uuid(4)}$`);
export const tokenFormat = token(4);
export const productionToken = token(8);
const reserved = new RegExp(`^${uuid(8)}$`);

// A routing marker, never authority. Match originalClaimSql in db/set-retry.ts.
export const isProductionSeedream = (id: string) => reserved.test(id);

export function productionReviewId() {
	// Preserve the variant and all 122 random bits.
	const id = crypto.randomUUID();
	return `${id.slice(0, 14)}8${id.slice(15)}`;
}

export function reviewSigner(installation: Installation) {
	return installation.use(reviewSignerIn);
}
