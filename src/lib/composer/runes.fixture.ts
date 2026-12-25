import { compileModule } from "svelte/compiler";

// Bun does not know runes. This compiles `.svelte.ts` modules as the app build does.
Bun.plugin({
	name: "runes",
	setup(build) {
		build.onLoad({ filter: /\/src\/lib\/.*\.svelte\.ts$/ }, async ({ path }) => {
			const source = await Bun.file(path).text();
			const script = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
			return {
				contents: compileModule(script, { filename: path, generate: "client" }).js.code,
				loader: "js",
			};
		});
	},
});
