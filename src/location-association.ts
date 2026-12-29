import { resolveLocation } from './location.js'
import { current, eligible, matchFacet, type LocationAssociation, type LocationHistory, type LocationSubject } from './facets.js'

export { applyLocationEvidence, parseRecordAddress, recordCollection,
  type LocationAssociation, type LocationEvidence, type LocationHistory, type LocationSubject } from './facets.js'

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

export function matchLocation(core: LocationSubject, tag: LocationAssociation, history?: LocationHistory): LocationPoint | undefined {
  if (!matchFacet(core, tag, history) || tag.location === undefined) return
  const point = resolveLocation(tag.location)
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
  for (const core of new Map(cores.map(core => [core.uri, core])).values()) {
    // A verified snapshot can establish ordinary visibility without a recreation order.
    if (core.mapping?.kind === 'post' && eligible(core) &&
        (core.order === undefined || current(core, history?.get(core.uri))) &&
        (account === undefined || core.owner === account)) posts.set(core.uri, core)
  }
  const matches = new Map<string, LocationPoint[]>()
  for (const tag of new Map(tags.map(tag => [tag.uri, tag])).values()) {
    const post = posts.get(tag.subject)
    if (!post) continue
    const point = matchLocation(post, tag, history)
    if (point && (!bounds || inside(point, bounds))) matches.set(post.uri, [point])
  }
  return [...posts.values()]
    .filter(post => !bounds || matches.has(post.uri))
    .sort((a, b) => b.publishedAt - a.publishedAt || Buffer.compare(Buffer.from(a.uri), Buffer.from(b.uri)))
    .map(({ uri }) => ({ uri, points: matches.get(uri) ?? [] }))
}
