import type { Installation } from "../../db/installation";
import { reviewSignerIn } from "../../db/review-signature";

export const tokenFormat = /^([a-f0-9-]{36})\.([a-f0-9]{64})\.([a-f0-9]{64})$/;
export function reviewSigner(installation: Installation) {
	return installation.use(reviewSignerIn);
}
