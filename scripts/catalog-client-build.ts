import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

const projections = /\/src\/lib\/shared\/media-catalog\/(?:poyo|toapis(?:-video)?)-queue\.json$/;

/** Pack the generated browser projections inline, preserving their JSON and property order. */
export function catalogClientBuild(): Plugin {
	return {
		name: "siluet-catalog-client-build",
		apply: "build",
		enforce: "post",
		transform: {
			filter: { id: projections },
			handler(_source, id) {
				if (this.environment?.name !== "client") return;
				const encoded = Buffer.from(Bun.gzipSync(readFileSync(id), { level: 8 })).toString(
					"base64",
				);
				return `import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
export default await decodeProjection(${JSON.stringify(encoded)});`;
			},
		},
	};
}
