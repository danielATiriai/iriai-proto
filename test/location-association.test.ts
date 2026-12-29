import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  ADDRESS, GEO, config, locationNsid, matchFacet, applyLocationEvidence, matchLocation, queryPostLocations,
  type LocationAssociation, type LocationEvidence, type LocationSubject,
} from '../src/index.js'

const owner = 'did:example:cafe'
function post(collection: string, publishedAt: number): LocationSubject {
  return { uri: `at://${owner}/${collection}/${publishedAt}`, owner, valid: true, visible: true,
    mapping: { collection, kind: 'post' }, publishedAt }
}
const menu = post('example.test.post', 2)
const soup = post('app.bsky.feed.post', 1)
const posts = [soup, menu]
function location(core: LocationSubject, key: string, longitude = '-122'): LocationAssociation {
  return { uri: `at://${owner}/${locationNsid}/${key}`, owner, subject: core.uri,
    visible: true, authorized: true, location: { $type: GEO, latitude: '37', longitude } }
}
const l1 = location(soup, '1')
const l3 = location(menu, '2')
const bounds = { south: 37, north: 38, west: -122, east: -121 }
const fact = ({ uri }: { uri: string }, order: number, kind: LocationEvidence['kind']): LocationEvidence =>
  ({ uri, order, kind })
const rebuild = (facts: LocationEvidence[]) => applyLocationEvidence(new Map(), facts)

it('joins late tags only to their own original, preserving ordinary reads and publication order', () => {
  assert.deepEqual(queryPostLocations([soup], [], { bounds }), [])
  assert.deepEqual(queryPostLocations(posts, [l3, l3], { bounds }).map(p => p.uri), [menu.uri])
  assert.deepEqual(queryPostLocations(posts, [l1, l3], { bounds }).map(p => p.uri), [menu.uri, soup.uri])
  assert.deepEqual(queryPostLocations(posts, [], { account: owner }).map(p => p.uri), [menu.uri, soup.uri])
  assert.deepEqual(queryPostLocations(posts, [l1], { account: 'did:example:other', bounds }), [])
  assert.deepEqual(queryPostLocations([menu, { ...soup, publishedAt: 2 }], []).map(p => p.uri), [soup.uri, menu.uri])
})

for (const collection of [config.communityEventCollection, 'app.bsky.feed.post',
  ...['post', 'place', 'app'].map(kind => `${config.namespace}.${kind}`)]) {
  const core = post(collection, 1)
  if (!collection.endsWith('.post')) core.mapping.kind = 'other'
  const tag = location(core, '1')
  it(`${collection} keeps one point across text, media, schedule and other edits`, () => {
    const expected = { uri: tag.uri, latitude: 37, longitude: -122 }
    assert.deepEqual(matchLocation(core, tag), expected)
    for (const kind of ['text', 'mixed', 'non-text', 'update'] as const) {
      const history = rebuild([fact(core, 3, kind), fact(tag, 1, 'create')])
      assert.deepEqual(matchLocation({ ...core, order: 3 }, tag, history), expected)
    }
    assert.equal(matchFacet(core, { ...tag, location: undefined }), true)
    assert.equal(matchLocation(core, { ...tag, location: undefined }), undefined)
    assert.equal(matchFacet(core, location(core, 'second')), false)
    assert.equal(matchFacet(core, { ...tag, subject: post('example.other.item', 1).uri }), false)
    assert.equal(matchFacet(core, { ...tag, uri: tag.uri.replace(locationNsid, 'example.other.tag') }), false)
  })

  it(`${collection} withholds old or uncertain points after deletion and recreation`, () => {
    const facts = [fact(tag, 1, 'create'), fact(core, 2, 'delete'), fact(core, 3, 'create')]
    for (const history of [rebuild(facts), rebuild([...facts].reverse()), rebuild(facts.slice(1))]) {
      assert.equal(matchLocation(core, tag, history), undefined)
      assert.equal(matchLocation(core, { ...tag, order: 2 }, history), undefined)
      assert.ok(matchLocation(core, { ...tag, order: 3 }, history))
      assert.ok(matchLocation(core, { ...tag, order: 4 }, history))
    }
    const removed = rebuild([fact(tag, 4, 'delete')])
    assert.equal(matchLocation(core, tag, removed), undefined)
    assert.equal(matchLocation(core, tag, rebuild([fact(core, 2, 'delete')])), undefined)
    assert.equal(matchLocation(core, { ...tag, order: 4 }, rebuild([fact(core, 2, 'delete'), fact(core, 3, 'update')])), undefined)
  })
}

it('keeps an unlocated original in ordinary reads and ignores wrong keys in bounds', () => {
  const empty = { ...l1, location: undefined }
  const tags = [empty, location(soup, 'second')]
  assert.deepEqual(queryPostLocations([soup], tags), [{ uri: soup.uri, points: [] }])
  assert.deepEqual(queryPostLocations([soup], tags, { bounds }), [])
  assert.deepEqual(queryPostLocations([soup], [l1, ...tags], { bounds }), [])
  assert.deepEqual(queryPostLocations([soup], [l1, { ...l1, visible: false }], { bounds }), [])
  assert.deepEqual(queryPostLocations([soup, { ...soup, visible: false }], [l1]), [])
  const history = rebuild([fact(soup, 3, 'delete')])
  assert.deepEqual(queryPostLocations([soup], [l1], { history }), [{ uri: soup.uri, points: [] }])
  assert.deepEqual(queryPostLocations([{ ...soup, order: 2 }], [l1], { history }), [])
})

it('never guesses geography or trusts a tag to supply ownership, mapping or visibility', () => {
  for (const tag of [
    { ...l1, owner: 'did:example:other' }, { ...l1, uri: l1.uri.replace('cafe', 'other') },
    { ...l1, subject: soup.uri + '#x' }, { ...l1, authorized: false }, { ...l1, uri: l1.uri + '/extra' },
    ...[null, [], { $type: ADDRESS }, { $type: 'example.unknown.kind' },
      { $type: GEO, latitude: '91', longitude: '0' }, { $type: GEO, latitude: '1', longitude: '2', name: 5 }]
      .map(location => ({ ...l1, location })),
  ]) assert.equal(matchLocation(soup, tag), undefined)
  for (const core of [{ ...soup, valid: false }, { ...soup, mapping: menu.mapping }, { ...soup, owner: 'did:example:other' }])
    assert.equal(matchLocation(core, l1), undefined)
})

it('fails closed without verified claims', () => {
  for (const key of ['visible', 'authorized', 'owner', 'subject', 'uri']) {
    assert.equal(matchFacet(soup, { ...l1, [key]: undefined }), false)
  }
  for (const key of ['visible', 'valid', 'owner', 'mapping', 'uri']) {
    assert.equal(matchFacet({ ...soup, [key]: undefined }, l1), false)
  }
  const handle = soup.uri.replace(owner, 'cafe.example')
  assert.equal(matchFacet({ ...soup, uri: handle }, { ...l1, subject: handle }), false)
  assert.equal(matchFacet(soup, { ...l1, visible: false }), false)
  assert.equal(matchFacet({ ...soup, visible: false }, l1), false)
})

it('matches both edges of a date-line query across distinct originals', () => {
  const tags = [location(soup, '1', '179'), location(menu, '2', '-179')]
  const result = queryPostLocations(posts, tags, { bounds: { ...bounds, west: 179, east: -179 } })
  assert.deepEqual(result.map(row => row.points[0].longitude), [-179, 179])
})
