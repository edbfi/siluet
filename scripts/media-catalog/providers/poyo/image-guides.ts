import type { PageConstraints } from "./row-sources";

// The reference instructions and rates come from different sections of each guide.
// A re-pin of one must not withdraw the other.
const flux = "https://poyo.ai/models/flux-3-1-image";
const muse = "https://poyo.ai/models/muse-image-2";

export const referenceGuides = {
	flux: [{ url: flux, sha256: "37aeecde44ad963a10026cd00f030cb8470e93d84c241b3f1fa072e9d7f50d66" }],
	muse: [
		{ url: muse, sha256: "8a445fcfc61d4d1902391459e99a96d9c887aa2c298aba6befc185288191d953" },
		{ url: muse, sha256: "087c9fe215a0e09b53a11f9ce1ea9a9dcde418c41f547ff0574c77dd3b05c600" },
	],
};
export const pricingFaq = {
	flux: { url: flux, sha256: "b3011f4d348be56db49cf492c4d19d5a05c343f57220ca9435d98fed9b04f604" },
	muse: { url: muse, sha256: "84dc749515d6c54934a33e59e887cac7ef918f8101e763eb957aabd32e9b9a66" },
};

export type GuidePage = {
	readonly url: string;
	readonly sha256?: string;
	readonly roles?: Partial<PageConstraints>;
	readonly following?: Readonly<Partial<Record<string, string>>>;
	readonly constraints?: Partial<PageConstraints>;
	readonly visibleHtml?: boolean;
	readonly sections?: readonly { readonly sha256: string }[];
};

export function guideBinds(pages: readonly GuidePage[], pin: { url: string; sha256: string }) {
	const page = pages.find(({ url }) => url === pin.url);
	return page?.visibleHtml && page.sections?.some(({ sha256 }) => sha256 === pin.sha256);
}
