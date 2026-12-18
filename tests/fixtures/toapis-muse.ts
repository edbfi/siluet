import { sql } from "drizzle-orm";
import type { Installation } from "../../src/lib/server/db/installation";
import { reviewSignerIn } from "../../src/lib/server/db/review-signature";

// Captured offline from the December 18 pre-redirect build. Keep the four
// contracts independent of the current catalog and sign with the test installation.
const common = [
	"Siluet omits the separate moderation option (metadata.nsfw_check) and error language (metadata.language). ToAPIs does not state their defaults.",
	"ToAPIs does not document disable_nsfw for this model. Siluet sends disable_nsfw: false anyway. Whether ToAPIs accepts it or applies it is unverified. If ToAPIs rejects the request, Siluet does not resend it without the field.",
	"Gallery saves complete H.264/AAC MP4 files up to 10 seconds, the provider's documented maximum for this mode, plus 1 second for container rounding, within its size and dimension limits. A completed billable clip outside them stays with the provider.",
	"ToAPIs specifies one 720p MP4 with sound. The codecs are unspecified.",
	"ToAPIs listed muse-video for this key at 2026-12-18 12:00:00 UTC.",
];
const rate =
	"ToAPIs bills per second. Siluet has no rate for Muse Video. The rounding rules and any extra charges for references are unknown.";
