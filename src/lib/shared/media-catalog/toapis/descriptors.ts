import type { AdmittedPage, ToapisPage } from "./descriptor";
import { flux2Page } from "./flux-2";
import { fluxKontextPage } from "./flux-kontext";
import { gemini25FlashPage } from "./gemini-2.5-flash";
import { gemini25FlashOfficialPage } from "./gemini-2.5-flash-official";
import { gemini31FlashPage } from "./gemini-3.1-flash";
import { gemini31FlashOfficialPage } from "./gemini-3.1-flash-official";
import { gemini31FlashVipPage } from "./gemini-3.1-flash-vip";
import { gemini3ProImagePage } from "./gemini-3-pro-image";
import { gemini3ProImageOfficialPage } from "./gemini-3-pro-image-official";
import { gemini3ProImageVipPage } from "./gemini-3-pro-image-vip";
import { geminiNanoBanana21Page } from "./gemini-nano-banana-2.1";
import { geminiNanoBanana21OfficialPage } from "./gemini-nano-banana-2.1-official";
import { geminiNanoBanana3Page } from "./gemini-nano-banana-3";
import { geminiNanoBanana3OfficialPage } from "./gemini-nano-banana-3-official";
import { gpt4oPage } from "./gpt-4o";
import { gptImage2Page } from "./gpt-image-2";
import { gptImage25Page } from "./gpt-image-2.5";
import { gptImage25OfficialPage } from "./gpt-image-2.5-official";
import { gptImage26Page } from "./gpt-image-2.6";
import { gptImage26OfficialPage } from "./gpt-image-2.6-official";
import { gptImage2OfficialPage } from "./gpt-image-2-official";
import { gptImage2VipPage } from "./gpt-image-2-vip";
import { grokImagePage } from "./grok-image";
import { klingImage40Page } from "./kling-image-4.0";
import { klingImage40LongPage } from "./kling-image-4.0-long";
import { minimaxH3ImagePage } from "./minimax-h3-image";
import { museImage2Page, museImagePage } from "./muse-image";
import { qwenImage30Page } from "./qwen-image-3.0";
import { seedream40Page } from "./seedream-4.0";
import { seedream45Page } from "./seedream-4.5";
import { seedream50LitePage, seedream50Page } from "./seedream-5.0";
import { seedream50ProPage } from "./seedream-5.0-pro";
import { seedream55Descriptor } from "./seedream-5.5";
import { viduImagePage } from "./vidu-image";

/**
 * A ToAPIs descriptor's page: its URL, the Markdown digest it binds, the IDs it types and, once
 * recorded, its status route.
 */
export type DescriptorPage = Pick<ToapisPage, "url" | "markdownSha256" | "models"> &
	Partial<Pick<ToapisPage, "status">>;

/**
 * The pages that cannot admit a text-to-image key yet, each with its key verdicts (T2).
 */
export const toapisStubPages: readonly ToapisPage[] = [
	gptImage2Page,
	gptImage2OfficialPage,
	gptImage2VipPage,
	gpt4oPage,
	fluxKontextPage,
	klingImage40LongPage,
	gemini3ProImageVipPage,
	gemini31FlashVipPage,
	museImagePage,
	museImage2Page,
];

/**
 * Each fully typed G10a page names or links the status route and supports a single-image request.
 */
export const toapisAdmittedPages: readonly AdmittedPage[] = [
	minimaxH3ImagePage,
	geminiNanoBanana21Page,
	geminiNanoBanana21OfficialPage,
	geminiNanoBanana3Page,
	geminiNanoBanana3OfficialPage,
	gemini3ProImageOfficialPage,
	qwenImage30Page,
	gptImage25Page,
	gptImage25OfficialPage,
	gptImage26Page,
	gptImage26OfficialPage,
	klingImage40Page,
	seedream50ProPage,
	seedream40Page,
	seedream45Page,
	seedream50Page,
	seedream50LitePage,
	gemini25FlashOfficialPage,
	gemini25FlashPage,
	gemini3ProImagePage,
	gemini31FlashOfficialPage,
	gemini31FlashPage,
	grokImagePage,
	viduImagePage,
	flux2Page,
];

/** Every typed ToAPIs text-to-image page but released Seedream 5.5's: stubs, then admitted pages. */
export const toapisPages: readonly ToapisPage[] = [...toapisStubPages, ...toapisAdmittedPages];

/** Watch current guides once. Historical pages may now redirect or share a live URL. */
export const toapisDescriptorPages: readonly DescriptorPage[] = [
	seedream55Descriptor,
	...toapisPages.filter(
		(page) =>
			page !== museImagePage &&
			page !== seedream40Page &&
			page !== seedream45Page &&
			page !== seedream50LitePage,
	),
];
