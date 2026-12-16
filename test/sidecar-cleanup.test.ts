import assert from 'node:assert/strict'
import { it } from 'node:test'
import { cleanupSidecars, config, eventSidecarNsid, type CleanupRecord, type CleanupRepository } from '../src/index.js'

const repo = 'did:example:cafe'
const uri = (collection: string, key = 'k') => `at://${repo}/${collection}/${key}`
const core = (collection: string): CleanupRecord => ({ uri: uri(collection), write: 'original', kind: 'core' })
const place = core('example.test.place')
const other = core('example.test.video')
const facet = 'example.unknown.facet'
const point = (subject: string, key: string): CleanupRecord =>
  ({ kind: 'location', subject, uri: uri('example.test.location', key), write: 'one' })

class Repository implements CleanupRepository {
  repo = repo
  revision = 0
  records = new Map<string, CleanupRecord>()
  denied = new Set<string>()
  complete = true
  beforeDelete = () => {}
  afterDelete = () => {}

  constructor(...records: CleanupRecord[]) {
    for (const record of records) this.put(record)
  }

  put(record: CleanupRecord) {
    this.records.set(record.uri, record)
    this.revision++
  }

  async scan() {
    return { revision: String(this.revision), complete: this.complete, records: [...this.records.values()] }
  }

  canDelete(collection: string) {
    return !this.denied.has(collection)
  }

  async deleteAt(revision: string, batch: readonly Pick<CleanupRecord, 'uri' | 'write'>[]) {
    this.beforeDelete()
    if (revision !== String(this.revision) || batch.some(record =>
      this.records.get(record.uri)?.write !== record.write || !this.canDelete(record.uri.split('/')[3])))
      return 'conflict' as const
    for (const record of batch) this.records.delete(record.uri)
    this.revision++
    this.afterDelete()
    return 'deleted' as const
  }
}

for (const collection of ['example.test.post', 'app.bsky.feed.post']) {
  const post = core(collection)
  for (const denied of [false, true]) {
    it(`cleans ${collection} by full address with facet grant = ${!denied}`, async () => {
      const keep = [place, other, point(place.uri, 'l2'), point(other.uri, 'shared'),
        { kind: 'facet', uri: uri(facet), subject: place.uri, write: 'one' } as const]
      const extra = { kind: 'facet', subject: post.uri, uri: uri(facet, 'independent'), write: 'one' } as const
      const repository = new Repository(...keep, post, extra, point(post.uri, 'l1'), point(post.uri, 'l3'),
        { kind: 'link', endpoints: [post.uri, other.uri], uri: uri('example.test.link', 'a'), write: 'one' },
        { kind: 'link', endpoints: [other.uri, post.uri], uri: uri('example.test.link', 'b'), write: 'two' })
      if (denied) repository.denied.add(facet)
      const result = await cleanupSidecars(repository, post)
      assert.equal(result.complete, !denied)
      assert.deepEqual(result.deniedCollections, denied ? [facet] : [])
      assert.deepEqual(result.remaining, denied ? [extra.uri] : [])
      assert.deepEqual([...repository.records.values()], denied ? [...keep, extra] : keep)
      repository.denied.clear()
      assert.equal((await cleanupSidecars(repository, post)).complete, true)
      assert.deepEqual([...repository.records.values()], keep)
    })
  }
}

const post = core('example.test.post')
const tag = point(post.uri, 'l1')

it('keeps foreign references and removes only links with an exact target endpoint', async () => {
  const foreign = 'at://did:example:other/example.test.post/k'
  const keep: CleanupRecord[] = [
    point(foreign, 'foreign'),
    { kind: 'facet', uri: uri(facet), subject: foreign, write: 'one' },
    { kind: 'link', uri: uri('example.test.link', 'a'), write: 'one',
      endpoints: [foreign, 'at://did:example:third/example.test.post/k'] },
  ]
  const repository = new Repository(...keep, post,
    { kind: 'link', uri: uri('example.test.link', 'b'), write: 'one', endpoints: [post.uri, foreign] },
    { kind: 'link', uri: uri('example.test.link', 'c'), write: 'one', endpoints: [foreign, post.uri] })
  assert.equal((await cleanupSidecars(repository, post)).complete, true)
  assert.deepEqual([...repository.records.values()], keep)
})

