import type { ImageJob } from "../../db/image-job-store";
import type { reviewSignerIn } from "../../db/review-signature";

type Version = 1 | 2 | 3 | 4;
const previousGuide = "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c";
const currentGuide = "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56";
const textRows = {
	poyo: {
		1: "971dd5620502610c3b8da99844e2d1ceefb8cdd7f82728eb29269287e47d0eab",
		2: "dc498def3b3dcaf0c8e58d74bc74d673c6b01cf4791fae0c044d2580f2a81afa",
		3: "dd61231d970352f8294af83fa59d036f6810112e91ae63e3159aa4c0190de292",
		4: "86724f546cc2cf494193520561d6c0db633df1cd1504d7d77af1c1d8f681f273",
	},
	toapis: {
		1: "5f2ef5992a6acc146a0e4a9c83d5454587c258910021b6c3424b5e99a06a915b",
		2: "dc77d92199c6d550ef3093dd04be9a282351c66bd1dd66396d726fa26f87ab06",
		3: "dc77d92199c6d550ef3093dd04be9a282351c66bd1dd66396d726fa26f87ab06",
		4: "69e61e221621a2a166b48e2828939f6e72a014c6033666d465c47333ea44ceac",
	},
};

// Seal the historical text profiles independently of the reader's pins.
// Allow crossed markers and missing input tags to test even a valid seal.
export function reseal(
	issued: ImageJob,
	sign: Awaited<ReturnType<typeof reviewSignerIn>>,
	version: Version,
	tags: boolean,
	{
		marker = version,
		pins = version,
		crossRevision = false,
		crossGuide = false,
	}: {
		marker?: Version;
		pins?: Version;
		crossRevision?: boolean;
		crossGuide?: boolean;
	} = {},
) {
	if (!issued.contract || !issued.binding) throw Error("Missing shared contract");
	const { id, provider } = issued;
	if (
		issued.model !== "happywan" ||
		issued.operation !== "text-to-video" ||
		(provider !== "poyo" && provider !== "toapis")
	)
		throw Error("Expected HappyWan Standard text fixture");
	const { seal: _, taskSeal: _task, ...stored } = JSON.parse(issued.contract);
	const binding = issued.binding.replace("single-v4:", `single-v${marker}:`);
	stored.delivery.version = version;
	if (provider === "poyo") {
		const currentCatalog = version >= 3;
		stored.revision =
			currentCatalog !== crossRevision
				? "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e"
				: "ecfa1803c30eb12678cc86fac18a51e5ce5fd697";
	} else {
		stored.revision = (version === 4) !== crossRevision ? currentGuide : previousGuide;
		stored.delivery.evidence.guide = (version === 4) !== crossGuide ? currentGuide : previousGuide;
	}
	stored.rowDigest = textRows[provider][pins];
	stored.delivery.rowDigest = stored.rowDigest;
	if (!tags) delete stored.inputTags;
	const seal = sign(
		"shared-single-video-claim-v1",
		id,
		issued.revision,
		binding,
		provider,
		issued.model,
		issued.operation,
		issued.business_id,
		issued.quote,
		issued.accepted_unknown,
		issued.video_terms,
		issued.save_seconds,
		issued.created_at,
		stored,
	);
	const taskSeal =
		issued.task_id === null
			? undefined
			: sign("shared-single-video-task-v1", seal, issued.task_id, issued.submission_recorded_at);
	const contract = JSON.stringify({ ...stored, seal, taskSeal });

	return { ...issued, binding, contract };
}
