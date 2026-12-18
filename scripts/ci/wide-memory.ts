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

export function checkWidePeak(name: keyof typeof wideCeilingsMiB, bytes: unknown) {
	const ceiling = wideCeilingsMiB[name];
	if (!positiveInteger(bytes)) throw new Error(`Invalid ${name} RSS peak.`);
	if (ceiling === null) throw new Error(`No Linux calibration for ${name}.`);
	if (bytes > ceiling * 2 ** 20)
		throw new Error(`${name} RSS of ${bytes} bytes exceeded ${ceiling} MiB.`);
}
