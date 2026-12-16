import { isValidDid, isValidRecordKey, NSID } from '@atproto/syntax'
import { GEO, resolveLocation } from './location.js'

/** Shared exact DID record address check. No normalization or handle lookup. */
export function parseRecordAddress(uri: string): { repo: string; collection: string } | undefined {
  if (typeof uri !== 'string') return
  const parts = uri.split('/')
  if (parts.length !== 5 || parts[0] !== 'at:' || parts[1] !== '' ||
      !isValidDid(parts[2]) || !isValidRecordKey(parts[4])) return
  try {
    NSID.parse(parts[3])
    return { repo: parts[2], collection: parts[3] }
  } catch {
    return
  }
}

export function recordCollection(uri: string, repo: string): string | undefined {
  const address = parseRecordAddress(uri)
  if (address && address.repo === repo) return address.collection
}

/** Stable, comparable positions in verified repository order, never arrival times. */
export interface LocationEvidence {
  uri: string
  order: number
  kind: 'delete' | 'create' | 'text' | 'non-text' | 'mixed' | 'update'
}

interface History {
  deleted?: number
  created?: number
  edited?: number
  written?: number
}
export type LocationHistory = ReadonlyMap<string, Readonly<History>>

function ordered(order: number | undefined): order is number {
  return typeof order === 'number' && Number.isSafeInteger(order) && order >= 0
}

/** Merge verified facts independently so late evidence survives a newer text write. */
export function applyLocationEvidence(previous: LocationHistory, facts: readonly LocationEvidence[]): LocationHistory {
  const next = new Map(previous)
  for (const { uri, order, kind } of facts) {
    if (!ordered(order)) throw new RangeError('Expected verified repository order')
    const entry = { ...next.get(uri) }
    if (kind === 'delete') entry.deleted = Math.max(entry.deleted ?? -1, order)
    else {
      entry.written = Math.max(entry.written ?? -1, order)
      if (kind === 'create') entry.created = Math.max(entry.created ?? -1, order)
      if (kind === 'non-text' || kind === 'mixed') entry.edited = Math.max(entry.edited ?? -1, order)
    }
    next.set(uri, entry)
  }
  return next
}

interface CurrentRecord {
  uri: string
  owner: string
  visible: boolean
  /** Verified latest write, when available. */
  order?: number
}

export interface LocationSubject extends CurrentRecord {
  valid: boolean
  /** Verified collection mapping at the query revision. */
  mapping: { collection: string; kind: 'post' | 'other' }
  publishedAt: number
  version?: { cid: string; commit: string; covered: boolean }
}

export interface LocationAssociation extends CurrentRecord {
  authorized: boolean
  subject: string
  location: unknown
  commit?: string
  binding?: { cid: string; commit: string } | { cid: string; sameCommit: true }
}

export interface LocationBounds {
  south: number
  north: number
  west: number
  east: number
}

export interface LocationPoint {
  uri: string
  latitude: number
  longitude: number
}

function current(record: CurrentRecord, history?: History): boolean {
  if (record.order !== undefined && (!ordered(record.order) || record.order < (history?.written ?? -1))) return false
  return history?.deleted === undefined || (record.order ?? history.written ?? -1) > history.deleted
}

function eligible(core: LocationSubject): boolean {
  const collection = recordCollection(core.uri, core.owner)
  return !!collection && core.valid === true && core.visible === true &&
    core.mapping?.collection === collection && (core.mapping.kind === 'post' || core.mapping.kind === 'other')
}

/** Validate one candidate against trusted current subject and association facts. */
export function matchLocation(core: LocationSubject, tag: LocationAssociation, history?: LocationHistory): LocationPoint | undefined {
  const subject = history?.get(core.uri)
  const association = history?.get(tag.uri)
  if (!eligible(core) || !current(core, subject) || !current(tag, association) || tag.authorized !== true ||
      tag.visible !== true || tag.owner !== core.owner || tag.subject !== core.uri ||
      tag.uri === core.uri || !recordCollection(tag.uri, core.owner)) return

  const written = tag.order ?? association?.written
  if (core.mapping.kind === 'post') {
    if (subject?.deleted !== undefined) {
      const created = subject.created
      if (!ordered(created) || created <= subject.deleted || !ordered(written) || written < created) return
    }
    if (subject?.edited !== undefined && (!ordered(written) || written < subject.edited)) return
  } else {
    const { version } = core
    const { binding } = tag
    if (version?.covered !== true || !version.cid || !version.commit || !binding || binding.cid !== version.cid ||
        !ordered(core.order) || !ordered(written)) return
    if ('sameCommit' in binding) {
      if (binding.sameCommit !== true || tag.commit !== version.commit || written !== core.order) return
    } else if (binding.commit !== version.commit || written <= core.order) return
  }

  // resolveLocation checks the coordinates and optional altitude. The remaining
  // optional geo field is the display name.
  const geo = tag.location as { $type?: unknown; name?: unknown } | null
  if (geo?.$type !== GEO || (geo.name !== undefined && typeof geo.name !== 'string')) return
  const point = resolveLocation(geo)
  if (point.status !== 'resolved') return
  return { uri: tag.uri, latitude: point.latitude, longitude: point.longitude }
}

function inside({ latitude, longitude }: LocationPoint, { south, north, west, east }: LocationBounds): boolean {
  return latitude >= south && latitude <= north && (west <= east
    ? longitude >= west && longitude <= east
    : longitude >= west || longitude <= east)
}

/** Feed the resulting originals into the caller's existing grouping and paging. */
export function queryPostLocations(
  cores: readonly LocationSubject[],
  tags: readonly LocationAssociation[],
  options: { account?: string; bounds?: LocationBounds; history?: LocationHistory } = {},
): { uri: string; points: LocationPoint[] }[] {
  const { account, bounds, history } = options
  const posts = new Map<string, LocationSubject>()
  for (const core of cores) {
    // A verified snapshot can establish ordinary visibility without a recreation order.
    if (core.mapping?.kind === 'post' && eligible(core) &&
        (core.order === undefined || current(core, history?.get(core.uri))) &&
        (account === undefined || core.owner === account)) posts.set(core.uri, core)
  }
  const matches = new Map<string, Map<string, LocationPoint>>()
  for (const tag of tags) {
    const post = posts.get(tag.subject)
    if (!post) continue
    const point = matchLocation(post, tag, history)
    if (!point || (bounds && !inside(point, bounds))) continue
    const points = matches.get(post.uri) ?? new Map<string, LocationPoint>()
    points.set(point.uri, point)
    matches.set(post.uri, points)
  }
  return [...posts.values()]
    .filter(post => !bounds || matches.has(post.uri))
    .sort((a, b) => b.publishedAt - a.publishedAt || Buffer.compare(Buffer.from(a.uri), Buffer.from(b.uri)))
    .map(({ uri }) => ({ uri, points: [...(matches.get(uri)?.values() ?? [])] }))
}
