import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BlobRef, Lexicons, jsonToLex, type LexiconDoc } from '@atproto/lexicon'
import { config, lexicons, packageRoot } from './contracts.js'
import {
  parseRecordAddress, queryPostLocations,
  type LocationAssociation, type LocationBounds, type LocationHistory, type LocationPoint, type LocationSubject,
} from './location-association.js'

/** One current record as the caller read it. A missing field leaves the record out. */
export interface SourceRecord {
  /** The original record as JSON. */
  value: unknown
  uri: string
  cid: string
  /** DID of the repository the record was read from. */
  owner: string
  /** Counts only when true. Never taken from the record. */
  visible: boolean
}

export interface PostRecord extends SourceRecord {
  /** Verified latest write, when available. */
  order?: number
}

export interface MediaRecord extends SourceRecord {
  /** Counts only when true. Never taken from the record. */
  authorized: boolean
}

export interface PostAnnotation {
  /** UTF-8 byte offsets into the text, the end exclusive. */
  byteStart: number
  byteEnd: number
  features: PostFeature[]
}

export type PostFeature =
  | { kind: 'link'; uri: string }
  | { kind: 'mention'; did: string }
  | { kind: 'tag'; tag: string }
  /** A kind this reader does not know, passed on as it is. Do not render it. */
  | { kind: 'unknown'; value: unknown }

export interface MediaFile {
  cid: string
  mimeType: string
  /** Bytes. Missing on the oldest Bluesky blobs. */
  size?: number
  /** The address of a file kept outside the repository. */
  uri?: string
}

export interface PostMedia {
  kind: 'image' | 'video'
  file: MediaFile
  poster?: MediaFile
  alt?: string
  aspectRatio?: { width: number; height: number }
  role?: string
  credit?: { name?: string; uri?: string }
  /** The record the item came from. */
  source: { uri: string; cid: string }
}

export interface StrongRef {
  uri: string
  cid: string
}

export interface PostView {
  uri: string
  cid: string
  owner: string
  collection: string
  /** Exactly as written, empty when the source has none. */
  text: string
  langs: string[]
  /** The publication time as a UTC instant. */
  createdAt: string
  annotations: PostAnnotation[]
  reply?: { root: StrongRef; parent: StrongRef }
  about: { uri: string }[]
  links: { uri: string; name?: string }[]
  media: PostMedia[]
  places: LocationPoint[]
  /** The original and the Media records that were joined to it, unchanged. */
  source: { value: unknown; media: { uri: string; cid: string; value: unknown }[] }
}

export interface PostQuery {
  posts: readonly PostRecord[]
  media?: readonly MediaRecord[]
  /** In the form `queryPostLocations` takes. */
  locations?: readonly LocationAssociation[]
  /** From `applyLocationEvidence`. */
  history?: LocationHistory
  /** CIDs, as text, of files known to be gone. */
  unavailable?: Iterable<string>
  account?: string
  bounds?: LocationBounds
}

export interface PostResult {
  /** Newest first, then by URI. */
  posts: PostView[]
  /** Posts left out only because they have neither text nor usable media. Bounds do not change it. */
  empty: number
}

type Json = Record<string, any>
/** `posters` in order of preference. The first that is not known to be gone is shown. */
type Item = Omit<PostMedia, 'source' | 'poster'> & { posters?: MediaFile[] }
type Content = Pick<PostView, 'text' | 'langs' | 'annotations' | 'reply' | 'about' | 'links'> & { media: Item[] }

const BLUESKY_POST = 'app.bsky.feed.post'
const POST = `${config.namespace}.post`
const MEDIA = `${config.namespace}.media`

// The two draft formats. They are checked against here and exported nowhere.
const drafts = new Lexicons(['post', 'media'].map((name): LexiconDoc =>
  JSON.parse(readFileSync(join(packageRoot, 'drafts', `${name}.json`), 'utf8').replaceAll('{ns}', config.namespace))))

const POSTS = new Map<string, { schemas: Lexicons; decode: (record: Json, value: Json) => Content }>([
  [BLUESKY_POST, { schemas: lexicons, decode: blueskyPost }],
  [POST, { schemas: drafts, decode: nativePost }],
])

/**
 * Reads Bluesky posts and draft Iriai posts into one view. The caller says who
 * may see each record. Nothing is fetched, written or changed.
 */
