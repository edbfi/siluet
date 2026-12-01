// Gallery's peak-memory budgets (D5): the highest resident set size, in MiB, that each measured
// save scenario may reach in a fresh Bun process (scripts/gallery/measure-save.ts). Only memory
// is gated. Each ceiling is 1.5 × the worse of the two recorded CI runners' peaks (in brackets,
// from budget-figures.json: Linux arm64, macOS arm64), rounded up to 32 MiB; budget.test.ts
// derives them again from those figures. The x64 runner is gated by the same test but not
// recorded.

export const rssCeilingsMiB = {
	/** One 16 MP save at today's bound (160, 93 MiB). */
	current: 256,
	/** One 20 MP save of a stored 8-bit RGBA PNG (270, 182 MiB). */
	png20: 416,
	/** One 20 MP save of a q100 4:4:4 JPEG (225, 127 MiB). */
	jpeg20: 352,
	/** One 20 MP save of a lossless RGBA WebP (421, 412 MiB). */
	webp20: 640,
	/** One 20 MP save of a compressible 16-bit RGB PNG (142, 72 MiB). */
	png16: 224,
	/** One 25 MP JPEG classification, held as unsupported (125, 72 MiB). */
	verification25: 192,
	/** Two lossless WebP saves through the worker: two transfers, one verification (501, 503 MiB). */
	saves: 768,
	/** One 8192² save of a stored 8-bit RGBA PNG at 257 MiB, on the 8K profile (685, 614 MiB). */
	png67: 1056,
	/** One 8192² save of a compressible 16-bit RGB PNG (280, 198 MiB). */
	png16at67: 448,
	/** One 8192² save of an Adam7 16-bit RGBA PNG (725, 662 MiB). */
	adam7at67: 1088,
	/** One 10240×8192 PNG classification, held as unsupported (456, 374 MiB). */
	verification84: 704,
	/** Two 257 MiB 8K PNG saves through the worker: two transfers, one verification (967, 870 MiB). */
	saves67: 1472,
	/**
	 * Four reads of a 257 MiB 8K file through the route's two permits (1,376, 962 MiB). The first
	 * pair's buffers are still uncollected when the second pair reads.
	 */
	reads: 2080,
	/**
	 * Two 8K saves (a stored PNG and an Adam7 PNG), two held 257 MiB reads and one D7 cleanup at
	 * once, after two earlier reads left their buffers uncollected (1,637, 1,509 MiB). The read
	 * permits bound reads in flight; collection, not the permits, frees what finished reads leave
	 * behind.
	 */
	combined: 2464,
	/** Diagnostic: `combined` with a 16-bit RGB 8K PNG in the Adam7 file's place (1,376, 1,336 MiB). */
	combined16: 2080,
} as const;
