import type { ImageQueueOperation } from "../media-catalog/queue-row";
import { priceCopy } from "./price-copy";
import { referenceCap, referenceFileHelp } from "./references";
import { type SeedreamProvider, seedreamEligibilityNote } from "./seedream-options";
import { zImageDisclosure } from "./z-image";

function seedreamFiles(provider: SeedreamProvider | null) {
	const limit = referenceFileHelp(provider);
	const description = (cleaned: boolean) =>
		provider
			? `Queue supports 1–${referenceCap} references in order: public image URLs or local JPEG and PNG files that Siluet ${cleaned ? "cleans" : "checks and sends unchanged"} before upload. Other formats stay available for offline Review (${limit} each).`
			: `Queue needs a connected provider. For offline Review, Siluet ${cleaned ? "cleans a local copy of" : "checks"} each ${limit} when you attach it.`;
	return { cleaned: description(true), original: description(false) };
}

function batchTerms(edit: boolean) {
	return `potentially charged submissions. Queue authorizes these retries. Each attempt sends the same prompt, options${edit ? " and full ordered reference URLs" : ""} and can incur a new charge. Dispatch can continue for two minutes if you leave this page.`;
}

// The common guidance is packed once alongside the per-operation Review terms.
// The browser selects the applicable messages as the draft and Review change.
export const imageReviewGuidance = {
	eligibility: seedreamEligibilityNote,
	price: priceCopy,
	attempts: { edit: batchTerms(true), generate: batchTerms(false) },
	seedream: {
		files: {
			poyo: seedreamFiles("poyo"),
			toapis: seedreamFiles("toapis"),
			offline: seedreamFiles(null),
		},
		order: {
			poyo: "Refer to “image 1” and “image 2” in the prompt using the order shown.",
			toapis:
				"ToAPIs receives URLs in the order shown. Numbered prompt references are unspecified.",
		},
		framing:
			"With Follow references (Auto), Poyo.ai determines framing. Choose a fixed aspect ratio when framing matters.",
		cleared: "Reference images cleared.",
		chooseAgain: "Reference images cleared. Choose them again for this request.",
		transparency: "Transparency requires PNG.",
		optimization: "Model default leaves this option out. ToAPIs does not document the default.",
		restriction:
			"ToAPIs may use a fallback when your account and region are eligible. Fallback is unavailable in mainland China and China sales regions.",
	},
	sourcePreview: {
		gif: "GIF previews appear in Review after verification.",
		failed: "Preview unavailable for this file.",
		hidden: "Reference URL hidden in preview.",
		localOnly: "Previews are available for local files.",
		addUrl: "Add a public image URL.",
		choose: "Choose an image to preview it here.",
	},
	fields: {
		// In the order the composer prefers them.
		operations: {
			"text-to-image": "Create image",
			"reference-image-edit": "Edit with references",
			"localized-mask-image-edit": "Localized mask edit",
			"image-background-removal": "Remove background",
			"image-translation": "Translate image",
			"sequential-image-set": "Create image series",
			"image-layer-decomposition": "Decompose image",
		} satisfies Record<ImageQueueOperation, string>,
		search: {
			none: "Off",
			web: "Web search",
			image: "Image search",
			web_image: "Web and image search",
		} as Partial<Record<string, string>>,
		prompt: {
			generate: {
				example:
					"An amber signal lamp on a rocky tidal shelf at blue hour. Dark coastal hills silhouette the horizon over rippling water.",
				placeholder: "Describe the subject, setting, and light.",
			},
			edit: {
				example:
					"Warm the horizon to copper and keep the amber lamp in place. Let the warmer light reflect across the water.",
				placeholder: "Describe what should change and what should stay the same.",
			},
		},
		zImageSource:
			"Poyo.ai checks the format, size and reachability of one public JPEG, PNG or WebP image up to 10 MB.",
		safety:
			"Choose a threshold to set a method. Model default leaves a setting out. ToAPIs does not document the defaults.",
		maskOrder: "Remove guides before the mask and the mask before the source.",
		checkTags: "Check the tags in your prompt.",
		layers: "2–15 including the base. The provider may return fewer images.",
		clears: "Changing operation clears attached images and links.",
	},
	zImage: { generate: zImageDisclosure("generate"), edit: zImageDisclosure("edit") },

	connect: "Connect Poyo.ai or ToAPIs in Settings to queue.",
	localLimit: "Local-file Queue supports one request and zero additional attempts.",
	zImageLimit: "Z-Image Queue supports one request and zero additional attempts.",
	zImageSource: "Add one public image URL to review this edit.",
	changed: "The terms changed. Review again before queuing.",
	disclosure: "Provider disclosure is unavailable. Review again before queuing.",
	unavailable: "Review is unavailable. Check the provider connection and try again.",
	refused: "The earlier request was not queued. Nothing was sent for it.",
	invalidated:
		"Review is unavailable for these terms. Check the provider connection and review again.",
	retry: "Queue confirmation is unavailable. Check Jobs, or Retry to send the same request again.",
	expired: "Review expired. Review the request again before queuing.",
	fileExpired: "File Review expired. Review the request again before queuing.",
	ratesExpired: "The reviewed rates expired. Review the request again before queuing.",
	delivery:
		"Save records the type Gallery verifies: PNG, JPEG or still WebP. Any other type stays in Jobs.",
	fallbackSpend: "Maximum spend including fallback is unknown.",
	estimate: "The provider does not enforce the estimated spend as a cap.",
	single: "This model queues one request with zero additional attempts.",
	zImageBatch:
		"Z-Image batches are available for offline estimates. Queue supports one request with zero retries.",
	batch: "Each request runs independently. Initial batch estimates exclude retries.",
	preview: "Complete the request to preview its JSON.",
	previewConnect: "Connect an API provider to preview this request.",
	poyoAccess: "The balance check accepted this key. Access to this model is unconfirmed.",
	checkAccess: "Review the request to check this key's access to the model.",
	media: "Complete the request to review the media.",
	noFormat: "The provider's choice. This model has no output format option.",
	expectedType: "Complete the request to see the expected type.",
	resend:
		"Retry sends the same Queue request. If it was already accepted, Retry returns the original job.",
	reviewTab: "Open the Review tab to queue this request.",
	confirmTerms: "Review the completed request to confirm its current terms.",
	confirm: {
		both: "Confirm that filtering is up to Poyo.ai and the unknown cost before queuing.",
		acknowledgement: "Confirm that filtering is up to Poyo.ai before queuing.",
		cost: "Confirm the unknown cost before queuing.",
	},
	access: "Queue needs the model access shown under Route evidence.",
	uploadCost: "Accept the new upload cost to queue.",
	fallback:
		"ToAPIs may use a fallback for eligible accounts and regions. Fallback pricing is unknown.",
	consent: {
		batch:
			"I accept unknown costs for this batch, including authorized retries and any applicable fallback.",
		edit: "I accept the edit estimate. The total cost is unknown.",
		unknown: "I accept the unknown cost of this request.",
		fallback: "I accept the unknown cost if ToAPIs uses a fallback.",
		standard: "I accept the unknown cost on the standard route or a fallback.",
	},
	localCopy: {
		cleaned:
			"Siluet removes metadata from a separate copy on this computer when you attach the file.",
		original: "Metadata removal is off in Settings. Siluet checks the file on this computer.",
		rotation:
			"The camera orientation was applied to the pixels and the image was saved once more as a JPEG at quality 95, which can soften fine detail.",
		gif: "GIF comments are removed. Palette entries, including unused colors, stay in the cleaned copy.",
		removed:
			"Removed: EXIF and GPS, XMP and IPTC including authorship and AI-source tags, comments, thumbnails, editing history and recognized embedded Content Credentials.",
		kept: "Kept: an embedded ICC color profile, exactly. Its creator, copyright, creation date, device names, descriptions and private fields can survive.",
		watermarks: "Watermarks in the picture itself survive.",
		gifOriginal: "The GIF keeps all comments and palette entries.",
		keeps:
			"The copy keeps its metadata, including any location, camera, authorship or AI-source tags.",
	},
};
export type ImageReviewGuidance = typeof imageReviewGuidance;
