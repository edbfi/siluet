import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import * as toapisVideo from "../src/lib/shared/media-catalog/toapis-video-rows.ts";

const projections =
	/\/src\/lib\/shared\/media-catalog\/(?:(?:poyo|toapis)-queue\.json|toapis-video-rows\.ts)$/;

/** Pack the browser projections inline and build ToAPIs Video's rows before they ship. */
export function catalogClientBuild(): Plugin {
	return {
		name: "siluet-catalog-client-build",
		apply: "build",
		enforce: "post",
		transform: {
			filter: { id: projections },
			handler(_source, id) {
				if (this.environment?.name !== "client") return;
				// JSON preserves the producer's property order. The server still uses the original
				// module, and the browser receives its data without running the row builders.
				const video = id.endsWith("/toapis-video-rows.ts");
				const source = video ? JSON.stringify(toapisVideo) : readFileSync(id);
				const encoded = Buffer.from(Bun.gzipSync(source)).toString("base64");
				const binding = video ? `const { ${Object.keys(toapisVideo).join(", ")} } =` : "default";
				return `import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
export ${binding} await decodeProjection(${JSON.stringify(encoded)});`;
			},
		},
	};
}