export function readPosts(query: PostQuery): PostResult {
  const { posts, media = [], locations = [], history, account, bounds } = query
  const unavailable = new Set(query.unavailable)

  const facets = latest(media).flatMap((record) => {
    const read = record?.authorized === true ? readRecord(record, (collection) => (collection === MEDIA ? drafts : undefined)) : undefined
    if (!read) return []
    const items = attempt(() => read.record.items.flatMap(mediaItem) as Item[])
    return items ? [{ ...read, subject: read.record.subject as string, items }] : []
  }).sort((a, b) => compareBytes(a.uri, b.uri))

  const shown = new Map<string, { view: PostView; core: LocationSubject }>()
  const empty = new Map<string, LocationSubject>()
  for (const input of latest(posts)) {
    const read = readRecord(input, (collection) => POSTS.get(collection)?.schemas)
    const content = read && attempt(() => POSTS.get(read.collection)!.decode(read.record, read.value as Json))
    // The schema accepts some dates that are no instant here, such as a leap second.
    const publishedAt = Date.parse(read?.record.createdAt)
    if (!read || !content || Number.isNaN(publishedAt)) continue
    const { uri, cid, owner, collection, value } = read
    const joined = facets.filter((facet) => facet.owner === owner && facet.subject === uri)
    const items = [{ uri, cid, items: content.media }, ...joined].flatMap((from) =>
      from.items.flatMap((item) => available(item, unavailable)).map((item) => ({ ...item, source: { uri: from.uri, cid: from.cid } })))
    const core: LocationSubject = {
      uri, owner, visible: true, valid: true, mapping: { collection, kind: 'post' }, publishedAt,
      ...(input.order !== undefined && { order: input.order }),
    }
    if (!content.text.trim() && !items.length) {
      empty.set(uri, core)
      continue
    }
    const view: PostView = {
      uri, cid, owner, collection, ...content, createdAt: new Date(publishedAt).toISOString(), media: items, places: [],
      source: { value, media: joined.map((facet) => ({ uri: facet.uri, cid: facet.cid, value: facet.value })) },
    }
    shown.set(uri, { view, core })
  }

  const cores = [...shown.values()].map(({ core }) => core)
  return {
    posts: queryPostLocations(cores, locations, { account, bounds, history })
      .map(({ uri, points }) => ({ ...shown.get(uri)!.view, places: points })),
    empty: queryPostLocations([...empty.values()], [], { account, history }).length,
  }
}

/** One current input per URI: the last one wins, also when it is hidden or broken, so an older one never shows instead. */
function latest<T extends SourceRecord>(records: readonly T[]): T[] {
  return [...new Map(records.map((record) => [record?.uri, record])).values()]
}

/** Checks one input: complete, visible, at its own address, and valid in the schema of its collection. */
function readRecord(input: SourceRecord | undefined, schemasFor: (collection: string) => Lexicons | undefined) {
  if (input?.visible !== true) return
  const { uri, cid, owner, value } = input
  const address = parseRecordAddress(uri)
  if (!address || address.repo !== owner) return
  const { collection } = address
  const schemas = schemasFor(collection)
  if (!schemas || !lexicons.validate('com.atproto.repo.strongRef', { uri, cid }).success) return
  const record = attempt(() => {
    // The schema check wants decoded blobs. It works on a copy.
    const copy = jsonToLex(value as Parameters<typeof jsonToLex>[0]) as Json
    schemas.assertValidRecord(collection, copy)
    return copy
  })
  if (record) return { uri, cid, owner, collection, value, record }
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return
  }
}

function blueskyPost(record: Json, value: Json): Content {
  return {
    text: record.text,
    langs: record.langs ?? [],
    annotations: annotations(record.text, record.facets ?? [], value.facets),
    ...(record.reply && { reply: { root: strongRef(record.reply.root), parent: strongRef(record.reply.parent) } }),
    about: [],
    links: [],
    media: blueskyMedia(record.embed),
  }
}

function nativePost(record: Json): Content {
  return {
    text: record.text ?? '',
    langs: record.langs ?? [],
    annotations: [],
    about: (record.about ?? []).map(({ uri }: Json) => ({ uri })),
    links: (record.uris ?? []).map((link: Json) => pick(link, ['uri', 'name'])),
    media: [],
  }
}

function strongRef({ uri, cid }: Json): StrongRef {
  return { uri, cid }
}

/** `originals` are the same facets before their blobs and links were decoded. */
function annotations(text: string, facets: Json[], originals: Json[]): PostAnnotation[] {
  const bytes = Buffer.from(text)
  // A position inside a character points at a UTF-8 continuation byte.
  const whole = (at: number) => at === bytes.length || (bytes[at] & 0xc0) !== 0x80
  return facets.flatMap(({ index: { byteStart, byteEnd }, features }, i) =>
    byteStart < byteEnd && byteEnd <= bytes.length && whole(byteStart) && whole(byteEnd)
      ? [{ byteStart, byteEnd, features: features.map((value: Json, j: number) => feature(value, originals[i].features[j])) }]
      : [])
}