const videoText = [
	"Selected output · 720p · 5:4",
	"Seedance 2.5 is the verified ToAPIs representative for text-to-video. Muse Video was not tested individually against ToAPIs. Options from ToAPIs’ API reference read 2026-12-13 (bf1cf11749188eb566c02dfc4914a2d2c8cc23b2b5935abf0487c9975189201e).",
	...common,
	"Gallery limits the video to 64 MiB, 1,920 px per edge and 2,073,600 total pixels.",
	rate,
];
const videoReferences = [
	"Standard Seedance 2 Mini is the verified ToAPIs representative for public image references. Muse Video was not tested individually against ToAPIs. Options from ToAPIs’ API reference read 2026-12-13 (bf1cf11749188eb566c02dfc4914a2d2c8cc23b2b5935abf0487c9975189201e).",
	...common,
	"720p · 16:9 · 3 reference images. Gallery limits the video to 64 MiB, 1,920 px per edge and 2,073,600 total pixels.",
	"Siluet sends the complete links to ToAPIs in the order shown, including queries and fragments. ToAPIs does not say whether it uses that order or accepts repeated links.",
	"ToAPIs may reject images over the combined 11 MiB limit. Siluet checks only the link syntax and count. It never opens the links or measures the images.",
	rate,
];
const reviews = {
	"text-to-image": {
		draft: {
			model: "muse-image",
			operation: "text-to-image",
			prompt: "Glacier in sunlight save",
			options: { size: "1:1" },
		},
		contract: {
			v: 1,
			operationKey: {
				model: "muse-image",
				operation: "text-to-image",
				provider: "toapis",
				route: "POST /v1/images/generations",
			},
			revision: "d1365c6d3f2c49b3a677ef6829e3a32e02ed5ad277738e402a2ce2566889b16c",
			rowDigest: "cf88d2bf367075eb20328b4767dc02c336e61332f30a5cacd34312dc3f7a9162",
			adapter: "toapis-image-v1",
			statusRoute: "GET /v1/images/generations/{task_id}",
			result: { envelope: "toapis-image-v1", responseModel: "muse-image" },
			formats: { sent: null, expected: null },
		},
		terms: "32a56d11b65fa7557bc32c603b2f28a005d11075a48331271882c6a0236a3d51",
		videoTerms: null,
	},
	"reference-image-edit": {
		draft: {
			model: "muse-image",
			operation: "reference-image-edit",
			prompt: "Glacier in sunlight save",
			options: { size: "1:1" },
			references: [
				{ kind: "url", url: "https://images.example.org/tiles/1.png" },
				{ kind: "url", url: "https://images.example.org/tiles/2.png" },
				{ kind: "url", url: "https://images.example.org/tiles/3.png" },
				{ kind: "url", url: "https://images.example.org/tiles/4.png" },
				{ kind: "url", url: "https://images.example.org/tiles/5.png" },
				{ kind: "url", url: "https://images.example.org/tiles/6.png" },
				{ kind: "url", url: "https://images.example.org/tiles/7.png" },
				{ kind: "url", url: "https://images.example.org/tiles/8.png" },
				{ kind: "url", url: "https://images.example.org/tiles/9.png" },
				{ kind: "url", url: "https://images.example.org/tiles/10.png" },
			],
		},
		contract: {
			v: 1,
			operationKey: {
				model: "muse-image",
				operation: "reference-image-edit",
				provider: "toapis",
				route: "POST /v1/images/generations",
			},
			revision: "d1365c6d3f2c49b3a677ef6829e3a32e02ed5ad277738e402a2ce2566889b16c",
			rowDigest: "024aab84b2e682dd033a502ce6d46f4f057bd27e0faa5ec40041b09ba556cd2b",
			adapter: "toapis-image-v1",
			statusRoute: "GET /v1/images/generations/{task_id}",
			result: { envelope: "toapis-image-v1", responseModel: "muse-image" },
			formats: { sent: null, expected: null },
		},
		terms: "bb61b476419a02a6dac21ec47e54ea05da3bc520bed9046c8928aca4283d2900",
		videoTerms: null,
	},
	"text-to-video": {
		draft: {
			model: "muse-video",
			operation: "text-to-video",
			prompt: " Snow falling under a street lamp ",
			options: { duration: 10, aspect_ratio: "5:4" },
		},
		contract: {
			v: 1,
			operationKey: {
				provider: "toapis",
				model: "muse-video",
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			revision: "bf1cf11749188eb566c02dfc4914a2d2c8cc23b2b5935abf0487c9975189201e",
			rowDigest: "adcfc1eae56c3aef3550d5c56da5edf26a85759ad963573d7f26dfd02bc3ad40",
			adapter: "toapis-video-v1",
			statusRoute: "GET /v1/videos/generations/{task_id}",
			result: { envelope: "toapis-video-v1", responseModel: "muse-video" },
			formats: { sent: null, expected: "video/mp4" },
		},
		terms: "19507c71ea775c658b7389b2156b234cbed961e5e123fabfad2ea1225993e221",
		videoTerms: videoText,
	},
	"image-reference-to-video": {
		draft: {
			model: "muse-video",
			operation: "image-reference-to-video",
			prompt: " Snow falling under a street lamp ",
			options: { duration: 2, aspect_ratio: "16:9" },
			references: [
				" https://one.example.org/lamp.png?key=X%2b+Y#crop ",
				" https://two.example.org/snow.jpg?key=%2F ",
				" https://one.example.org/lamp.png?key=X%2b+Y#crop ",
			],
		},
		contract: {
			v: 1,
			operationKey: {
				provider: "toapis",
				model: "muse-video",
				route: "POST /v1/videos/generations",
				operation: "image-reference-to-video",
			},
			revision: "bf1cf11749188eb566c02dfc4914a2d2c8cc23b2b5935abf0487c9975189201e",
			rowDigest: "5086c038df86d7c20d2dd61e5e5725a2db9ea934100eadab83da662a9fad72fb",
			adapter: "toapis-video-v1",
			statusRoute: "GET /v1/videos/generations/{task_id}",
			result: { envelope: "toapis-video-v1", responseModel: "muse-video" },
			formats: { sent: null, expected: "video/mp4" },
			references: 3,
		},
		terms: "e0e735f894af9b8b7defc575c5b80e1777ca23140b12f3364000d449d909f5c3",
		videoTerms: videoReferences,
	},
} as const;

export async function priorMuseReview(
	db: Installation,
	operation: keyof typeof reviews,
	owner = "owner",
) {
	const { draft, contract, terms, videoTerms } = reviews[operation];
	const id = crypto.randomUUID();
	const { provider, model, route } = contract.operationKey;
	const key = { provider, model, route, operation };
	const video = !!videoTerms;
	const sign = await db.use(reviewSignerIn);
	const signed = sign(
		video ? "derived-video-review-v1" : "derived-review-v1",
		id,
		terms,
		owner,
		key,
		draft,
		1,
		0,
	);
	const binding = sign("accepted-v1", signed, true);
	const request = { operationKey: key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
	const click = { ...request, acceptUnknown: true, token: [id, terms, signed].join(".") };
	const business = video ? `siluet-${id}` : null;
	const quote = {
		status: "unknown",
		reason: video ? "unsupported-model" : "rate-unavailable",
		maxAttempts: 1,
	};
	return {
		id,
		request,
		click,
		business,
		contract,
		quote,
		async record(now: number, taskId: string | null) {
			await db.use((tx) =>
				tx.run(sql`
					INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,
					state,created_at,poll_deadline,video_terms,business_id,save_seconds,contract,submission_recorded_at,
					task_id,video_poll_deadline,next_read_at)
					VALUES(${id},${binding},'toapis',1,${key.model},${operation},${JSON.stringify(quote)},1,
					${taskId ? "waiting" : "unknown"},${now},${now + (video ? 120_000 : 300_000)},
					${videoTerms ? JSON.stringify(videoTerms) : null},${business},${video ? 10 : null},${JSON.stringify(contract)},
					${now},${taskId},${video && taskId ? now + 600_000 : null},${taskId ? now + 5000 : null})
				`),
			);
		},
	};
}
