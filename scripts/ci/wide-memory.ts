import { positiveInteger } from "./wide-numbers";

// Linux Qualification 50283621711. See wide-figures.json for the readings behind each limit.
export const wideCeilingsMiB = {
	"playback.landscape.browser": 2304,
	"playback.portrait.browser": 2208,
	"refusal.landscape.browser": null,
	"refusal.portrait.browser": null,
	"streams.landscape.server": 320,
	"streams.portrait.server": 320,
	"save.landscape.server": 320,
	"save.portrait.server": 320,
	"mixed.ordinary.server": 1472,
	"mixed.ordinary.offline": 1024,
	"mixed.ordinary.browser": 4032,
	"mixed.landscape.server": 1504,
	"mixed.landscape.offline": 864,
	"mixed.landscape.browser": 4064,
	"mixed.portrait.server": 1440,
	"mixed.portrait.offline": 960,
	"mixed.portrait.browser": 3616,
} as const;

// Linux Qualification 50853436708. See pair-figures.json.
export const pairCeilingsMiB = {
	"pair.shared-video.landscape.server": 320,
	"pair.shared-video.landscape.offline": 288,
	"pair.shared-video.landscape.browser": 1376,
	"pair.pair-candidate.landscape.server": 320,
	"pair.pair-candidate.landscape.offline": 288,
	"pair.pair-candidate.landscape.browser": 1504,
	"pair.shared-video.portrait.server": 320,
	"pair.shared-video.portrait.offline": 288,
	"pair.shared-video.portrait.browser": 1376,
	"pair.pair-candidate.portrait.server": 320,
	"pair.pair-candidate.portrait.offline": 288,
	"pair.pair-candidate.portrait.browser": 1504,
	"pair.thumbnail.server": 416,
	"pair.thumbnail.offline": 544,
	"pair.thumbnail.browser": 1824,
	"pair.mixed.landscape.server": 1312,
	"pair.mixed.landscape.offline": 736,
	"pair.mixed.landscape.browser": 3328,
	"pair.mixed.portrait.server": 1312,
	"pair.mixed.portrait.offline": 736,
	"pair.mixed.portrait.browser": 3616,
} as const;

const ceilings = { ...wideCeilingsMiB, ...pairCeilingsMiB };

export function checkWidePeak(name: keyof typeof ceilings, bytes: unknown) {
	const ceiling = ceilings[name];
	if (!positiveInteger(bytes)) throw new Error(`Invalid ${name} RSS peak.`);
	if (ceiling === null) throw new Error(`No Linux calibration for ${name}.`);
	if (bytes > ceiling * 2 ** 20)
		throw new Error(`${name} RSS of ${bytes} bytes exceeded ${ceiling} MiB.`);
}
