import { config, eventSidecarNsid } from './contracts.js'
import { parseRecordAddress, recordCollection } from './location-association.js'

/** Classification comes from the adapter, never from a record's own type claim. */
export type CleanupRecord = { uri: string; write: string } & (
  | { kind: 'core' | 'unrelated' | 'uncertain' }
  | { kind: 'facet' | 'location'; subject: string }
  | { kind: 'legacy'; eventUri: string }
  | { kind: 'link'; endpoints: readonly [string, string] }
)

export interface CleanupRepository {
  readonly repo: string
  /** All pages and collections at one verified revision, including denied matches. */
  scan(): Promise<{ revision: string; complete: boolean; records: readonly CleanupRecord[] }>
  canDelete(collection: string): boolean
  /** Atomically recheck grants, repository revision and individual write identities. */
  deleteAt(revision: string, records: readonly Pick<CleanupRecord, 'uri' | 'write'>[]): Promise<'deleted' | 'conflict'>
}

export interface CleanupResult {
  complete: boolean
  passes: number
  remaining: string[]
  deniedCollections: string[]
  uncertain: string[]
  reason?: 'changed-target' | 'uncertain' | 'denied' | 'conflict' | 'limit'
}

function references(record: CleanupRecord, target: string, repo: string): boolean | undefined {
  switch (record.kind) {
    case 'unrelated':
    case 'core': return false
    case 'uncertain': return undefined
    case 'legacy':
      if (recordCollection(record.uri, repo) !== eventSidecarNsid ||
          recordCollection(record.eventUri, repo) !== config.communityEventCollection) return undefined
      return record.eventUri === target
    case 'link':
      if (!Array.isArray(record.endpoints) || record.endpoints.length !== 2 ||
          !parseRecordAddress(record.endpoints[0]) || !parseRecordAddress(record.endpoints[1])) return undefined
      return record.endpoints.includes(target)
    case 'facet':
    case 'location':
      return parseRecordAddress(record.subject) ? record.subject === target : undefined
  }
}

/** The expected write identifies an occurrence, even on identical recreation. */
export async function cleanupSidecars(repository: CleanupRepository, target: { uri: string; write: string }): Promise<CleanupResult> {
  const { repo } = repository
  const { uri, write } = target
  const result: CleanupResult = { complete: false, passes: 0, remaining: [], deniedCollections: [], uncertain: [] }
  if (!recordCollection(uri, repo) || !write?.trim()) return { ...result, reason: 'uncertain', uncertain: [uri] }

  let absent = false
  // At most three delete attempts. The final look can only verify the result.
  while (true) {
    try {
      const scan = await repository.scan()
      if (scan.complete !== true || !scan.revision?.trim() || repository.repo !== repo)
        return { ...result, reason: 'uncertain' }

      const seen = new Set<string>()
      const denied = new Set<string>()
      const batch: Pick<CleanupRecord, 'uri' | 'write'>[] = []
      result.remaining = []
      result.uncertain = []
      for (const record of scan.records) {
        const collection = recordCollection(record.uri, repo)
        if (!collection || seen.has(record.uri)) return { ...result, reason: 'uncertain', uncertain: [record.uri] }
        seen.add(record.uri)
        if (record.uri === uri && (absent || record.kind !== 'core' || record.write !== write))
          return { ...result, reason: 'changed-target', remaining: [uri] }

        const match = record.uri === uri || references(record, uri, repo)
        if (match === false) continue
        if (!match || !record.write?.trim()) {
          result.uncertain.push(record.uri)
          continue
        }
        result.remaining.push(record.uri)
        if (repository.canDelete(collection) === true) batch.push({ uri: record.uri, write: record.write })
        else denied.add(collection)
      }
      absent ||= !seen.has(uri)
      result.deniedCollections = [...denied]
      if (!batch.length) {
        if (result.uncertain.length) return { ...result, reason: 'uncertain' }
        if (denied.size) return { ...result, reason: 'denied' }
        return { ...result, complete: true }
      }
      if (result.passes === 3) return { ...result, reason: 'limit' }
      result.passes++
      const status = await repository.deleteAt(scan.revision, batch)
      if (status === 'conflict') {
        if (result.passes === 3) return { ...result, reason: 'conflict' }
        continue
      }
      if (status !== 'deleted') return { ...result, reason: 'uncertain' }
      absent ||= batch.some(record => record.uri === uri)
    } catch {
      return { ...result, reason: 'uncertain' }
    }
  }
}
