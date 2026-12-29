# Architecture

Siluet is one SvelteKit app that runs on the owner's computer. The browser shows the studio. The server holds the keys, talks to the providers and keeps the files. [AGENTS.md](../AGENTS.md) lists the folders and the rules for changing them.

## The parts

- **Pages.** The composer builds its form from the schema of the chosen model. The tab keeps drafts, uploads and unanswered sends in memory while the owner moves between pages.
- **Session.** Each browser signs in with a key that a page cannot copy. Requests carry a token that lasts ten minutes and exists only in the page's memory. A service worker adds it to requests for images and video.
- **Server.** `openStudio` opens the data directory and starts everything else: the database, sealed provider keys, the model catalog, jobs, uploads and Gallery.
- **Worker.** One loop takes every job through its steps. The database says what is due, so a restart goes on where it stopped.
- **Drivers.** One for each provider. A driver turns Siluet's requests into the provider's own and its replies into one common shape.
- **Pipeline.** A program that runs on GitHub, not in the app. It reads the providers' public pages and builds the catalog.

## Prompt review

The enhancer has its own sealed connection. Its revision identifies the destination the owner saw. A separate, authenticated `POST /enhance` carries a fresh request ID, revision, text, media counts and output kind. The server chooses a template from [the prompt formats](../prompts/formats.json). It checks the revision and the creative suggestions preference, then records the ID and rate start together before making one bounded request. A lost reply leaves the ID spent. No prompt or reply enters the database.

Suggestions live in the composer. Applying one edits the prompt field through the same path as typing. It creates no job and leaves the other fields alone.

## From Send to Gallery

1. Send copies the draft and gives the copy a Send ID. The page repeats a lost request with the same ID, and the server answers it with the jobs it already made.
2. The server stores the jobs. Prompts go into private files, or stay in memory if the owner turned off **Save prompts**. They never enter the database.
3. A job with files is **Uploading** until the provider has them. The page sends each file to the server once, and again only if the server has deleted it meanwhile. The server removes metadata from images, unless the owner turned that off, and passes the file on. Jobs that use the same file share one upload.
4. The job is **Waiting** until the provider's rate limit has room.
5. The job becomes **Sending** in the database, and then the request leaves, once. If the reply is lost, the job is **Uncertain** and is not sent again.
6. While the job is **Running**, the worker asks the provider about it. A task can stop and ask for more, such as a mask. The job that answers then takes the task over.
7. When the provider is done, the result links are stored first. While the job is **Saving**, each file is written under a temporary name and then moved into `gallery`.
8. The job is **Done** when every file is saved. A charge that comes later is followed for a day.

## How models and prices get in

Every day a GitHub workflow runs the pipeline:

1. **Read.** It reads each provider's models, and then their prices.
2. **Correct.** `corrections.json`, beside each driver, holds reviewed fixes for what a provider leaves out or gets wrong. A reviewed price holds until its words, rates or options change. New amounts alone seldom need a new review.
3. **Check.** It tests each model by itself and tries the provider's own examples on it. A model that cannot be read keeps its last good version. So does a whole provider if its lists cannot be read or many of its models disappear at once. Its prices are still read, and the other providers are still published.
4. **Publish.** Another job, which reads no provider pages, checks the result again and writes it to the `catalog` branch. Anything that needs a look goes into one GitHub issue, labeled `ci`, which closes by itself. If nothing changed, only the dates are brought up to date once a week.

Each provider's `source.ts`, beside its driver, joins two readers: one from `pipeline/formats/` for its models and one from `pipeline/prices/` for its prices. A model reader passes on what its pages say about a price, but never reads it, so a provider with a new way to publish prices needs only a price reader. A new provider comes with its part of `catalog/`, which the first build starts from.

A price is data: a unit and a small rule that the app calculates from the request. If the pipeline does not understand all of a price, the model has only the provider's own words and Siluet shows no total. A price that disappears from the provider's pages stays, with the date it was read, and is reported. It goes only when the provider itself says that the model has no price.

Siluet comes with a copy of the catalog. At start and once a day it looks for a newer one, checks its size, hashes and shape, and then changes over. Open pages take it in by themselves, and drafts stay as they are. It never waits for GitHub.
