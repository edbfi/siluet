import { AsyncLocalStorage } from "node:async_hooks";
import type { Sharp } from "sharp";

type Interval = { startMs: number; endMs: number };
type Decoder = "gallery" | "preparation";

/** Observe Sharp's pixel-decode promises inside the two measured operations. */
export function trackDecodeOverlap(prototype: Sharp) {
	const scope = new AsyncLocalStorage<Decoder>();
	const gallery: Interval[] = [];
	const preparation: Interval[] = [];
	const heldReads: Interval[] = [];
	let bothHeldSince: number | undefined;
	const toBuffer = prototype.toBuffer;
	prototype.toBuffer = new Proxy(toBuffer, {
		apply(target, receiver, args) {
			const decoder = scope.getStore();
			if (!decoder) return Reflect.apply(target, receiver, args);
			const startMs = performance.now();
			const result = Reflect.apply(target, receiver, args);
			if (!(result instanceof Promise)) return result;
			return result.finally(() => {
				const intervals = decoder === "gallery" ? gallery : preparation;
				intervals.push({ startMs, endMs: performance.now() });
			});
		},
	});

	return {
		during<T>(decoder: Decoder, work: () => T) {
			return scope.run(decoder, work);
		},
		countReads(running: number) {
			if (running === 2) bothHeldSince = performance.now();
			else if (bothHeldSince !== undefined) {
				heldReads.push({ startMs: bothHeldSince, endMs: performance.now() });
				bothHeldSince = undefined;
			}
		},
		evidence() {
			let overlapMs = 0;
			for (const saved of gallery) {
				for (const prepared of preparation) {
					for (const held of heldReads) {
						const start = Math.max(saved.startMs, prepared.startMs, held.startMs);
						const end = Math.min(saved.endMs, prepared.endMs, held.endMs);
						overlapMs = Math.max(overlapMs, end - start);
					}
				}
			}
			return { gallery, preparation, heldReads, overlapMs };
		},
		[Symbol.dispose]() {
			prototype.toBuffer = toBuffer;
		},
	};
}
