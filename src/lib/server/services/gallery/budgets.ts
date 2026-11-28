// Gallery's peak-memory budgets (D5): the highest resident set size, in MiB, that each measured
// save scenario may reach in a fresh Bun process (scripts/gallery/measure-save.ts). Only memory
// is gated. Each ceiling is 1.5 × the worse of the two recorded CI runners' peaks (in brackets,
// from budget-figures.json: Linux arm64, macOS arm64), rounded up to 32 MiB; budget.test.ts
// derives them again from those figures. The x64 runner is gated by the same test but not
// recorded.

export const rssCeilingsMiB = {
	/** One 16 MP save at today's bound (156, 91 MiB). */
	current: 256,
	/** One 20 MP save of a stored 8-bit RGBA PNG (269, 184 MiB). */
	png20: 416,
	/** One 20 MP save of a q100 4:4:4 JPEG (224, 132 MiB). */
	jpeg20: 352,
	/** One 20 MP save of a lossless RGBA WebP (417, 409 MiB). */
	webp20: 640,
	/** One 20 MP save of a compressible 16-bit RGB PNG (139, 74 MiB). */
	png16: 224,
	/** One 25 MP classification, held as unsupported (197, 110 MiB). */
	verification25: 320,
	/** Two lossless WebP saves through the worker: two transfers, one verification (500, 484 MiB). */
	saves: 768,
	/**
	 * Four reads of an 80 MiB file through the route's two permits (486, 365 MiB). The first pair's
	 * buffers are still uncollected when the second pair reads.
	 */
	reads: 736,
	/**
	 * Two saves, two held 80 MiB reads and one D7 cleanup at once, after two earlier reads left
	 * their buffers uncollected (924, 540 MiB). The read permits bound reads in flight; collection,
	 * not the permits, frees what finished reads leave behind.
	 */
	combined: 1408,
} as const;
