# iriai-proto

## Specs and plans

Do not add or maintain specs or plans in this repository. Open or update a PR in [iriai-spec](https://github.com/danielATiriai/iriai-spec) for product decisions, design, or implementation plans, and link the spec PR from the implementation PR. [Imported decisions and plans](https://github.com/danielATiriai/iriai-spec/blob/main/iriai-proto/legacy-specs/SPEC.md)

Record contracts for IriaiProto, the first namespace of PlaceProto: the event sidecar, the shared Location definition, fixtures and the named-place list. Releases are pinned git tags; services and apps consume a tag, never a floating latest.

The record namespace is `app.iriai.proto` and is read from [`iriai-proto.config.json`](iriai-proto.config.json).

## What is in a release

| Path | What it is |
|---|---|
| `lexicons/app/iriai/proto/` | Our lexicons, generated from `authoring/`: `event` (the sidecar record) and `defs` (`eventView`, `eventVersion`) |
| `lexicons/community/` | Vendored community schemas, unchanged, pinned by publisher URI and CID in `lexicons.json` (MIT, see `lexicons/community/LICENSE`) |
| `lexicons/app/bsky/`, `lexicons/chat/`, `lexicons/com/`, `lexicons/tools/` | The Bluesky post schema and every schema it refers to, vendored and pinned the same way |
| `fixtures/` | Valid and invalid sidecars for every Location variant, including an unknown variant that must round-trip unresolved |
| `places/japantown.json` | The versioned named-place list for YC, stewarded by events.iriai.app |
| `src/` | Shared code: `validateEventSidecar`, `checkLocation`, `resolveLocation`, `compatibilityLocations`, `namedPlaces` |

## The sidecar

A PlaceProto event is a `community.lexicon.calendar.event` record plus an `app.iriai.proto.event` sidecar in the same repository:

```json
{
  "$type": "app.iriai.proto.event",
  "eventUri": "at://did:plc:…/community.lexicon.calendar.event/3lzkvx7ysb22c",
  "location": {
    "$type": "community.lexicon.location.geo",
    "latitude": "37.785054",
    "longitude": "-122.429827",
    "name": "Japantown Peace Plaza"
  }
}
```

`eventUri` must name the community event collection in the same repository, by DID. `location` is one value from the open union of geo, address, fsq and hthree; unknown variants are kept and left unresolved. The community event's `locations` array is a compatibility copy of the sidecar location.

## Commands

```bash
npm ci
npm run generate         # regenerate lexicons/app/... from authoring/
npm run validate         # generated == committed, one Location union, compatible with the last release, lexicon docs, build, tests
npm run build            # lex build (generated TypeScript) + tsc
npm run verify-consumer  # clean consumer: npm ci + lex build from the pinned lexicons, no lex install
```

Tool versions are exact pins in `package.json` and `package-lock.json`. `lex install` runs only in the **Sync lexicons** workflow, which resolves the vendored schemas from the network and commits their pins.

## Try it

[`examples/try-it`](examples/try-it) is a twenty-line program that builds the contracts from the pinned v0.1.0 release (bundle SHA-256 checked) and queries the live index at `https://query.iriai.app` for events near Japantown Peace Plaza, validating each result. `npm run verify-try-it` runs it from a clean copy, as the daily **Try-it example** workflow does.

## Follow changes

There is no Iriai-hosted stream in YC. To follow PlaceProto events as they are written, read Bluesky's public Jetstream filtered to `community.lexicon.calendar.event` and `app.iriai.proto.event`. The [stream recipe](https://github.com/danielATiriai/iriai-proto-index/blob/main/docs/stream-recipe.md) in iriai-proto-index explains resuming from a cursor and pairing each sidecar with its event, and the planned [Iriai change feed](https://github.com/danielATiriai/iriai-proto-index/blob/main/docs/change-feed.md) is labelled coming soon.

## Releasing

One-time setup, before the first tag is pushed (GitHub creates a missing environment with no protection):

- An environment named `release` with Daniel as required reviewer and the secret `PUBLISHER_APP_PASSWORD`.
- A tag ruleset for `v*` that restricts creation, update and deletion, so an approved tag cannot be moved.

Then for each release:

1. Every place in `places/japantown.json` has `coordinatesVerified: true`, and `CHANGELOG.md` has a section for the version in `package.json`.
2. Push tag `v<version>`. The **Release** workflow checks the tagged commit, then waits for approval of the `release` environment.
3. After approval it publishes our lexicons (`node scripts/publish.mjs --list` names them) as `com.atproto.lexicon.schema` records from publisher.iriai.app, resolves them back through `_lexicon.proto.iriai.app`, writes `release-manifest.json` (commit, record URIs and CIDs, pins, tool versions, who approved) and creates the GitHub release with the checksummed bundle.

The publisher app password is only in the `release` environment secret `PUBLISHER_APP_PASSWORD`.

## Seed events

`seeds/japantown-2026-10.json` lists the real, sourced Japantown events the steward account (events.iriai.app, D-26) publishes. Each seed becomes one `community.lexicon.calendar.event` and its `app.iriai.proto.event` sidecar, written together in one `applyWrites` batch with the record keys chosen first, so neither record exists without the other. The event's `locations` carry the place's address and a copy of the sidecar location for apps that only read the community event.

One-time setup: an environment named `steward` with Daniel as required reviewer, deployments limited to `main`, and the secret `STEWARD_APP_PASSWORD` (the `iriai-seeding` app password for events.iriai.app).

To publish, run the **Publish seed events** workflow from `main` with the seed ids and `dry_run` unticked, then approve the `steward` environment. A seed already in the steward's repository (same source URL and start time) is reported, not written again, and the run prints its record keys.

To correct a published seed, record its keys under `published` (`eventRkey`, `sidecarRkey`) in the seed list, edit the seed, and run the workflow again. The pair is rebuilt with the same keys and original `createdAt`, and whichever record changed is updated in place in one batch guarded by `swapCommit`; a recorded seed is never created twice, and one whose records are missing stops the run rather than being recreated. An unrecorded event from the same source at a different time also stops the run, since that is what an edited but unrecorded seed looks like, unless it is another seed in the list (a multi-day event is one seed per day sharing one source). `node scripts/publish-seeds.mjs --dry-run --seeds <id>` prints the records locally after `npm run build`.

## Reading posts

`readPosts` reads Bluesky posts (`app.bsky.feed.post`) and draft Iriai posts (`app.iriai.proto.post`) into one view: text, annotations, media and places. It never fetches or writes. The caller says who may see each record, and a record without that is left out.

```ts
import { readPosts } from '@iriai/proto'

const owner = 'did:example:cafe'
const uri = `at://${owner}/app.iriai.proto.post/3m9k2p7ysb22c`
const { posts, empty } = readPosts({
  posts: [{ uri, cid: postCid, owner, visible: true,
    value: { $type: 'app.iriai.proto.post', text: 'Soup is back', createdAt: '2026-12-22T20:00:00Z' } }],
  media: [{ uri: `at://${owner}/app.iriai.proto.media/3m9k2q4wxt22d`, cid: mediaCid, owner,
    visible: true, authorized: true, value: mediaRecord }], // its `subject` is the post's uri
  locations: [], // in the form queryPostLocations takes, below
  unavailable: [], // CIDs of files known to be gone
})
posts[0].text // 'Soup is back'
empty // how many posts were left out because they have neither text nor media
```

- `value` is the record as JSON. It is returned unchanged in `source`, where captions, link cards, quoted posts, labels and everything else the view does not show stay.
- Posts come newest first. `account`, `bounds` and `history` work as in `queryPostLocations`.
- A record that fails its schema is left out whole, and so is one with a file of the wrong type or a date that is no instant, such as a leap second. When two inputs have the same `uri`, only the last one counts. An annotation with a wrong range is left out alone. An annotation of kind `unknown` is passed on and must not be rendered.
- A file that is not in `unavailable` is shown, but nothing checked that it can be fetched. A size limit in a schema is not checked.
- Reading a public post gives no right to publish it again.

The Iriai post and Media formats are drafts in `drafts/`. They may change, they are not in the exported `lexicons`, and no release publishes them. Do not write records with them yet.

## Publisher cleanup

Use `cleanupSidecars` in the authorized publisher. Supply a `CleanupRepository` scoped to
one owner DID and the exact core write approved for removal. A write identifier must
distinguish identical recreations, for example the commit that wrote that URI.

```ts
import { cleanupSidecars, type CleanupRepository } from '@iriai/proto'

async function remove(repository: CleanupRepository, uri: string, write: string) {
  const result = await cleanupSidecars(repository, { uri, write })
  if (!result.complete) {
    console.warn(result.reason, result.deniedCollections, result.remaining, result.uncertain)
  }
  return result
}
```

The adapter scans all pages and collections at one verified revision, classifies
records independently of untrusted claims, and includes denied matches. Mark
ambiguous candidates `uncertain` and incomplete listings `complete: false`.
`deleteAt` must enforce current grants and atomically compare the repository revision
and write identities before deleting the batch. Return `conflict` for a failed
comparison. The helper allows three write attempts, rereads after conflicts and
requires a fresh empty check for success. A missing core permits orphan cleanup.
Retry with the original write identity. A changed target stops the operation.
Denied records may remain public. See the in-memory adapter in
[test/sidecar-cleanup.test.ts](test/sidecar-cleanup.test.ts).

## Reading Location associations

Pass verified current originals and associations in public scope after applying
visibility, retirement and mapping policy. The caller supplies owner, authorization,
validity and mapping facts independently of record data. Use one current value per
URI. Leave ambiguous mappings out. Calle 24 only reads these projections.

```ts
import { GEO, applyLocationEvidence, queryPostLocations } from '@iriai/proto'

const owner = 'did:example:cafe'
const collection = 'app.bsky.feed.post'
const uri = `at://${owner}/${collection}/k`
const post = { uri, owner, valid: true, visible: true, publishedAt: 1000,
  mapping: { collection, kind: 'post' as const } }
const tag = { uri: `at://${owner}/example.test.location/l1`, owner,
  visible: true, authorized: true, subject: uri,
  location: { $type: GEO, latitude: '37.752', longitude: '-122.418' } }
const bounds = { south: 37, north: 38, west: -123, east: -122 }
queryPostLocations([post], [tag], { bounds }) // one current match without history

const history = applyLocationEvidence(new Map(), [
  { uri: tag.uri, kind: 'create', order: 1 },
  { uri, kind: 'delete', order: 2 },
  { uri, kind: 'create', order: 3 },
  { uri, kind: 'text', order: 4 },
])
queryPostLocations([post], [tag], { bounds, history }) // old point excluded
queryPostLocations([post], [tag], { account: owner, history }) // Post still visible
```

Use a common numeric publication time unit for sorting. Only explicit validated
geo points qualify for bounds. Results contain original URIs and matching points
before grouping or paging. No Location is inferred or written.

Keep the returned history map across rebuilds and pass it back to
`applyLocationEvidence` for duplicate or late facts. Use stable safe-integer positions
in verified repository order, equal for writes in one commit. Supply verified
Post creations, deletions, classified edits and Location writes or removals.
A failed read, partial listing, arrival time or changed CID cannot establish a
deletion or classify an edit. Without evidence a snapshot can expose leftover
tags. After known deletion supply the replacement create position. After a
non-text or mixed edit supply the edit position. Tags need a verified write at
or after the applicable boundaries. Text edits require no retagging or venue approval.

For other mapped cores use `matchLocation` with the latest subject write order,
CID, commit and verified coverage through the query revision. Supply the tag write
order and a binding to that CID and subject commit. For joint writes use
`{ cid, sameCommit: true }` and the verified tag commit. Snapshot presence alone
cannot prove a joint write. The existing Event sidecar API remains available.
