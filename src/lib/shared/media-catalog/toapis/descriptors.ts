import type { ToapisPage } from "./descriptor";
import { fluxKontextPage } from "./flux-kontext";
import { gemini31FlashVipPage } from "./gemini-3.1-flash-vip";
import { gemini3ProImageVipPage } from "./gemini-3-pro-image-vip";
import { gpt4oPage } from "./gpt-4o";
import { gptImage2Page } from "./gpt-image-2";
import { gptImage2OfficialPage } from "./gpt-image-2-official";
import { gptImage2VipPage } from "./gpt-image-2-vip";
import { klingImage40LongPage } from "./kling-image-4.0-long";
import { seedream55Page } from "./seedream-5.5";

/**
 * A ToAPIs descriptor's page: its URL, the Markdown digest it binds, the IDs it types and, once
 * recorded, its status route.
 */
export type DescriptorPage = Pick<ToapisPage, "url" | "markdownSha256" | "models"> &
	Partial<Pick<ToapisPage, "status">>;

/** Every typed ToAPIs page with its status route and key verdicts. */
export const toapisPages: readonly ToapisPage[] = [
	gptImage2Page,
	gptImage2OfficialPage,
	gptImage2VipPage,
	gpt4oPage,
	fluxKontextPage,
	klingImage40LongPage,
	gemini3ProImageVipPage,
	gemini31FlashVipPage,
];

/** Every ToAPIs descriptor's page. `catalog:drift` watches each at the digest it binds. */
export const toapisDescriptorPages: readonly DescriptorPage[] = [seedream55Page, ...toapisPages];
