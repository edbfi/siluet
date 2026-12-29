# Decisions

What was decided, and why. [architecture.md](architecture.md) shows how the parts fit together.

## Sending and money

- **Send never asks.** The owner sends many times in a row, so there is no review step. Warnings and the price stand beside the button, and Request details is optional.
- **Each press makes its own jobs.** Two quick presses are two wishes. Only a repeat of the same press shares its Send ID.
- **A request that may cost money leaves at most once.** After a lost reply nobody knows whether it was charged, so the job is Uncertain. Siluet looks for its task only where the model documents a reference for that.
- **A mismatch warns and does not block.** The provider decides what its model accepts, and its documentation can be wrong.
- **A default is sent only for a required field.** Otherwise the provider applies its own.
- **An unknown price says so.** Siluet shows a total only when it understands every condition. A list price is named as one, since an account may pay something else.
- **A price that was wrong twice is not used.** Siluet then shows only the provider's words until the next catalog.

## Models

- **Models are data.** They change often, so a new model needs no new code.
- **Provider, operation and model ID name a model.** One ID can do several things, each with its own options.
- **No AI reads the documentation.** A parser covers nearly all of it, costs nothing to run every day and gives the same result each time.
- **Models and prices are read apart.** They often stand on different pages, and a new layout of one should not freeze the other.
- **Pages are read with plain requests, under an honest name.** Every provider's prices are in its replies, so a browser would only be slower and break more often. A site that refuses is left alone.
- **Only CI reads the providers.** One polite build a day serves every Siluet.
- **What is only inferred is a suggestion.** A guess from an example must not forbid a value or require one.
- **A missing model goes only when every listing agrees.** One broken page should not take a model away.
- **The catalog has a format number.** Released versions read the same catalog as the newest one. One that meets a higher number keeps the models it has and asks for an update.
- **The catalog address is fixed in the code.** Nothing can point Siluet at another catalog.

## Files

- **Every result is saved by itself.** Providers delete their copies, some after a day.
- **Only common image and video types are shown.** Any other file, such as SVG or HTML, could carry a script, so it can only be downloaded.
- **Images are cleaned before they are sent.** Photos can hold a location. An image that cannot be cleaned is sent only if the owner says so.
- **Siluet leaves 512 MiB of the disk free.** A full disk would harm more than Siluet.

## Privacy and access

- **Prompts stay out of the database.** Deleted text can remain readable inside a database file. A file of its own can be deleted.
- **Provider messages are compared with the prompt.** They can repeat it. If the prompt is gone, only the error code is kept.
- **The sign-in key stays in the browser.** A page can use it but not copy it, and no other local app receives it. Cookies would reach every port on the same address.
- **No address holds a secret.** Addresses end up in histories and logs, so a download sends its one-use code in a form.
- **Drafts live in memory only.** They can hold private text and files. The tab warns before it closes with a draft or an unanswered send, and forgets both when the login ends.

## Data directory

- **Siluet opens only an empty directory or its own.** It reads the marker before it touches anything, so a wrong path harms nothing.
- **A new version keeps the owner's data.** Whoever changes what is stored also writes its conversion from every released version. The marker names the schema, so a later version can recognize an older directory. The name is a hash of the SQL statements alone, comments included. A change to what a column holds, to the files beside the database or to how secrets are sealed needs a new name too, for example through a comment in the schema.
