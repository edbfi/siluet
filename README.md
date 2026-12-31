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

Open the setup URL from the terminal, paste the claim token and choose a username and password. Siluet then shows your recovery key, 24 words that open your studio if you forget the password. Write them down, then add a provider's key in **Settings → Providers**.

Siluet runs at `http://127.0.0.1:3000`. Set `SILUET_SERVER_PORT` to use another port.

Forgot your password, or lost your authenticator? Stop Siluet and run `bun run owner:recover`. It needs your recovery key, or your password to turn off two-step sign-in. **Without the password and the recovery key, nobody can open your studio**, and no command can change that.

## Updating

Siluet is in development. When its stored format changes, it refuses a studio made before the change, and nothing converts it. Before you update, let your jobs finish, download what you want to keep and note the commit that `git rev-parse HEAD` shows. To open that studio again, check out its commit and repeat the last three commands above.

To update, stop Siluet, run `git switch main` and `git pull`, then repeat the last three commands above.

## Your data

Everything is in `~/.local/share/siluet`, or `$XDG_DATA_HOME/siluet`. Set `SILUET_DATA_DIR` to change it. Finished files are in `gallery`.

Your password encrypts the database, with your jobs, history, API keys and settings, and the prompts that Siluet saves if you turn on **Save prompts** in **Settings → Privacy**. **Pictures, videos, previews and attached files are not encrypted**: whoever can read the directory can open them, and the names in `gallery` show the model and the date.

This protects what is encrypted, on a stolen disk, in a copied directory or in a backup. It does not protect against someone who controls the computer while Siluet is open, or against what the system writes to swap or a hibernation file. Use full-disk encryption for that, and for your pictures and videos.

Siluet opens when you sign in, and locks when the last browser that gave the password signs out or when you stop it. While it is locked, jobs wait. A job that was already sent goes on at its provider, and Siluet saves its files after you sign in again. A provider can delete them after 24 hours. A job that was not sent yet ends as Not sent, unless its prompt is saved and all its files have reached Siluet.

To back up, let unsent jobs finish or cancel them, stop Siluet and copy the whole directory. Without the file `keyring` nothing in a backup can be opened. A restored backup can send, and charge for, a job that was still unsent. A copy opens with the password and recovery key it had when it was made, also after you change them.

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
