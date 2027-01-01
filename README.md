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

Siluet runs on your own computer, with your own API keys for [Poyo.ai](https://poyo.ai), [ToAPIs](https://toapis.com) and [Siray.ai](https://siray.ai). A provider you use receives your prompts and the files you attach.

## Quick start

You need Git and [Bun](https://bun.sh) 1.5 on Linux or macOS.

```sh
git clone https://github.com/edbfi/siluet.git
cd siluet
bun ci
bun run --bun build
bun run start
```

Open the setup URL from the terminal, paste the claim token, choose a username and password, and write down your recovery key. Then add a provider's key in **Settings → Providers**.

Siluet runs at `http://127.0.0.1:3000`. Set `SILUET_SERVER_PORT` to use another port.

**Without your password or recovery key, nobody can open your studio.** Lost your authenticator and its backup codes? Stop Siluet and run `bun run owner:recover`.

## Updating

Siluet is in development, and a new version can refuse an older studio. Let jobs finish, download what you want to keep and stop Siluet. Save the commit ID from `git rev-parse --short HEAD`. Run `git switch main`, then `git pull`, and repeat the last three commands above.

If Siluet refuses your studio, keep its directory intact. To reopen it, run `git switch --detach <commit>` with the ID you saved and repeat the last three commands above. To start a new studio instead, set `SILUET_DATA_DIR` to an empty directory.

## Your data

Everything is in `~/.local/share/siluet`, or `$XDG_DATA_HOME/siluet`. Set `SILUET_DATA_DIR` to change it. It is encrypted with your password, so use **Download** in Gallery to get ordinary files. This protects a stolen disk or a copied folder, not a computer in use.

Siluet locks when the last browser signs out, nobody uses it for a while or you stop it. Sent jobs go on after your next sign-in, but a provider can delete a result after 24 hours.

To back up, stop Siluet and copy the whole directory. A restored backup can send, and charge for, a job that was still unsent.

## Development

You need [prek](https://github.com/j178/prek) 0.5.0 or later and [uv](https://github.com/astral-sh/uv). [AGENTS.md](AGENTS.md) has the rules for the code.

```sh
bun run dev                                   # http://127.0.0.1:5173, with its own data directory
prek run --all-files --hook-stage manual      # formatting, lint, types and unit tests
bun run --bun build
bunx --bun --no-install playwright install --only-shell chromium
bun run --bun smoke                           # the production build
bun run --bun test:browser --project=chromium # browser journeys
```

## License

[AGPL-3.0-or-later](LICENSE). Licenses of included work are in [licenses](licenses/).
