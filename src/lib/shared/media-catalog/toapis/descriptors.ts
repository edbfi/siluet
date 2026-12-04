import { seedream55Page } from "./seedream-5.5";

/** A ToAPIs descriptor's page: its URL, the Markdown digest it binds and the IDs it types. */
export type DescriptorPage = {
	readonly url: string;
	readonly markdownSha256: string;
	readonly models: readonly string[];
};

/** Every ToAPIs descriptor's page. `catalog:drift` watches each at the digest it binds. */
export const toapisDescriptorPages: readonly DescriptorPage[] = [seedream55Page];