function feature(value: Json, original: unknown): PostFeature {
  switch (value.$type) {
    case 'app.bsky.richtext.facet#link': return { kind: 'link', uri: value.uri }
    case 'app.bsky.richtext.facet#mention': return { kind: 'mention', did: value.did }
    case 'app.bsky.richtext.facet#tag': return { kind: 'tag', tag: value.tag }
    default: return { kind: 'unknown', value: original }
  }
}

// Each kind is read by the fields its own schema has. The schema check passes over any other field unchecked.

function blueskyMedia(embed: Json | undefined): Item[] {
  if (embed && isKind(embed, 'app.bsky.embed.recordWithMedia')) {
    // Only the kinds this holds were checked, and it does not hold itself.
    const { media } = embed
    return isKind(media, 'app.bsky.embed.recordWithMedia') ? [] : blueskyMedia(media)
  }
  if (!embed) return []
  if (isKind(embed, 'app.bsky.embed.images')) return embed.images.map(blueskyImage)
  if (isKind(embed, 'app.bsky.embed.gallery'))
    return embed.items.filter((item: Json) => item.$type === 'app.bsky.embed.gallery#image').map(blueskyImage)
  if (isKind(embed, 'app.bsky.embed.video')) return [{ kind: 'video', file: blobFile(embed.video, 'video/mp4'), ...shape(embed) }]
  return []
}

/** The schema check also accepts a main definition named in full. */
function isKind({ $type }: Json, nsid: string): boolean {
  return $type === nsid || $type === `${nsid}#main`
}

function blueskyImage(item: Json): Item {
  return { kind: 'image', file: blobFile(item.image, 'image/*'), ...shape(item) }
}

/** One item of a draft Media record, or none for a kind this reader does not know. */
function mediaItem(item: Json): Item[] {
  switch (item.$type) {
    case `${MEDIA}#image`:
      return [{ kind: 'image', file: blobFile(item.image, 'image/*'), ...shape(item), ...role(item), ...credit(item) }]
    case `${MEDIA}#video`:
      return [{ kind: 'video', file: blobFile(item.video, 'video/*'), posters: posterBlob(item), ...shape(item), ...credit(item) }]
    case `${MEDIA}#externalImage`:
      return [{ kind: 'image', file: externalFile(item, 'image/*'), ...shape(item), ...role(item), ...credit(item) }]
    case `${MEDIA}#externalVideo`:
      return [{
        kind: 'video', file: externalFile(item, 'video/*'),
        posters: [...posterBlob(item), ...(item.externalPoster ? [externalFile(item.externalPoster, 'image/*')] : [])],
        ...shape(item), ...credit(item),
      }]
    default: return []
  }
}

function posterBlob(item: Json): MediaFile[] {
  return item.poster ? [blobFile(item.poster, 'image/*')] : []
}

function shape(item: Json): Partial<Item> {
  return { ...pick(item, ['alt']), ...(item.aspectRatio && { aspectRatio: pick(item.aspectRatio, ['width', 'height']) }) }
}

function role(item: Json): Partial<Item> {
  return pick(item, ['role'])
}

function credit(item: Json): Partial<Item> {
  return item.credit ? { credit: pick(item.credit, ['name', 'uri']) } : {}
}

function blobFile(blob: BlobRef, accept: string): MediaFile {
  checkType(blob.mimeType, accept)
  // The oldest blobs give no size, which the library reads as -1.
  return { cid: blob.ref.toString(), mimeType: blob.mimeType, ...(blob.size >= 0 && { size: blob.size }) }
}

function externalFile(item: Json, accept: string): MediaFile {
  checkType(item.mimeType, accept)
  return pick(item, ['cid', 'mimeType', 'size', 'uri'])
}

/** The schema check does not look at a blob's `accept`, and a file kept elsewhere has none. */
function checkType(mimeType: string, accept: string): void {
  const fits = accept.endsWith('/*') ? mimeType.startsWith(accept.slice(0, -1)) : mimeType === accept
  if (!fits) throw new Error(`expected ${accept}, got ${mimeType}`)
}

function pick<T>(from: Json, keys: string[]): T {
  return Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]])) as T
}

/** Drops an item whose file is known to be gone, and only the poster when that is gone. */
function available({ posters = [], ...item }: Item, unavailable: Set<string>): Omit<PostMedia, 'source'>[] {
  if (unavailable.has(item.file.cid)) return []
  const poster = posters.find(({ cid }) => !unavailable.has(cid))
  return [{ ...item, ...(poster && { poster }) }]
}

function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}
