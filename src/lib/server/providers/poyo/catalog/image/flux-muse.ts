// Both modes share a schema per ID. The presence of image_urls selects the edit.
export function fluxOrMuseImage(model: string) {
	switch (model) {
		case "flux-3.1-image":
		case "flux-3.1-image-fast":
			return "flux";
		case "muse-image-2":
			return "muse";
	}
}
