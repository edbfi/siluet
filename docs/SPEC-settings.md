# Settings in categories (M1)

For the implementer of Settings. Settings is split into five categories, each a separate route under one shared layout. Sources: the owner's [decisions of 2026-12-09](decisions.md#owner-decisions-2026-12-09) (grouped by topic, prompt opt-out under Privacy) and [2026-12-10](decisions.md#owner-decisions-2026-12-10) (a tab row; providers tabbed per provider with General and a second tab for other options; a design pass, then a council whose result is final), [D10](decisions.md#d10--cleaning-is-a-standing-opt-out), [Diagnostics](decisions.md#diagnostics) and [Browser credential](decisions.md#browser-credential). The council of 2026-12-10 (Opus, Sol, Neon) reviewed the design pass; its required changes and decisions are folded in below.

The Save prompts row and prompt storage belong to M2 and are not part of this module; [stored prompts](SPEC-stored-prompts.md#save-prompts-in-privacy) specifies them.

## Categories

The category row is a `nav` named "Settings" with five links styled as tabs, in this order. A link whose exact destination is the current page has `aria-current="page"`; a link to a parent of it, such as Providers or ToAPIs on ToAPIs › Models, has `aria-current="location"`. These are links, not ARIA tabs: no arrow keys, no roving tabindex.

| Category | Route | Holds |
| --- | --- | --- |
| Providers | `/settings/providers/<provider>` | One card per provider with its state in words. General: Connection, the job-key notice, API key, Remove key. ToAPIs also has Models. |
| Privacy | `/settings/privacy` | Remove metadata before upload (D10), with the setup `?offer` flow. |
| Security | `/settings/security` | Authenticator state and Change security, unchanged. |
| Appearance | `/settings/appearance` | Theme: System, Light or Dark, stored in `localStorage["siluet-appearance"]`. |
| Diagnostics | `/settings/diagnostics` | What is recorded and its retention (30 days, within 16 MiB), the store's state, and Clear diagnostics. |

- **Providers.** A second `nav` named "Providers" lists Poyo.ai then ToAPIs, each with its state ("Connected", "Disconnected", "Reconnect", "Repair needed"; the Connection row has the full phrase). A provider gets a third `nav` ("ToAPIs sections") only when it has a second section; Poyo.ai has none, so it shows no sub-tab row and `/settings/providers/poyo/models` is a 404. ToAPIs › Models keeps the inventory: the listing caveat first, then Image and Video models with Check again and a disclosure, closed by default, listing every ledger ID; the shipped model reads "in Studio" as text outside its `<code>`. Without a connected ToAPIs key, Models shows the disconnected line and links to General.
- **ToAPIs reconnect.** Follow the [origin transition](SPEC-media-catalog.md#toapis-origin-transition). Name the new host before key entry. Show the affected job count before replacing a legacy key and explain that those jobs cannot resume. Keep the current key unless the creator explicitly confirms replacement.
- **Credential actions** run on `/settings/providers/<provider>` and take the provider from the route. A form `provider` that differs is refused with 400.
- **Appearance** moves off Studio home. Sign out stays on Studio home.
- **Diagnostics.** No event facts and no placeholder for the log view, which is diagnostics slice 3. Clear opens a confirmation. It is disabled, with its reason beside it, while `canClear()` is false. The `available`, `paused` and `unavailable` states each have their own text.

## Routes and redirects

`/settings/providers` opens `?provider=<id>` when that is a known provider, else the first connected provider, else Poyo.ai. It is a page with a minimal component, so admission treats it like every page, and its server load redirects using the statuses the providers layout already read.

`handle` answers these with 307 and `cache-control: no-store`, after the Host and Origin checks and before owner admission, for GET and HEAD document requests only. Each destination is built from fixed keys, never from the raw query.

| Request path | Destination |
| --- | --- |
| `/settings` | `/settings/providers` |
| `/settings/files` | `/settings/privacy`, plus `?offer` when the request had `offer` |
| `/settings/files/state` | `/settings/privacy/state` (kept for one release, for tabs opened before the update) |
| `/settings/providers?provider=<known id>` | `/settings/providers/<id>` |

Every in-app link uses the new paths. Admission's `pageRoutes` and `endpointRoutes` list the new routes, and its access-page retry keeps `?offer` for `/settings/security` and `/settings/privacy`. Setup's offer runs `/settings/security?offer` → `/settings/privacy?offer` → Studio home.

## Accessibility

- One `h1` ("Settings"). Each page has its own `<title>`, such as "ToAPIs models · Settings · Siluet".
- Category, provider and section links carry `data-sveltekit-reset="false"`, SvelteKit 3's replacement for `keepfocus` and `noscroll`: the pressed link keeps focus and the page keeps its scroll. Security focuses its `h2` only after an action result, never on navigation.
- At 320 px the category row scrolls sideways: the current link, and any link that takes focus, scrolls fully clear of the edge fade (browsers leave a partly visible link under it), part of the next label stays visible, edge state is recomputed on resize, and the scrollbar is thin under a fine pointer and hidden only under a coarse one. All five categories are reachable by keyboard, touch and mouse.
- Status is never colour alone: states are words, and the provider dot changes shape.
- Switches are native `<input type="checkbox" role="switch">`. Every control is at least 44 px.
- **Confirmation dialog** (one shared `ConfirmDialog`, Ark Dialog): `alertdialog`, a 1 px `line` border, a description covering every paragraph, Cancel focused first, focus back on the trigger after it closes. While the action runs, both buttons are disabled and Escape and outside clicks do nothing. A failure shows in the dialog as `role="alert"`.
- Private screens need JavaScript (Browser credential), so there is no no-JS fallback. The server still checks every action.

## Acceptance

- Unit: each redirect and non-redirect (method, data request, unknown provider, extra query); admission's route sets equal the route tree and the retry keeps `offer` for Privacy; credential actions refuse a mismatched provider; the default provider choice; Diagnostics load and Clear, including Clear refused while unavailable.
- Browser, in Chromium and Firefox with one worker: each category and ToAPIs sub-tab by keyboard with `aria-current`; all five categories reachable at 320 px; Clear diagnostics confirmed, cancelled and disabled; the old addresses redirect; the privacy offer and provider journeys keep passing.
- The client stays within the [bundle budget](../scripts/bundle-budget.ts) without raising it.
