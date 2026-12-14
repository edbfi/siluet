import { providerNames } from "../providers/connections";
import type { SeedreamProvider } from "./seedream-options";

export function editDisclosure(provider: SeedreamProvider): readonly string[] {
	return [
		`Keep any image links reachable by ${providerNames[provider]} during processing without cookies or extra headers.`,
	];
}
