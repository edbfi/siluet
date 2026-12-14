import { createHash } from "node:crypto";
import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import type { counter } from "./instrumentation";
import { claim } from "./jobs";
import type { Modules } from "./runtime";

/** Publish `path` as a saved image without decoding it, so seeding costs only its bytes. */
export async function seedSaved(modules: Modules, installation: RuntimeInstallation, path: string) {
	const id = crypto.randomUUID();
	const token = await claim(modules, installation, id);
	const { format, width = 0, height = 0 } = await modules.sharp(path).metadata();
	const mimes = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;
	const mime = mimes[format as keyof typeof mimes];
	if (!mime) throw new Error("The read fixture is not a Gallery image.");
	const seed = await Bun.file(path).arrayBuffer();
	const bytes = Buffer.from(seed);
	const digest = createHash("sha256").update(bytes).digest("hex");
	if (
		(await modules.galleryStorage(installation).publish(id, token, bytes, {
			mime,
			width,
			height,
		})) !== "saved"
	)
		throw new Error("The read fixture was not saved.");
	// Publication owns the file now. Release the setup copy before the four
	// measured reads, whose buffers follow the normal response lifetime.
	seed.transfer(0);
	return { id, digest };
}

/** Open one saved image under a read permit, as the route's GET does. */
export async function openRead(
	modules: Modules,
	gallery: ReturnType<Modules["createGallery"]>,
	id: string,
	reads: ReturnType<typeof counter>,
) {
	const image = await gallery.openImage(id, new AbortController().signal);
	if (!image) throw new Error("The saved image is unavailable.");
	// The buffer counts as held from its read until its response releases the permit.
	const leave = reads.enter();
	const release = image.release;
	image.release = () => {
		leave();
		release();
	};
	const url = new URL(`http://127.0.0.1/gallery/${id}/media`);
	return modules.imageResponse(image, url, "siluet-image.png");
}

/** Read a response body as a client would, keeping only its digest. */
export async function drain(response: Response) {
	const hash = createHash("sha256");
	if (response.body) for await (const chunk of response.body) hash.update(chunk);
	return hash.digest("hex");
}
