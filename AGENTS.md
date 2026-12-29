# iriai-proto

Before you start, read the [AGENTS.md of iriai-spec](https://github.com/danielATiriai/iriai-spec/blob/main/AGENTS.md). It points to the rules and skills for every kind of work. This file holds only what is special about this repository.

- For a new or changed format follow [Adding a model, step by step](https://github.com/danielATiriai/iriai-spec/blob/main/iriai-proto/extensible-models/nodes/adding-a-model-step-by-step.md).
- **Contracts that others pin.** Services and apps use a release tag of this repository, so a merge to `main` changes nothing for them. A release does: read [Releasing](README.md#releasing) first.
- **Do not edit generated or vendored files.** `lexicons/app/iriai/proto/` is generated from `authoring/` with `npm run generate`. All other lexicons are pinned copies that only the Sync lexicons workflow changes.
- **Setup and checks** are in [Commands](README.md#commands). `npm run validate` also says whether a change is compatible with the last release.

Specs and plans do not go in this repository: see [Specs and plans](README.md#specs-and-plans) in the README.
