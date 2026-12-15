import type { Installation } from "../../db/installation";
import { reviewSignerIn } from "../../db/review-signature";

// No current issuer (including the guarded trials) may claim or replay a reserved UUIDv8.
const v4 = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
export const reviewIdV4 = new RegExp(`^${v4}$`);
export const tokenFormat = new RegExp(`^(${v4})\\.([a-f0-9]{64})\\.([a-f0-9]{64})$`);
export function reviewSigner(installation: Installation) {
	return installation.use(reviewSignerIn);
}
