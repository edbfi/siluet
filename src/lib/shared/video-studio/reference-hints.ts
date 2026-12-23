import { extMixedRules } from "#lib/shared/video-studio/ext-mixed.ts";
import {
	h3CombinedMediaMessage,
	h3ReferenceFileLimits,
} from "#lib/shared/video-studio/h3-local-references.ts";
import { omniClipLimits, type ReferenceLists } from "#lib/shared/video-studio/omni-clips.ts";
import { poyoReferenceHint, tooLongError } from "#lib/shared/video-studio/poyo-references.ts";
import {
	seedanceImageAudioPromptHint,
	seedanceReferenceHint,
	seedanceVideoReferencePromptHint,
} from "#lib/shared/video-studio/seedance-references.ts";
import { wanClipLimits, wanIntentWarning } from "#lib/shared/video-studio/wan-guidance.ts";

const omni = {
	legend: "Reference images and videos",
	links: [
		"Public HTTP or HTTPS video URL. Siluet sends it to Poyo.ai exactly as entered and never opens it.",
	],
};

// Resolve the static guidance once in the Video page load. Only the active slots render it.
export const referenceHints = {
	klingEmpty: "Add a public link here to review the request.",
	klingError:
		"Enter public links starting with lowercase http:// or https:// and without credentials.",
	kling:
		"A starting frame is optional. Use 2–4 public images of each subject, front first. Each subject counts as one asset. Check prompt tags after moving or removing images.",
	/** Kling 3.0 Standard pairs. The page data carries these, so the browser ships no copy. */
	subjects: {
		guide:
			"Add up to 3 characters or objects, each with 2–4 images or one video. Then name each in the prompt by its tag, such as @element_1. Tags stay with their subject. Siluet never edits your prompt. Both frames must be public links. Kling says each subject must appear in the frames. Poyo.ai does not confirm this. Images: JPG or PNG up to 10 MB each. Video: MP4 or MOV up to 50 MB. Siluet does not open these links.",
		legend: "Subjects (optional)",
		description: "description (optional)",
		images: "image links, one per line",
		video: "video link",
		videoGuide:
			"Kling limits video subjects to kling-video-o3 and later models and does not say whether that includes Kling 3.0 Standard. Poyo.ai's manual lists them for Kling 3.0 Standard, and nobody has confirmed that it accepts them. Kling asks for 3–8 seconds at 1080p in 16:9 or 9:16, with realistic people only, and says speech may customize a voice. Poyo.ai confirms none of this.",
		missing: "no subject has this tag. A new subject gets a new tag, so edit the prompt to match.",
		problems: {
			views: "Add 2–4 image links.",
			link: "Each line needs a public link starting with lowercase http:// or https:// and without credentials.",
			clip: "Add one public link starting with lowercase http:// or https:// and without credentials.",
			// The length check answers with its message.
			[tooLongError]: tooLongError,
			repeat: "This link is already used. Use each link once.",
			description: "Use up to 100 characters.",
			frames: "Subjects need public links for both frames. Replace any attached frame file.",
			empty: "Subjects need public links for both frames.",
		},
	},
	image: seedanceReferenceHint("image"),
	video: seedanceReferenceHint("video"),
	pair: [seedanceReferenceHint("image-audio", 1), seedanceReferenceHint("image-audio", 2)],
	pairCount:
		"Add 1 to 9 public HTTPS image links and 1 to 3 public HTTP or HTTPS audio links in order. You can attach one WAV instead of audio links.",
	pairPrompt: seedanceImageAudioPromptHint,
	wavMultiple: "Remove extra audio references to attach one WAV.",
	wavLink: "Clear the audio link to attach one WAV.",
	imagePrompt: "Refer to images as image 1, image 2 and so on in your prompt.",
	videoPrompt: seedanceVideoReferencePromptHint(1),
	videosPrompt: seedanceVideoReferencePromptHint(2),
	wav: "16- or 24-bit PCM WAV, mono or stereo, 2–15 seconds. Attach up to 32 MB. The copy sent must fit 15 MB.",
	poyo: poyoReferenceHint,
	pixverse:
		"Use lowercase @image1, @image2 and so on. Follow each tag with a space. Check the tags after moving or removing images. Poyo.ai accepts JPEG, PNG or WebP up to 20 MiB and 10,000 px per side. Its guide lists 20 MB. Siluet does not check linked images. Poyo.ai does not say whether it accepts repeats.",
	muse: "Tags are case-sensitive. Check the tags after moving or removing images. Poyo.ai accepts JPEG, PNG or WebP up to 20 MB each. Siluet does not check linked images. Poyo.ai does not say whether it accepts repeats.",
	happyWanMode: "Guide with images and optional audio",
	toapisHappyWanAudio:
		"Public HTTP or HTTPS link, up to 2,048 UTF-8 bytes. Use WAV or MP3, 2–45 seconds and up to 15 MB. Audio 1 guides generation. Its effect on silent output is unknown.",
	happyWanAudio:
		"Use a public HTTP or HTTPS link to a directly downloadable MP3 or WAV, 2–45 seconds and up to 15 MB. Audio1 guides generation. With Generate audio off, the result should be silent and the effect of Audio1 is unknown.",
	h3ReferenceFileLimits,
	h3CombinedMediaMessage,
	wanIntentWarning,
	wanClipLimits,
	/** The page reads each operation's limits here, so the browser ships no copy. */
	lists: {
		"gemini-omni-1.1-flash reference-to-video": {
			...omni,
			...omniClipLimits["gemini-omni-1.1-flash"],
			guide:
				"You can add one public clip lasting 3–10 seconds. With a clip, Poyo.ai chooses the length, from 4 to 10 seconds. It asks for HTTPS links and does not list accepted formats or file sizes.",
		},
		"gemini-omni-1.2-flash reference-to-video": {
			...omni,
			...omniClipLimits["gemini-omni-1.2-flash"],
			guide:
				"You can add up to three public clips, each up to 15 seconds. Poyo.ai does not list accepted formats or file sizes.",
		},
		"seedance-2.5-ext multimodal-reference-to-video": {
			...extMixedRules,
			legend: "Reference images, videos and audio",
			links: [
				`${seedanceReferenceHint("video")} Siluet never opens it.`,
				"Public HTTP or HTTPS audio URL, up to 2,048 UTF-8 bytes. Siluet never opens it.",
			],
			guide:
				"Name them “image 1”, “video 1” or “audio 1” in your prompt. ToAPIs states no length, size or format for videos and audio.",
		},
	} satisfies Record<string, ReferenceLists> as Partial<Record<string, ReferenceLists>>,
};
