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
type Item = Omit<PostMedia, 'source'>
type Content = Pick<PostView, 'text' | 'langs' | 'annotations' | 'reply' | 'about' | 'links'> & { media: Item[] }

const BLUESKY_POST = 'app.bsky.feed.post'
const POST = `${config.namespace}.post`
const MEDIA = `${config.namespace}.media`

// The two draft formats. They are checked against here and exported nowhere.
const drafts = new Lexicons(['post', 'media'].map((name): LexiconDoc =>
  JSON.parse(readFileSync(join(packageRoot, 'drafts', `${name}.json`), 'utf8').replaceAll('{ns}', config.namespace))))

const POSTS = new Map<string, { schemas: Lexicons; decode: (record: Json) => Content }>([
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

  const facets = media.flatMap((record) => {
    const read = record?.authorized === true ? readRecord(record, (collection) => (collection === MEDIA ? drafts : undefined)) : undefined
    if (!read) return []
    const items = attempt(() => read.record.items.flatMap(mediaItem) as Item[])
    return items ? [{ ...read, subject: read.record.subject as string, items }] : []
  }).sort((a, b) => compareBytes(a.uri, b.uri))

  const shown = new Map<string, { view: PostView; core: LocationSubject }>()
  const empty = new Map<string, LocationSubject>()
  for (const input of posts) {
    const read = readRecord(input, (collection) => POSTS.get(collection)?.schemas)
    const content = read && attempt(() => POSTS.get(read.collection)!.decode(read.record))
    if (!read || !content) continue
    const { uri, cid, owner, collection, value } = read
    const joined = facets.filter((facet) => facet.owner === owner && facet.subject === uri)
    const items = [{ uri, cid, items: content.media }, ...joined].flatMap((from) =>
      from.items.flatMap((item) => available(item, unavailable)).map((item) => ({ ...item, source: { uri: from.uri, cid: from.cid } })))
    const publishedAt = Date.parse(read.record.createdAt)
    const core: LocationSubject = {
      uri, owner, visible: true, valid: true, mapping: { collection, kind: 'post' }, publishedAt,
      ...(input.order !== undefined && { order: input.order }),
    }
    // One current value per URI: the last one wins, as in queryPostLocations.
    shown.delete(uri)
    empty.delete(uri)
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

function blueskyPost(record: Json): Content {
  return {
    text: record.text,
    langs: record.langs ?? [],
    annotations: annotations(record.text, record.facets ?? []),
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

function annotations(text: string, facets: Json[]): PostAnnotation[] {
  const bytes = Buffer.from(text)
  // A position inside a character points at a UTF-8 continuation byte.
  const whole = (at: number) => at === bytes.length || (bytes[at] & 0xc0) !== 0x80
  return facets.flatMap(({ index: { byteStart, byteEnd }, features }) =>
    byteStart < byteEnd && byteEnd <= bytes.length && whole(byteStart) && whole(byteEnd)
      ? [{ byteStart, byteEnd, features: features.map(feature) }]
      : [])
}

function feature(value: Json): PostFeature {
  switch (value.$type) {
    case 'app.bsky.richtext.facet#link': return { kind: 'link', uri: value.uri }
    case 'app.bsky.richtext.facet#mention': return { kind: 'mention', did: value.did }
    case 'app.bsky.richtext.facet#tag': return { kind: 'tag', tag: value.tag }
    default: return { kind: 'unknown', value }
  }
}

function blueskyMedia(embed: Json | undefined): Item[] {
  // The schema check also accepts a main definition named in full.
  switch (embed?.$type.replace(/#main$/, '')) {
    case 'app.bsky.embed.images': return embed!.images.map(blobImage)
    case 'app.bsky.embed.gallery':
      return embed!.items.filter((item: Json) => item.$type === 'app.bsky.embed.gallery#image').map(blobImage)
    case 'app.bsky.embed.video': return [blobVideo(embed!)]
    case 'app.bsky.embed.recordWithMedia': return blueskyMedia(embed!.media)
    default: return []
  }
}

/** One item of a draft Media record, or none for a kind this reader does not know. */
function mediaItem(item: Json): Item[] {
  switch (item.$type) {
    case `${MEDIA}#image`: return [blobImage(item)]
    case `${MEDIA}#video`: return [blobVideo(item)]
    case `${MEDIA}#externalImage`: return [{ kind: 'image', file: externalFile(item), ...details(item) }]
    case `${MEDIA}#externalVideo`: return [{ kind: 'video', file: externalFile(item), ...poster(item), ...details(item) }]
    default: return []
  }
}

function blobImage(item: Json): Item {
  return { kind: 'image', file: blobFile(item.image, 'image/'), ...details(item) }
}

function blobVideo(item: Json): Item {
  return { kind: 'video', file: blobFile(item.video, 'video/'), ...poster(item), ...details(item) }
}

function poster(item: Json): Pick<Item, 'poster'> {
  if (item.poster) return { poster: blobFile(item.poster, 'image/') }
  return item.externalPoster ? { poster: externalFile(item.externalPoster) } : {}
}

function details(item: Json): Partial<Item> {
  return {
    ...pick(item, ['alt', 'role']),
    ...(item.aspectRatio && { aspectRatio: pick(item.aspectRatio, ['width', 'height']) }),
    ...(item.credit && { credit: pick(item.credit, ['name', 'uri']) }),
  }
}

/** The schema's `accept`, which the schema check does not look at, is checked here. */
function blobFile(blob: BlobRef, accept: string): MediaFile {
  if (!blob.mimeType.startsWith(accept)) throw new Error(`expected ${accept}*, got ${blob.mimeType}`)
  // The oldest blobs give no size, which the library reads as -1.
  return { cid: blob.ref.toString(), mimeType: blob.mimeType, ...(blob.size >= 0 && { size: blob.size }) }
}

function externalFile(item: Json): MediaFile {
  return pick(item, ['cid', 'mimeType', 'size', 'uri'])
}

function pick<T>(from: Json, keys: string[]): T {
  return Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]])) as T
}

/** Drops an item whose file is known to be gone, and only the poster when that is gone. */
function available(item: Item, unavailable: Set<string>): Item[] {
  if (unavailable.has(item.file.cid)) return []
  if (!item.poster || !unavailable.has(item.poster.cid)) return [item]
  const { poster: _gone, ...rest } = item
  return [rest]
}

function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}
