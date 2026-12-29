<p align="center">
  <img src="src/lib/assets/siluet-icon.svg" alt="Siluet logo" width="160" height="160">
</p>

<h1 align="center">Siluet</h1>

<p align="center">
  <strong>A personal studio for generating and editing images and video</strong>
</p>

<p align="center">
  <a href="https://github.com/edbfi/siluet/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg?style=flat" alt="License: AGPL-3.0-or-later"></a>
  <a href="https://github.com/oven-sh/bun" title="Bun source"><img src="https://img.shields.io/badge/Bun-000000?style=flat&amp;logo=bun&amp;logoColor=white" alt="Bun"></a>
  <a href="https://github.com/sveltejs/kit" title="SvelteKit source"><img src="https://img.shields.io/badge/SvelteKit-FF3E00?style=flat&amp;logo=svelte&amp;logoColor=white" alt="SvelteKit"></a>
  <a href="https://github.com/microsoft/TypeScript" title="TypeScript source"><img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&amp;logo=typescript&amp;logoColor=white" alt="TypeScript"></a>
  <a href="https://github.com/edbfi/siluet/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/edbfi/siluet/ci.yml?branch=main&amp;event=push&amp;label=CI&amp;style=flat" alt="CI on main"></a>
</p>

Siluet is a private studio for image and video models. It runs on your own computer, with your own API keys.

## Quick start

You need Git and [Bun](https://bun.sh) 1.5 on Linux or macOS. The newest version is on the [Releases](https://github.com/edbfi/siluet/releases) page.

```sh
git clone --branch 0.1.0 https://github.com/edbfi/siluet.git
cd siluet
bun ci
bun run --bun build
bun run start
```

Open the setup URL from the terminal, paste the claim token and choose a username and password. Then add a key in **Settings → Providers** and send your first job from Image Studio or Video Studio. From then on, Siluet is at `http://127.0.0.1:3000` whenever it runs.

If port 3000 is taken, start it with `SILUET_SERVER_PORT=3001 bun run start`. Keep the port you choose, because each browser's sign-in belongs to the exact address.

### Updating

Siluet does not check for new versions. GitHub tells you about them if you choose **Watch → Custom → Releases**.

1. [Back up your data](#your-data), which also stops Siluet.
2. Run `git fetch --tags`, then `git checkout` with the new version's tag.
3. Run `bun ci`, `bun run --bun build` and `bun run start` again. Without the build, the old version starts.

## Your data

Everything is in `~/.local/share/siluet`, or `$XDG_DATA_HOME/siluet`. Set `SILUET_DATA_DIR` to use another directory. Siluet only opens an empty directory or one it made itself.

Finished images and videos are in its `gallery` folder, under names with the date, model and job. They stay there until you remove them in Gallery. With **Save prompts** on, each job's prompt is a private file in `requests`.

To back up:

1. Let jobs that are not sent yet finish, or cancel them. They are **Uploading**, **Waiting to send**, **Sending** or **Paused**. From a restored backup such a job can be sent again, even if it was sent and charged since.
2. Stop Siluet with Ctrl+C.
3. Copy the whole directory.

To restore, stop Siluet, move the current directory away and put the copy in its place.

`studio.key` protects your API keys and authenticator, so keep backups private.

## Signing in

Each browser holds its own sign-in key for the exact address you use. It cannot be copied out of the browser by a web page, and no other local app receives it. You stay signed in for 30 days, or until you have been away for 7.

- Add an authenticator in **Settings → Security**.
- Locked out? Stop Siluet and run `bun run owner:recover`.
- Three limits:
  - A script running inside Siluet's own page could act as you while the page is open.
  - A copy of your browser profile works until you sign out, sign in again or the session ends.
  - An app that used Siluet's address while Siluet was stopped, and that you opened in this browser, may act as you later. If that happened, close its tabs and delete the browser's data for the address before you start Siluet again.

## Prompt enhancer

In **Settings → Prompt enhancer**, enter your text provider’s public HTTPS base URL, model ID and API key. Use a provider that supports OpenAI chat completions. Saving makes no call. Check prices and data retention with your provider.

Open **Prompt enhancer** below the main prompt in either studio. **Format prompt** uses the Seedream 5.x format for images and the Wan 3.0 format for video. You can try these formats with other models too. Review the suggestion, edit it yourself or choose **Add instructions** to refine it. To give directions on the first pass, turn on **Show instructions before formatting** in Settings.

Each request to the text model sends the prompt, any instructions and counts of local references. Files stay here. **Use this prompt** updates your draft. Only **Send** starts generation.

**Creative suggestions** in **Settings → Privacy** adds **Suggest edits** when you review a prompt. Choose any suggestions you want to apply, then review the revision. With a text model connected, this setting also adds **Refine from result** on completed jobs and **Review prompt** on failed jobs that have a saved prompt. Your providers’ rules still apply.

**Go back to my draft** restores one draft, including its files and prompt review. If you open another job before editing the current copy, Siluet discards that copy and its unapplied suggestions. A text request already sent may still be billed.

## API providers

When you use a provider, it receives your key, your prompts and the files you attach. Each has its own terms.

- Poyo.ai · [Terms of service](https://poyo.ai/terms) · [Privacy policy](https://poyo.ai/privacy)
- ToAPIs · [Terms of service](https://toapis.com/terms) · [Privacy policy](https://toapis.com/privacy)
- Siray.ai · [Terms of service](https://docs.siray.ai/protocol/services-agreement) · [Acceptable use policy](https://docs.siray.ai/protocol/acceptable-use-policy) · [Privacy policy](https://docs.siray.ai/protocol/privacy-policy)

## Development

The Git hooks require prek 0.5.0 or later and `uv` on your `PATH`.

```sh
bun run dev                                   # http://127.0.0.1:5173, with its own data directory
prek run --all-files --hook-stage manual      # formatting, lint, types and unit tests
bun run --bun build
bunx --bun --no-install playwright install --only-shell chromium
bun run --bun smoke                           # the released build
bun run --bun test:browser --project=chromium # every journey, on a build with a fixture provider
```

`bun run test` and `bun run check` wait for a machine-wide slot, so several checkouts do not run out of memory together. `SILUET_HEAVY_SLOTS=2` allows two at a time, `SILUET_HEAVY=off` skips the wait and `SILUET_HEAVY_PORT` moves the slot to another port. `bun test <file>` never waits.

Playwright runs WebKit on macOS. Set `SILUET_WEBKIT=1` to try it elsewhere.

Pull requests need `ci-ok` and `pr-policy`. Before a release, run **Actions → Release** on the commit to tag. It adds ARM, macOS, Firefox, WebKit and a dependency audit.

[docs/architecture.md](docs/architecture.md) shows how Siluet works, [docs/decisions.md](docs/decisions.md) says why, and [AGENTS.md](AGENTS.md) has the rules for the code.

### Development skills

Workflow skills are pinned in `skills-lock.json`. Restore them in each checkout with `just skills-install`, and update them with `just skills-update`. Impeccable is checked in, and its files are changed only by its own installer.

## License

[AGPL-3.0-or-later](LICENSE). Licenses of included work are in [licenses](licenses/).
