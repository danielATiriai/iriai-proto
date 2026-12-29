# iriai-proto

## Specs and plans

Do not add or maintain specs or plans in this repository. Open or update a PR in [iriai-spec](https://github.com/danielATiriai/iriai-spec) for product decisions, design, or implementation plans, and link the spec PR from the implementation PR. [Imported decisions and plans](https://github.com/danielATiriai/iriai-spec/blob/main/iriai-proto/legacy-specs/SPEC.md)

## Experimental contracts

Consumers pin a release tag. This candidate removes `app.iriai.proto.event`,
`defs#eventView` and `defs#eventVersion`. Existing consumers stay on v0.1.0
until they adopt the new contracts separately. There is no automatic conversion.

All five names below are experimental. They can change under the same name
until Daniel declares them stable. The comparison against the last release
reports breaks and blocks them for NSIDs in `stable` in
[the configuration](iriai-proto.config.json). That list starts empty.

| Name | Example or use |
| --- | --- |
| `app.iriai.proto.app` | `{"name":"Walks","entries":[]}`. Description, blob icon, creation time and store entries are optional. An `app.iriai.proto.app#iosEntry` or `#androidEntry` requires a `uri`. |
| `app.iriai.proto.place` | `{"name":"Sample Cafe","hours":{"timezone":"America/Los_Angeles","periods":[{"day":5,"opens":"20:00","closes":"01:00"}]}}`. One site per record. Sunday is zero. An earlier closing time means the next day. Closing time may be absent. |
| `app.iriai.proto.post` | `{"createdAt":"2026-12-01T00:00:00Z","text":"Walk today"}`. Text may have up to 3,000 graphemes. A publication may contain only media and its timestamp. |
| `app.iriai.proto.location` | `{"subject":"at://did:example:walks/community.lexicon.calendar.event/3lzkvx7ysb22c"}`. Add a `location` value when known. |
| `app.iriai.proto.defs` | Shared link, image, video, external file, aspect ratio and role definitions. |

Examples above omit the record's `$type`, which is its full collection name.
Author schemas in [authoring](authoring). The generator reads the namespace
from configuration and expands [the shared union](authoring/location.json).
The community and Bluesky schemas remain pinned in [lexicons.json](lexicons.json).

### Media and extra fields

Place and native Post hold an ordered `media` list. Our writers use account
blobs for `#image` and `#video`, including a video's optional poster.
`#externalImage` and `#externalVideo` describe existing third-party files
by URI, CID, MIME type and size. The community calendar event carries its
own flyer in `media` with `role: "flyer"` and a picture blob in `content`.
Bluesky posts keep their original embeds.

Application fields outside the schema pass through in the original value.
When reading credits, match a file by CID and take the first matching
item with credits. List positions can change when files disappear.

The [AT Protocol Lexicon style guide](https://atproto.com/guides/lexicon-style-guide)
informs the small required sets, shared definitions and open unions. We keep
Bluesky's string list for `langs`, use final names while experimental and keep
translations as application fields until there is a shared format for them.

### Reading Location associations

Write an item and its available Location together in one `applyWrites` batch.
Choose an unused item key across collections in the repository. Reuse that
key in the Location collection. For example, the event above has its Location at
`at://did:example:walks/app.iriai.proto.location/3lzkvx7ysb22c`.
Never overwrite a Location naming another item. A later position can be added
at this same address. Change the Location with the venue when an item moves.

`matchFacet(core, tag, history)` checks the full DID subject URI, repository,
collection and key against caller-verified records. Supply a valid, visible
core with its collection mapping, and a visible, authorized tag. Missing
evidence grants nothing. A matching tag may be empty. `matchLocation` returns
a point only when the value resolves locally. A written Place address never
overrides or supplies the point.

Edits keep the association. Pass verified repository order to
`applyLocationEvidence` and retain deletion evidence across rebuilds.
After a known deletion, a replacement needs a proven creation and a Location
written with or after it. A snapshot alone cannot detect missed deletions.
`queryPostLocations` filters visible originals by account and inclusive bounds
before paging. Without bounds unlocated posts remain visible. With bounds
only matching points qualify. A nearest-first service can use `matchFacet`
to distinguish an empty Location from a missing one.

## Commands

```bash
npm ci
npm run generate         # regenerate lexicons/app/... from authoring/
npm run validate         # generated == committed, one Location union, report differences against the last release, lexicon docs, build, tests
npm run build            # lex build (generated TypeScript) + tsc
npm run verify-consumer  # build pinned schemas and test a packed install
```

Tool versions are exact pins in `package.json` and `package-lock.json`. `lex install` runs only in the **Sync lexicons** workflow, which resolves the vendored schemas from the network and commits their pins.

### Phase 1 reader checks

Run `npm run validate` to exercise these fixtures. The App fixtures in
[formats.test.ts](test/formats.test.ts) cover the name, description, icon and
store links. No Phase 1 screen reads App.

| Display | Fields and fixtures |
| --- | --- |
| Business directory and detail | [Place](test/formats.test.ts) keeps the written address, weekly hours, ordered photos, photo credits, `iriaiProtoTypes` and `iriaiProtoTags`. |
| Feed and long announcements | [Post reader](test/post.test.ts) reads Bluesky text and embeds and native Post text and inline media. [Media fixtures](test/formats.test.ts) check order and preserve credits in the source. |
| Calendar and flyers | [Community event](test/formats.test.ts) carries the flyer and its credits in `media`. |
| English and Spanish views | [Event and native Post](test/formats.test.ts) preserve `iriaiProtoTranslations`. Bluesky posts keep their original text. |
| Map and area searches | [Location fixtures](test/location-association.test.ts) check matching subjects, visibility and bounds. [Edit fixtures](test/formats.test.ts) keep the point across changes to the item. |

## Try it

Run `npm run verify-try-it` to build [the example](examples/try-it) with the
local schemas and print a synthetic event and its Location. No live records
are needed.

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

The **Publish seed events** workflow requires a GitHub environment named
`steward`. Restrict it to `main`, require Daniel's approval and store the
`iriai-seeding` app password for events.iriai.app there as
`STEWARD_APP_PASSWORD`. The publish job stops without a recorded approval.

`buildSeedRecords` prepares a community event and a same-key Location.
The event may show a written address. Its map point comes from Location.
The seed script refuses to convert published pairs with distinct keys.
The historical [seed list](seeds/japantown-2026-10.json) remains unchanged.

## Reading posts

`readPosts` reads Bluesky posts (`app.bsky.feed.post`) and Iriai posts (`app.iriai.proto.post`) into one view: text, annotations, media and places. It never fetches or writes. The caller says who may see each record, and a record without that is left out.

```ts
import { readPosts } from '@iriai/proto'

const owner = 'did:example:cafe'
const uri = `at://${owner}/app.iriai.proto.post/3m9k2p7ysb22c`
const { posts, empty } = readPosts({
  posts: [{ uri, cid: postCid, owner, visible: true,
    value: { $type: 'app.iriai.proto.post', text: 'Soup is back', createdAt: '2026-12-22T20:00:00Z' } }],
  locations: [], // in the form queryPostLocations takes
  unavailable: [], // CIDs of files known to be gone
})
posts[0].text // 'Soup is back'
empty // how many posts were left out because they have neither text nor media
```

- `value` is the record as JSON. It is returned unchanged in `source.value`, where captions, link cards, quoted posts, labels and everything else the view does not show stay.
- Posts come newest first. `account`, `bounds` and `history` work as in `queryPostLocations`.
- A record that fails its schema is left out whole, and so is one with a file of the wrong type or a date that is no instant, such as a leap second. When two inputs have the same `uri`, only the last one counts. An annotation with a wrong range is left out alone. An annotation of kind `unknown` is passed on and must not be rendered.
- A file that is not in `unavailable` is shown, but nothing checked that it can be fetched. A size limit in a schema is not checked.
- Reading a public post gives no right to publish it again.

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
