import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TID } from '@atproto/common-web'
import { config, locationNsid, lexicons, packageRoot } from './contracts.js'
import { checkLocation } from './location.js'
import { findPlace } from './places.js'
import { isValidDid, isValidTid } from '@atproto/syntax'

export interface Seed {
  id: string
  name: string
  description: string
  /** Local time with its UTC offset; written to the record in UTC. */
  startsAt: string
  endsAt?: string
  /** Id of a place in the named-place list. */
  place: string
  source: string
  sourceName?: string
  /** Attendance mode; in person unless given. */
  mode?: 'inperson' | 'hybrid' | 'virtual'
  /**
   * Record keys of the published pair, recorded once a seed is live. A seed
   * with recorded keys is corrected in place (both records updated in one
   * batch), never published a second time.
   */
  published?: { eventRkey: string; sidecarRkey: string }
}

export interface SeedList {
  description: string
  approved: string
  seeds: Seed[]
}

/** Approved Japantown seed events, written by the steward account (D-26). */
export const japantownSeeds: SeedList = JSON.parse(
  readFileSync(join(packageRoot, 'seeds', 'japantown-2026-10.json'), 'utf8'),
)

export function findSeed(id: string): Seed | undefined {
  return japantownSeeds.seeds.find((s) => s.id === id)
}

export interface SeedRecords {
  eventRkey: string
  sidecarRkey: string
  eventUri: string
  event: Record<string, unknown> & { $type: string }
  sidecar: { $type: string; subject: string; location: object }
}

/** Prepare a community event and its same-key Location for one applyWrites batch. */
export function buildSeedRecords(
  seed: Seed,
  opts: { repo: string; createdAt: string; eventRkey?: string; sidecarRkey?: string },
): SeedRecords {
  const place = findPlace(seed.place)
  if (!place) throw new Error(`${seed.id}: unknown place ${seed.place}`)
  if (!place.coordinatesVerified) throw new Error(`${seed.id}: place ${seed.place} is not verified`)
  if (!seed.source.startsWith('https://')) throw new Error(`${seed.id}: source must be an https URL`)

  const startsAt = toUtc(seed.startsAt, `${seed.id}: startsAt`)
  const endsAt = seed.endsAt ? toUtc(seed.endsAt, `${seed.id}: endsAt`) : undefined
  if (endsAt && endsAt <= startsAt) throw new Error(`${seed.id}: endsAt must be after startsAt`)

  const collection = config.communityEventCollection
  const eventRkey = opts.eventRkey ?? seed.published?.eventRkey ?? TID.nextStr()
  if (!isValidDid(opts.repo)) throw new Error('subject must use the repository DID')
  if (!isValidTid(eventRkey)) throw new Error('event key must be a TID')
  if (seed.published && (seed.published.eventRkey !== eventRkey || seed.published.sidecarRkey !== eventRkey)) {
    throw new Error('Cannot convert a published pair with different keys')
  }
  if (opts.sidecarRkey !== undefined && opts.sidecarRkey !== eventRkey) throw new Error('Location must use the event key')
  const sidecarRkey = eventRkey
  const eventUri = `at://${opts.repo}/${collection}/${eventRkey}`

  const event = {
    $type: collection,
    name: seed.name,
    description: `${seed.description}\n\n${seedLabel(seed)}`,
    createdAt: opts.createdAt,
    startsAt,
    ...(endsAt ? { endsAt } : {}),
    mode: `${collection}#${seed.mode ?? 'inperson'}`,
    status: `${collection}#scheduled`,
    locations: [structuredClone(place.address)],
    uris: [{ uri: seed.source, ...(seed.sourceName ? { name: seed.sourceName } : {}) }],
  }
  lexicons.assertValidRecord(collection, event)

  const sidecar = { $type: locationNsid, subject: eventUri, location: structuredClone(place.location) }
  lexicons.assertValidRecord(locationNsid, sidecar)
  const issues = checkLocation(sidecar.location)
  if (issues.length) throw new Error(issues.join('; '))

  return { eventRkey, sidecarRkey, eventUri, event, sidecar }
}

/** PlaceProto section 9 (decision 6c): seed listings say they were listed by Iriai. */
export function seedLabel(seed: Seed): string {
  return `Listed by Iriai. Source: ${seed.sourceName ?? seed.source}.`
}

function toUtc(value: string, label: string): string {
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Error(`${label} must carry a UTC offset`)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error(`${label} is not a valid date-time`)
  return date.toISOString()
}
