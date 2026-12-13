import type { WavStageProfile } from "../../../shared/media-staging/descriptor";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import type { ScratchPool } from "../media-staging/scratch";
import type { StreamedStageMedia } from "../media-staging/stages";
import { createStreamedPreparation, type StreamedPreparationOptions } from "./streamed-preparation";
import { maxWavAttachedBytes, WavPreparationError } from "./wav";
import { inspectWavFile, wavOutputSize, writeWavFile } from "./wav-file";

export function createStreamedWavPreparation(
	installation: RuntimeInstallation,
	scratch: ScratchPool,
	options?: StreamedPreparationOptions,
) {
	return createStreamedPreparation<StreamedStageMedia<WavStageProfile>>(
		installation,
		scratch,
		{
			limit: maxWavAttachedBytes,
			failure: (reason) => new WavPreparationError(reason),
			async prepare(source, cleaning, check) {
				const layout = await inspectWavFile(source, check);
				const { duration, sampleRate, bitsPerSample, channels } = layout.facts;
				return {
					size: wavOutputSize(source, layout, cleaning.enabled),
					mime: "audio/wav",
					transform: cleaning.enabled ? "none" : "original",
					revision: cleaning.revision,
					wav: { duration, sampleRate, bitsPerSample, channels },
					width: 0,
					height: 0,
					rotated: false,
					write: (output) => writeWavFile(source, output, layout, cleaning.enabled, check),
				};
			},
		},
		options,
	);
}
