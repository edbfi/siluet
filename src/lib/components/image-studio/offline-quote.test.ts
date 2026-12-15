import { expect, test } from "bun:test";
import derivedFixture from "../../../../tests/fixtures/poyo-derived-rates.json";
import g7cFixture from "../../../../tests/fixtures/poyo-g7c.json";
import { reviewBinding } from "../../server/services/queue/review-binding";
import { reviewGuidance } from "../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../shared/image-studio/derived";
import { editDisclosure } from "../../shared/image-studio/edit-disclosure";
import { buildPoyoDerivedTemplate } from "../../shared/image-studio/poyo-derived";
import { poyoQueueRows as queueRows } from "../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../shared/media-catalog/queue-row";
import type { PricingFeeds } from "../../shared/pricing/feeds";
import { decodePoyoPricingFeed, type PoyoPricingFeed } from "../../shared/pricing/poyo-feed";
import { derivedOfflineQuote } from "./offline-quote";

const feed = decodePoyoPricingFeed(derivedFixture) as PoyoPricingFeed;
const now = Date.parse(feed.confirmedAt) + 1000;

test("the browser's offline quote equals the server's for a row whose billed field is fixed", () => {
	const shipped = queueRows.find(({ rateKey }) => rateKey === "grok-imagine-image-2.0");
	if (!shipped) throw new Error("grok-imagine-image-2.0 is a queued text row.");
	// The quality the table reads is sent as the row's fixed value, never as a draft option.
	const row: ImageQueueRow = {
		...shipped,
		fields: shipped.fields.filter(({ wire }) => wire !== "quality"),
		fixed: { ...shipped.fixed, quality: "low" },
	};
	const feeds: PricingFeeds = {
		poyo: feed,
		poyoBasis: {
			revision: feed.revision,
			feedSha256: "0".repeat(64),
			digests: { [shipped.rateKey as string]: row.basis },
		},
	};
	const draft = createDerivedDraft(row, "A lighthouse at dusk");
	expect(draft.options).not.toHaveProperty("quality");
	const request = buildPoyoDerivedTemplate(row, draft);
	const browser = derivedOfflineQuote(feeds, row, request, now, reviewGuidance(row).imageCount);

	const { derivedTerms } = reviewBinding(() => "digest", editDisclosure);
	const live = {
		derived: true,
		count: 1,
		retryLimit: 0,
		key: row.key,
		draft,
		acceptUnknown: false,
		acknowledgeD4: false,
		token: undefined,
		// The server binds the row's digest, which the browser's row leaves out.
		row: { ...row, contract: "0".repeat(64) },
	} as const;
	const server = derivedTerms(live, request, {} as never, feeds, 1, now);
	// 2K, the largest tier (G16), at low quality, one image: 12 credits in the pinned price table.
	expect(browser).toMatchObject({ status: "known", perRequest: "12" });
	expect(server.quote).toEqual(browser);
});

test("an Ideogram v4.6 edit's guides change nothing, and auto at high quotes at most its 4K cell", () => {
	const g7c = decodePoyoPricingFeed(g7cFixture) as PoyoPricingFeed;
	const row = queueRows.find(
		({ key }) => key.model === "ideogram-v4.6-edit" && key.operation === "reference-image-edit",
	) as ImageQueueRow;
	const feeds: PricingFeeds = {
		poyo: g7c,
		poyoBasis: {
			revision: g7c.revision,
			feedSha256: "0".repeat(64),
			digests: { [row.rateKey as string]: row.basis },
		},
	};
	const at = Date.parse(g7c.confirmedAt) + 1000;
	const { imageCount } = reviewGuidance(row);
	const source = [{ kind: "url" as const, url: "https://media.example.com/source.png" }];
	const guides = [1, 2, 3, 4].map((index) => ({
		kind: "url" as const,
		url: `https://media.example.com/guide-${index}.png`,
	}));
	const template = (quality: string, withGuides: boolean) =>
		buildPoyoDerivedTemplate(row, {
			...createDerivedDraft(row, "Match the guides' palette"),
			options: { ...createDerivedDraft(row).options, size: "auto", quality },
			references: source,
			guides: withGuides ? guides : [],
		});
	expect(derivedOfflineQuote(feeds, row, template("medium", true), at, imageCount)).toEqual(
		derivedOfflineQuote(feeds, row, template("medium", false), at, imageCount),
	);
	expect(derivedOfflineQuote(feeds, row, template("high", true), at, imageCount)).toMatchObject({
		status: "maximum",
		perRequest: "120",
	});
	expect(derivedOfflineQuote(feeds, row, template("very_low", true), at, imageCount)).toMatchObject(
		{
			status: "known",
			perRequest: "1.6",
		},
	);
});
