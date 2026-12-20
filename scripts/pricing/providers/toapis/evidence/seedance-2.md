# Seedance 2 Standard and Fast pricing sources

Both global guides were captured on 2026-12-15 UTC. The SHA-256 digests cover the uncompressed HTML.

| Guide and model ID | SHA-256 | Resolutions | Quote rows |
| --- | --- | --- | --- |
| [Standard](https://toapis.com/model-guide/seedance-2) `seedance-2` | `e88d2a2591779be3f30925027bfa443d2fc07e77d8f272eed6e05a74cb671459` | 480p, 720p, 1080p, 4k | 8 |
| [Fast](https://toapis.com/model-guide/seedance-2-fast) `seedance-2-fast` | `27ae1ba2565752d47b7325a8b70c51e0d13d8d16f230b25855f41d5d421fc3c6` | 480p, 720p | 4 |

The visible tables group USD per million total tokens by resolution and video input.
In the embedded quote data, each row key and its parameters agree on `duration=5s`,
`has_video_input` and `resolution`. Only rows for the guide’s exact model count.
Fast’s separate `seedance-2-fast-ext` record is for extension.

For 480p and 720p without video input, the embedded rates were $6.571429 for Standard and
$4.141791 for Fast per million total tokens. These observations establish neither a rate
at other durations nor a request total. [Review uses fresh rates only](../../../../../docs/SPEC-catalog-engine.md#seedance-2-standard-and-fast-public-frames-on-toapis).

For [text-to-video](../../../../../docs/SPEC-catalog-engine.md#seedance-2-standard-and-fast-text-on-toapis), the 2026-12-19 [bundled feed](../../../../../pricing/v1/toapis.json) also lists Standard 1080p at $7.285714 per million total tokens for five seconds without video input. The offline collector test uses a synthetic table showing $7.2857. No new HTML capture was available.

To check a saved HTML page offline from the repository root, pass its model ID and path.
Compare the digest and parsed tiers with the capture above.

```sh
bun -e '
  import { bestEffortGuides } from "./scripts/pricing/providers/toapis/catalog.ts";
  import { readGuide } from "./scripts/pricing/providers/toapis/guide.ts";
  const [model, path] = Bun.argv.slice(1);
  const bytes = await Bun.file(path).bytes();
  console.log(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
  const spec = bestEffortGuides.find(g => g.model === model);
  console.table(readGuide(new TextDecoder().decode(bytes), spec).rates);
' seedance-2 /path/to/seedance-2.html
```
