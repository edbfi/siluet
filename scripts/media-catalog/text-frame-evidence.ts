import { textFrameEvidence } from "../../src/lib/server/providers/poyo/text-frame-evidence";
import type { WatchedPage } from "./drift/sources";
import { sha256 } from "./project";

/** BytePlus' page wraps a Markdown document in JSON. Watch the complete relevant table rows. */
const bytePlusSections = {
	"https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api": {
		from: "|1080p",
		to: "|4K",
		within: {
			from: "Width and height pixel values corresponding to different aspect ratios",
			to: "|4K",
		},
	},
	"https://docs.byteplus.com/en/docs/modelark/model-list": {
		from: "|[dreamina-seedance-2-0-260128]",
		to: "|[seedance-1-0-pro-fast-251015]",
		within: { from: "|Model ID |Format |Resolution |Frame rate |Duration |", to: "### Limits" },
	},
};

export function textFrameEvidencePages(): WatchedPage[] {
	return Object.entries(textFrameEvidence).flatMap(([model, { vendor }]) =>
		vendor.map((page): WatchedPage => {
			const section = Object.hasOwn(bytePlusSections, page.url)
				? bytePlusSections[page.url as keyof typeof bytePlusSections]
				: undefined;
			const note = `G14c text frame qualification: ${model}`;
			return section && "escapedRow" in page
				? {
						kind: "evidence-source",
						url: page.url,
						note,
						quoted: {
							quotes: [],
							sections: [{ ...section, sha256: sha256(page.escapedRow) }],
						},
					}
				: { kind: "evidence-source", url: page.url, note, sha256: page.sha256 };
		}),
	);
}
