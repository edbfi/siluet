import { expect, test } from "bun:test";
import { committedBaseline, drift, mirrorPath } from "./drift";
import { sha256 } from "./project";

test("C2 watches the full reviewed Runware Markdown at its exact URL", () => {
	const url = "https://runware.ai/docs/models/bytedance-seedance-2-5.md";
	const baseline = committedBaseline();
	const pages = baseline.pages.filter((page) => page.url === url);
	expect(pages).toHaveLength(1);
	expect(pages[0].sha256).toBe("44a85ef0773288c8f7039e67edd6fab48e107261fa038135d635b7ee3c6518ad");
	expect(pages[0].quoted).toBeUndefined();
	expect(mirrorPath(url)).toBe("pages/runware.ai/docs/models/bytedance-seedance-2-5.md");
	expect(() => mirrorPath(url.replace("2-5.md", "2-5-flash.md"))).toThrow("unsafe page URL");

	const reviewed = "# Seedance 2.5\n\n## Compatibility & Validation\n\n1080p: 1920 × 1080\n";
	const fixture = { ...baseline, pages: [{ ...pages[0], sha256: sha256(reviewed) }] };
	function changes(text: string) {
		return drift(fixture, (path) => (path === mirrorPath(url) ? text : undefined)).findings.filter(
			(finding) => finding.subject === url,
		);
	}
	expect(changes(reviewed)).toEqual([]);
	for (const changed of [
		`${reviewed}\n## Compatibility & Validation\n\n1080p withdrawn.\n`,
		reviewed.replace(
			"## Compatibility",
			"Seedance 2.5 Flash\n==================\n\n## Compatibility",
		),
		`<!--\n${reviewed}-->\n`,
		`\`\`\`markdown\n${reviewed}\`\`\`\n`,
		`${reviewed}\n`,
	]) {
		expect(changes(changed)).toEqual([expect.objectContaining({ change: "changed" })]);
	}
});
