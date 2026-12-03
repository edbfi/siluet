// Bun has no Svelte loader: compile each runes module (`*.svelte.ts`) for the client as Bun
// imports it, so a test can run a class with `$state` and `$effect` outside a component.
import { compileModule } from "svelte/compiler";

const key = Symbol.for("siluet.svelte-runes-module");
const registry = globalThis as { [key]?: true };
if (!registry[key]) {
	registry[key] = true;
	Bun.plugin({
		name: "svelte-runes-module",
		setup(build) {
			build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
				const js = new Bun.Transpiler({ loader: "ts" }).transformSync(await Bun.file(path).text());
				return {
					contents: compileModule(js, { filename: path, generate: "client" }).js.code,
					loader: "js",
				};
			});
		},
	});
}
