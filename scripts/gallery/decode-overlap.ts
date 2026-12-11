import { AsyncLocalStorage } from "node:async_hooks";
import type sharp from "sharp";

type Decoder = "gallery" | "preparation";
const rendezvousMs = 5_000;

/** In the isolated measurement, admit one pixel pipeline per side while sampling Sharp. */
export function trackDecodeOverlap(engine: typeof sharp, heldReads: () => number) {
	const scope = new AsyncLocalStorage<{ decoder: Decoder; admitted?: true }>();
	const ready = new Set<Decoder>();
	const dispatched = new Set<Decoder>();
	const start = Promise.withResolvers<boolean>();
	const finish = Promise.withResolvers<void>();
	let rendezvous: ReturnType<typeof setTimeout> | undefined;
	let sampler: ReturnType<typeof setInterval> | undefined;
	let closed = false;
	let paired = false;
	let peakProcessing = 0;
	let sample: { atMs: number; heldReads: number; processing: number } | null = null;

	function close() {
		closed = true;
		clearTimeout(rendezvous);
		clearInterval(sampler);
		start.resolve(false);
		finish.resolve();
	}

	function observe() {
		const reads = heldReads();
		const { process: processing } = engine.counters();
		peakProcessing = Math.max(peakProcessing, processing);
		if (reads !== 2 || processing > 2) {
			sample = null;
			close();
		} else if (processing === 2 && dispatched.size === 2) {
			// Sharp 0.35.6 counts from worker Execute entry through OnOK callback handling.
			// This is an in-flight sample, with no visibility into simultaneous libvips
			// pixel work. Metadata workers never increment the processing counter.
			sample ??= { atMs: performance.now(), heldReads: reads, processing };
		}
	}

	// This event fires once at native submission and once on completion. The first
	// event from an admitted call is its submission. Any other event ends observation
	// before a completion or an unrelated pipeline could affect another sample.
	function queueChanged() {
		if (!paired || closed) return;
		const call = scope.getStore();
		if (!call?.admitted || dispatched.has(call.decoder)) close();
		else dispatched.add(call.decoder);
	}

	const prototype = engine.prototype;
	const toBuffer = prototype.toBuffer;
	engine.queue.on("change", queueChanged);
	prototype.toBuffer = new Proxy(toBuffer, {
		apply(target, receiver, args) {
			const launch = () => Reflect.apply(target, receiver, args);
			const decoder = scope.getStore()?.decoder;
			if (closed || !decoder) return launch();
			// Only the first promised toBuffer from each measured operation can contribute.
			// Later calls from either operation wait until sampling ends.
			if (ready.has(decoder)) return finish.promise.then(launch);
			ready.add(decoder);
			if (ready.size === 1) {
				// Let workloads finish normally if their pixel operations never rendezvous.
				rendezvous = setTimeout(close, rendezvousMs);
			} else {
				const { queue, process: processing } = engine.counters();
				if (heldReads() !== 2 || queue !== 0 || processing !== 0) close();
				else {
					clearTimeout(rendezvous);
					paired = true;
					sampler = setInterval(observe, 1);
					start.resolve(true);
				}
			}
			return start.promise.then(async (measured) => {
				if (!measured) return launch();
				try {
					return await scope.run({ decoder, admitted: true }, launch);
				} finally {
					close();
				}
			});
		},
	});

	return {
		during<T>(decoder: Decoder, work: () => T) {
			return scope.run({ decoder }, work);
		},
		evidence() {
			return { paired, dispatched: [...dispatched], peakProcessing, sample };
		},
		[Symbol.dispose]() {
			close();
			engine.queue.off("change", queueChanged);
			prototype.toBuffer = toBuffer;
		},
	};
}
