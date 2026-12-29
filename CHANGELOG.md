# Changelog

## Unreleased

- Added the Japantown seed list, `buildSeedRecords` and the **Publish seed events** workflow. Each event and its companion record are written together. Seeds support attendance mode and separate dates for multi-day events.
- Added in-place corrections that preserve recorded keys and the original `createdAt` and guard updates with `swapCommit`. The new script refuses pairs with distinct keys.
- The steward published all nine Japantown seeds on 2026-10-13 and recorded their keys in the seed list.
- Added experimental App, Place, Post and Location records and shared link and media definitions. The comparison reports breaking changes and blocks them only for stable names.
- Removed `app.iriai.proto.event`, `app.iriai.proto.defs#eventView` and `app.iriai.proto.defs#eventVersion`. A community event can now have a same-key Location. Existing published seed pairs remain on v0.1.0.
- `readPosts` reads Bluesky embeds and native inline media. Removed the draft Media input, joined source records and normalized credit field. The original record remains in `source.value`.
- Location joins require a visible subject, verified authority, the same repository and key, and an exact subject URI. Edits keep the point. Known deletions still invalidate earlier associations.
- Both examples use invented community events and local contracts.
- Vendored `app.bsky.feed.post` and what it refers to, pinned by URI and CID. The same sync took the newer published `community.lexicon.calendar.event`, which adds optional `media` and `rsvpExpected` and allows `community.lexicon.location.place` as a location.
- `node scripts/publish.mjs --list` prints the schemas a release would publish.

## 0.1.0

First contracts release (slice 1.1, BUILD-001).

- `app.iriai.proto.event`: the PlaceProto event sidecar, key `tid`, with required `eventUri` (at-uri, Agreed 2026-10-11) and required `location`.
- `app.iriai.proto.defs`: `eventView` and `eventVersion`.
- One Location union (geo, address, fsq, hthree; open) generated into every record and view from `authoring/location.json`.
- Vendored `community.lexicon.calendar.event`, `community.lexicon.calendar.rsvp`, the four `community.lexicon.location.*` variants and `com.atproto.repo.strongRef`, pinned by URI and CID.
- Fixtures for every Location variant, an unknown variant, and the writer's rejection cases.
- Named-place list 1.0.0 for Japantown: Peace Plaza, JCCCNC, New People Cinema, Christ United Presbyterian Church, Buddhist Church of San Francisco.

Not in this release: the Post sidecar and the method lexicons (createEvent, deleteEvent, getEvent, queryEvents and the rest). They follow in a compatible 0.2.0.
