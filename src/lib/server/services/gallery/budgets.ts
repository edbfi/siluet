// Gallery's peak-memory budgets (D5): the highest resident set size, in MiB, that each measured
// save scenario may reach in a fresh Bun process (scripts/gallery/measure-save.ts). Only memory
// is gated. Each ceiling is 1.5 × the worse of the two recorded CI runners' peaks (in brackets,
// from budget-figures.json: Linux arm64, macOS arm64), rounded up to 32 MiB; budget.test.ts
// derives them again from those figures. The x64 runner is gated by the same test but not
// recorded. Scenarios G13b added or re-pointed are provisional until a CI run records them:
// twice the worse of two local peaks (in brackets, "local").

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
	/** One 25 MP JPEG classification, held as unsupported (local 137 MiB). */
	verification25: 274,
	/** Two lossless WebP saves through the worker: two transfers, one verification (500, 484 MiB). */
	saves: 768,
	/** One 8192² save of a stored 8-bit RGBA PNG at 257 MiB, on the 8K profile (local 695 MiB). */
	png67: 1390,
	/** One 8192² save of a compressible 16-bit RGB PNG (local 293 MiB). */
	png16at67: 586,
	/** One 8192² save of an Adam7 16-bit RGBA PNG (local 776 MiB). */
	adam7at67: 1552,
	/** One 10240×8192 PNG classification, held as unsupported (local 466 MiB). */
	verification84: 932,
	/** Two 257 MiB 8K PNG saves through the worker: two transfers, one verification (local 978 MiB). */
	saves67: 1956,
	/**
	 * Four reads of a 257 MiB 8K file through the route's two permits (local 1,390 MiB). The first
	 * pair's buffers are still uncollected when the second pair reads.
	 */
	reads: 2780,
	/**
	 * Two 8K saves (a stored PNG and an Adam7 PNG), two held 257 MiB reads and one D7 cleanup at
	 * once, after two earlier reads left their buffers uncollected (local 1,694 MiB). The read
	 * permits bound reads in flight; collection, not the permits, frees what finished reads leave
	 * behind.
	 */
	combined: 3388,
	/** Diagnostic: `combined` with a 16-bit RGB 8K PNG in the Adam7 file's place (local 1,437 MiB). */
	combined16: 2874,
} as const;
