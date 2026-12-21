import {
	kling21Input,
	kling21Manual,
	kling21Page,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling21";
import {
	klingTurboHost,
	klingTurboManual,
	klingTurboPage,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling30-turbo";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { kling21Start, kling21StartTier } from "../../../../src/lib/shared/video-studio/kling21";
import {
	klingTurboStart,
	klingTurboStartTier,
} from "../../../../src/lib/shared/video-studio/kling30-turbo";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import { type GuidePage, guideBinds } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

export const klingTurboInput = "c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979";
const klingTurboEvidence = {
	spec: "/api-manual/video-series/kling-3-0-turbo.json",
	sha256: "537cc86663711c1007b1b1da39cff9398efb3924d07c8656604d5ce4e50106c2",
	tier: klingTurboStartTier(klingTurboStart),
	guides: [klingTurboPage, klingTurboManual, klingTurboHost],
};

const host = "https://kie.ai/kling/v2-1";
const kling21Evidence = {
	spec: "/api-manual/video-series/kling-2-1.json",
	sha256: "3efa86b39e87618a8bdb50735e1decd5a6e409fe1543e821a6a66632619e351b",
	tier: kling21StartTier(kling21Start),
	guides: [kling21Page, kling21Manual],
	sections: [
		{ url: host, sha256: "ce77f9e96d547ee3b091e5b4ed7748435ce9c523e4307134d359c350b54f8f45" },
		{ url: host, sha256: "e6dd98499a7046e940f4c78727f5f0df3ef8290be0af4b901908db032df4788d" },
	],
};

function startPins(model: string) {
	if (model === kling21Start.model) return { input: kling21Input, evidence: kling21Evidence };
	if (model === klingTurboStart.model)
		return { input: klingTurboInput, evidence: klingTurboEvidence };
}

export function klingStartEvidence(model: string, operation: string) {
	return operation === kling21Start.operation ? startPins(model)?.evidence : undefined;
}

export function klingStartSchemaProblem({
	model,
	api,
	apiSchema,
	evidence,
	sources,
}: BoundSchemas) {
	const pins = startPins(model);
	return (
		pins &&
		(api?.spec !== pins.evidence.spec ||
			!apiSchema ||
			api.input !== pins.input ||
			sha256(canonicalJson(apiSchema)) !== pins.input ||
			evidence.catalog?.sha256 !== pins.input ||
			sources.manifest?.[api.spec] !== pins.evidence.sha256 ||
			pins.evidence.guides.some((pin) => sources.pages?.[pin.url]?.sha256 !== pin.sha256))
	);
}

export function klingStartReady(row: DerivedRow, pages: readonly GuidePage[]) {
	const pins = startPins(row.model);
	if (!pins) return true;
	const slots = row.frames?.[kling21Start.operation];
	const slot = slots?.[0];
	return (
		row.route === kling21Start.route &&
		row.catalog === pins.input &&
		row.rest === pins.input &&
		row.spec === pins.evidence.spec &&
		row.d4.d4 === "open-absent" &&
		pins.evidence.guides.every((pin) =>
			pages.some(({ url, sha256 }) => url === pin.url && sha256 === pin.sha256),
		) &&
		slots?.length === 1 &&
		slot?.role === "start" &&
		(row.model === kling21Start.model
			? slot.wire === "start_image_url" &&
				slot.index === undefined &&
				slot.quote === "Required first frame image URL" &&
				kling21Evidence.sections.every((pin) => guideBinds(pages, pin))
			: slot.wire === "image_urls" &&
				slot.index === 0 &&
				slot.quote === "Optional first-frame image URL array.")
	);
}