it('withholds a matching link when its other endpoint lacks a DID authority', async () => {
  const link: CleanupRecord = { kind: 'link', uri: uri('example.test.link'), write: 'one',
    endpoints: [post.uri, 'at://other.example/example.test.post/k'] }
  const repository = new Repository(post, link)
  const result = await cleanupSidecars(repository, post)
  assert.equal(result.reason, 'uncertain')
  assert.deepEqual(result.uncertain, [link.uri])
  assert.deepEqual([...repository.records.values()], [link])
})

it('removes all matching legacy sidecars including orphans on retry', async () => {
  const event = core(config.communityEventCollection)
  const repository = new Repository(...['a', 'b'].map(key => ({
    uri: uri(eventSidecarNsid, key), kind: 'legacy' as const, eventUri: event.uri, write: key,
  })))
  assert.equal((await cleanupSidecars(repository, event)).complete, true)
  assert.equal(repository.records.size, 0)
  assert.equal((await cleanupSidecars(repository, event)).passes, 0)
})

it('rechecks a moved reference after a conflict and removes a late arrival', async () => {
  const repository = new Repository(post, tag)
  const moved = point(place.uri, 'l1')
  repository.beforeDelete = () => {
    repository.beforeDelete = () => {}
    repository.put(moved)
  }
  repository.afterDelete = () => {
    repository.afterDelete = () => {}
    repository.put(point(post.uri, 'late'))
  }
  const result = await cleanupSidecars(repository, post)
  assert.ok(result.complete)
  assert.equal(result.passes, 3)
  assert.deepEqual([...repository.records.values()], [moved])
})

for (const timing of ['beforeDelete', 'afterDelete'] as const) {
  it(`protects replacement and new tags on change at ${timing}`, async () => {
    const repository = new Repository(post, tag)
    repository[timing] = () => {
      repository.put({ ...post, write: 'recreated' })
      repository.put(tag)
    }
    assert.equal((await cleanupSidecars(repository, post)).reason, 'changed-target')
    assert.equal((await cleanupSidecars(repository, post)).complete, false)
    assert.equal(repository.records.size, 2)
  })
}

it('bounds conflicts and persistent concurrent additions', async () => {
  for (const conflict of [true, false]) {
    const repository = new Repository(post)
    repository[conflict ? 'beforeDelete' : 'afterDelete'] = () => repository.put(tag)
    const result = await cleanupSidecars(repository, post)
    assert.equal(result.passes, 3)
    assert.equal(result.reason, conflict ? 'conflict' : 'limit')
    assert.equal(result.complete, false)
  }
})

it('fails closed on foreign ownership, partial scans, failed checks and uncertain references', async () => {
  const repository = new Repository(post, tag)
  repository.complete = false
  assert.equal((await cleanupSidecars(repository, post)).reason, 'uncertain')
  repository.complete = true
  assert.equal((await cleanupSidecars(repository, { ...post, uri: post.uri + '?a' })).passes, 0)
  repository.repo = 'did:example:foreign'
  assert.equal((await cleanupSidecars(repository, post)).passes, 0)
  repository.repo = repo
  assert.equal(repository.records.size, 2)
  repository.put(point(post.uri + '/extra', 'bad'))
  const result = await cleanupSidecars(repository, post)
  assert.equal(result.reason, 'uncertain')
  assert.deepEqual(result.uncertain, [uri('example.test.location', 'bad')])
  repository.scan = async () => { throw new Error('unavailable') }
  assert.equal((await cleanupSidecars(repository, post)).complete, false)
})

it('never reports completion from the delete response when the final scan fails', async () => {
  const repository = new Repository(post, tag)
  repository.afterDelete = () => { repository.complete = false }
  const result = await cleanupSidecars(repository, post)
  assert.equal(result.complete, false)
  assert.equal(result.reason, 'uncertain')
  assert.equal(repository.records.size, 0)
})

it('preserves a denied target and reports its exact collection', async () => {
  const repository = new Repository(post, tag)
  repository.denied.add('example.test.post')
  const result = await cleanupSidecars(repository, post)
  assert.equal(result.reason, 'denied')
  assert.deepEqual(result.deniedCollections, ['example.test.post'])
  assert.deepEqual([...repository.records.values()], [post])
})
