// The calibration runs before the database, sharp and the Gallery modules load, because their
// start-up peak would otherwise hide it; they load afterwards.
export const load = async () => ({
	...(await import("drizzle-orm")),
	sharp: (await import("sharp")).default,
	...(await import("../../../src/lib/server/db/provider-store")),
	...(await import("../../../src/lib/server/db/runtime-installation")),
	...(await import("../../../src/lib/server/db/save-intent")),
	...(await import("../../../src/lib/server/services/gallery/auto-save")),
	...(await import("../../../src/lib/server/services/gallery/download")),
	...(await import("../../../src/lib/server/services/gallery/gallery")),
	...(await import("../../../src/lib/server/services/gallery/image-response")),
	...(await import("../../../src/lib/server/services/gallery/storage")),
	...(await import("../../../src/lib/server/services/gallery/verify-image")),
	...(await import("../../../src/lib/server/services/media-cleanup/preparation")),
});
export type Modules = Awaited<ReturnType<typeof load>>;
