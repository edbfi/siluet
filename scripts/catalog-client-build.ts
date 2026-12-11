import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

const projections =
	/\/src\/lib\/shared\/media-catalog\/(?:poyo-(?:picker|queue|video-queue)|toapis-(?:picker|queue))\.json$/;

/** Pack the existing browser projections inline while keeping their checked-in JSON diffable. */
export function catalogClientBuild(): Plugin {
	return {
		name: "siluet-catalog-client-build",
		apply: "build",
		enforce: "post",
		transform: {
			filter: { id: projections },
			handler(_source, id) {
				if (this.environment?.name !== "client") return;
				// Vite's JSON transform has run. Pack the canonical source bytes instead
				// of its generated object literal, and keep server imports unchanged.
				const encoded = Buffer.from(Bun.gzipSync(readFileSync(id))).toString("base64");
				return `import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
export default await decodeProjection(${JSON.stringify(encoded)});`;
			},
		},
	};
}
