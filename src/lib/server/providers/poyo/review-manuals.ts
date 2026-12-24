import { isLocalizedKey } from "../../../shared/image-studio/references";
import { isPoyoHappyWan } from "../../../shared/media-catalog/poyo-happywan";
import {
	type PricedKey,
	type QueueKey,
	sameQueueKey,
} from "../../../shared/media-catalog/queue-row";
import { kling21StartTier } from "../../../shared/video-studio/kling21";
import {
	kling30PairTier,
	klingO3PairTier,
	klingO3StartTier,
} from "../../../shared/video-studio/kling30-pair";
import { klingTurboStartTier } from "../../../shared/video-studio/kling30-turbo";
import { isKling45 } from "../../../shared/video-studio/kling45";
import { isMuseVideoGeneration } from "../../../shared/video-studio/muse-video";
import { isPixverseV7 } from "../../../shared/video-studio/pixverse";
import { isPoyoHailuo, isPoyoHailuoStart } from "../../../shared/video-studio/poyo-hailuo";
import { isSeedance26Text } from "../../../shared/video-studio/seedance26";
import { standardManual } from "./catalog/frames/seedance26";
import { ideogramMaskEvidence } from "./catalog/references";
import { hailuoHost, hailuoSpec } from "./catalog/video/hailuo";
import { happyWanManual } from "./catalog/video/happywan";
import { isPoyoKling4, kling4Manual } from "./catalog/video/kling4";
import { kling21Manual } from "./catalog/video/kling21";
import {
	kling25Maker,
	kling25Manual,
	kling25Page,
	kling25Spec,
	kling25Text,
} from "./catalog/video/kling25";
import { kling30Manual, klingO3Manual } from "./catalog/video/kling30-pair";
import { klingTurboManual } from "./catalog/video/kling30-turbo";
import { kling45Manual } from "./catalog/video/kling45";
import { museVideoManual } from "./catalog/video/muse";
import { pixverseManual } from "./catalog/video/pixverse";
import { isVeoImage } from "./catalog/video/schemas";
import projection from "./review-manuals.json";

export type ReviewManualPins = Readonly<Record<string, string>>;

/** Manual evidence belongs to unused Review terms. Existing job contracts keep their row digest. */
export function reviewManualTerms(
	key: PricedKey | { readonly provider: "toapis"; readonly model: string },
	pins: ReviewManualPins = projection,
): readonly string[] {
	if (key.provider !== "poyo" || !Object.hasOwn(pins, key.model)) return [];
	if (sameQueueKey(kling25Text, key)) {
		const prefix = `${key.model}:${key.operation}`;
		const ids = [key.model, `${prefix}:spec`, `${prefix}:page`, `${prefix}:maker`];
		return ids.every((id) => Object.hasOwn(pins, id)) ? ids.map((id) => pins[id]) : [];
	}
	const host = `${key.model}:first-frame-to-video`;
	return isPoyoHailuoStart(key) && Object.hasOwn(pins, host)
		? [pins[key.model], pins[host]]
		: [pins[key.model]];
}

export function reviewManualProblem(key: QueueKey, pins?: ReviewManualPins) {
	if (isSeedance26Text(key) && reviewManualTerms(key, pins)[0] !== standardManual.sha256)
		return "Seedance 2.6 documentation changed. Review is required.";
	if (isLocalizedKey(key) && reviewManualTerms(key, pins)[0] !== ideogramMaskEvidence.manual.sha256)
		return "Ideogram 4.6 Edit documentation changed. Review is required.";
	if (kling21StartTier(key) && reviewManualTerms(key, pins)[0] !== kling21Manual.sha256)
		return "Kling 2.1 Standard documentation changed. Review is required.";
	if (sameQueueKey(kling25Text, key)) {
		const [manual, spec, page, maker] = reviewManualTerms(key, pins);
		if (
			manual !== kling25Manual.sha256 ||
			spec !== kling25Spec.sha256 ||
			page !== kling25Page.sha256 ||
			maker !== kling25Maker.sha256
		)
			return "Kling 2.5 Turbo Pro documentation changed. Review is required.";
	}
	if (klingTurboStartTier(key) && reviewManualTerms(key, pins)[0] !== klingTurboManual.sha256)
		return "Kling 3.0 Turbo Standard documentation changed. Review is required.";
	if (
		(klingO3PairTier(key) || klingO3StartTier(key)) &&
		reviewManualTerms(key, pins)[0] !== klingO3Manual.sha256
	)
		return "Kling O3 Standard documentation changed. Review is required.";
	if (kling30PairTier(key) && reviewManualTerms(key, pins)[0] !== kling30Manual.sha256)
		return "Kling 3.0 Standard documentation changed. Review is required.";
	if (isPoyoHailuo(key)) {
		const [spec, host] = reviewManualTerms(key, pins);
		if (
			spec !== `openapi:sha256:${hailuoSpec.sha256}` ||
			(isPoyoHailuoStart(key) && host !== hailuoHost.sha256)
		)
			return "Hailuo 2.3 documentation changed. Review is required.";
	}
	if (isKling45(key) && reviewManualTerms(key, pins)[0] !== kling45Manual.sha256)
		return "Kling 4.5 Preview documentation changed. Review is required.";
	if (isPixverseV7(key) && reviewManualTerms(key, pins)[0] !== pixverseManual.sha256)
		return "PixVerse V7 documentation changed. Review is required.";
	if (isMuseVideoGeneration(key) && reviewManualTerms(key, pins)[0] !== museVideoManual.sha256)
		return "Muse Video 2 documentation changed. Review is required.";
	if (isPoyoHappyWan(key) && reviewManualTerms(key, pins)[0] !== happyWanManual.sha256)
		return "HappyWan documentation changed. Review is required.";
	if (isPoyoKling4(key) && reviewManualTerms(key, pins)[0] !== kling4Manual.sha256)
		return "Kling 4.0 documentation changed. Review is required.";
	if (
		isVeoImage(key) &&
		reviewManualTerms(key, pins)[0] !==
			"22016a650e0cec0ba093b9b38718b236880506c507f6e679abe7da9a50cce1e2"
	)
		return "Veo documentation changed. Review is required.";
	return null;
}
