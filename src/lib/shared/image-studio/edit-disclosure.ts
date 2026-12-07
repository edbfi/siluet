import { type SeedreamProvider, seedreamProviderNames } from "./seedream-options";

export function editDisclosure(provider: SeedreamProvider): readonly string[] {
	return [
		`Keep any image links reachable by ${seedreamProviderNames[provider]} during processing without cookies or extra headers.`,
	];
}
