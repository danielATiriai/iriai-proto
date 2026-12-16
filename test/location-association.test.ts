import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  ADDRESS, GEO, applyLocationEvidence, matchLocation, queryPostLocations,
  type LocationAssociation, type LocationEvidence, type LocationSubject,
} from '../src/index.js'

const owner = 'did:example:cafe'
function post(collection: string, publishedAt: number): LocationSubject {
  return { uri: `at://${owner}/${collection}/k`, owner, valid: true, visible: true,
    mapping: { collection, kind: 'post' }, publishedAt }
}
const menu = post('example.test.post', 2)
const soup = post('app.bsky.feed.post', 1)
const posts = [soup, menu]
function location(core: LocationSubject, key: string, longitude = '-122'): LocationAssociation {
  return { uri: `at://${owner}/example.test.location/${key}`, owner, subject: core.uri,
    visible: true, authorized: true, location: { $type: GEO, latitude: '37', longitude } }
}
const l1 = location(soup, 'l1')
const l3 = location(menu, 'l3')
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

for (const [target, first] of [[menu, l3], [soup, l1]] as const) {
  const second = location(target, 'second', '-121')
  const nearby = (tags: LocationAssociation[], facts: LocationEvidence[] = []) =>
    queryPostLocations([target], tags, { bounds, history: rebuild(facts) })[0]?.points.map(p => p.uri) ?? []

  it(`${target.uri} keeps both branches through text corrections with no publisher writes`, () => {
    const tags = [first, second]
    const snapshot = structuredClone(tags)
    const edits = [fact(target, 2, 'text'), fact(target, 3, 'text')]
    const edited = { ...target, version: { cid: 'different', commit: 'latest', covered: false } }
    for (const history of [undefined, rebuild([...edits, ...edits]), structuredClone(rebuild(edits))]) {
      const result = queryPostLocations([edited], tags, { bounds, history })
      assert.equal(result.length, 1)
      assert.deepEqual(result[0].points.map(p => p.uri), [first.uri, second.uri])
      for (const longitude of [-122, -121]) {
        const branch = { ...bounds, west: longitude, east: longitude }
        assert.equal(queryPostLocations([edited], tags, { bounds: branch, history })[0].points.length, 1)
      }
    }
    assert.deepEqual(tags, snapshot)
  })

  it(`${target.uri} remains visible without points when only deletion history is available`, () => {
    const history = rebuild([fact(target, 3, 'delete')])
    const options = { account: owner, history }
    assert.deepEqual(queryPostLocations([target], [first], options), [{ uri: target.uri, points: [] }])
    assert.deepEqual(queryPostLocations([target], [first], { ...options, bounds }), [])
    assert.deepEqual(queryPostLocations([{ ...target, order: 2 }], [first], options), [])
  })

  it(`${target.uri} excludes pre-deletion and uncertain tags on identical recreation and late replay`, () => {
    const tags = [first, second]
    const old = fact(first, 1, 'create')
    const deletion = fact(target, 3, 'delete')
    const recreated = fact(target, 5, 'create')
    assert.deepEqual(nearby(tags), [first.uri, second.uri])
    assert.deepEqual(nearby(tags, [old, deletion]), [])
    assert.deepEqual(nearby(tags, [deletion, recreated]), [])
    assert.deepEqual(nearby(tags, [deletion, recreated, fact(second, 4, 'update')]), [])
    const facts = [old, deletion, recreated, fact(second, 5, 'create')]
    const restored = applyLocationEvidence(structuredClone(rebuild(facts)), [old, deletion, fact(target, 1, 'create')])
    assert.deepEqual(restored, rebuild([...facts].reverse()))
    assert.deepEqual(queryPostLocations([target], tags, { history: restored, bounds })[0].points.map(p => p.uri), [second.uri])
    assert.deepEqual(nearby(tags, [...facts, fact(first, 6, 'update'), old]), [first.uri, second.uri])
  })

  it(`${target.uri} retains the latest mixed or media edit despite reversal and replay`, () => {
    const facts = [fact(target, 2, 'non-text'), fact(target, 4, 'mixed'), fact(target, 5, 'text')]
    assert.deepEqual(nearby([first]), [first.uri])
    assert.deepEqual(nearby([first], facts), [])
    assert.deepEqual(nearby([first], [...facts, fact(first, 3, 'update')]), [])
    for (const order of [4, 6]) {
      const history = structuredClone(rebuild([...facts, fact(first, order, 'update'), fact(first, 1, 'create')]))
      assert.ok(matchLocation(target, first, history))
      assert.equal(matchLocation(target, { ...first, order: 1 }, history), undefined)
    }
  })

  it(`${target.uri} withholds removed, moved and hidden tags independently`, () => {
    const history = rebuild([fact(first, 3, 'delete'), fact(first, 2, 'update')])
    assert.deepEqual(queryPostLocations([target], [first], { bounds, history }), [])
    assert.deepEqual(queryPostLocations([target], [first], { history }), [{ uri: target.uri, points: [] }])
    assert.deepEqual(nearby([{ ...first, visible: false }, second]), [second.uri])
    assert.deepEqual(nearby([{ ...first, subject: second.uri }]), [])
    assert.deepEqual(queryPostLocations([{ ...target, visible: false }], [first]), [])
    assert.deepEqual(queryPostLocations([], [first], { bounds }), [])
  })
}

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

it('matches both edges of a date-line query and returns only qualifying points', () => {
  const tags = [l1, location(soup, 'east', '179'), location(soup, 'west', '-179')]
  const result = queryPostLocations(posts, tags, { bounds: { ...bounds, west: 179, east: -179 } })
  assert.deepEqual(result[0].points.map(p => p.longitude), [179, -179])
})

it('requires covered exact writes on a Place, including proof of a joint write', () => {
  const place: LocationSubject = { ...post('example.test.place', 0), order: 2,
    mapping: { kind: 'other', collection: 'example.test.place' }, version: { cid: 'a', commit: 'c2', covered: true } }
  const joint: LocationAssociation = { ...location(place, 'l2'), binding: { cid: 'a', sameCommit: true }, order: 2, commit: 'c2' }
  const later = { ...joint, order: 3, commit: 'c3', binding: { cid: 'a', commit: 'c2' } }
  assert.ok(matchLocation(place, joint))
  assert.ok(matchLocation(place, later))
  assert.equal(matchLocation(place, { ...joint, commit: 'c3' }), undefined)
  assert.equal(matchLocation(place, { ...later, binding: { cid: 'a', commit: 'c3' } }), undefined)
  assert.equal(matchLocation({ ...place, version: { ...place.version!, covered: false } }, later), undefined)
  assert.equal(matchLocation({ ...place, order: 4, version: { ...place.version!, commit: 'c4' } }, later), undefined)
  assert.equal(matchLocation(place, later, rebuild([fact(place, 4, 'update')])), undefined)
})

it('recomputes both originals when a Location moves and late evidence arrives', () => {
  const moved = { ...l1, subject: menu.uri, order: 6 }
  const history = rebuild([fact(moved, 6, 'update'), fact(soup, 7, 'text')])
  const replay = [{ ...l1, order: 1 }, moved, moved]
  assert.deepEqual(queryPostLocations(posts, replay, { bounds, history }).map(p => p.uri), [menu.uri])
  const late = applyLocationEvidence(history, [fact(menu, 7, 'non-text'), fact(l1, 1, 'create')])
  assert.deepEqual(queryPostLocations(posts, replay, { bounds, history: late }), [])
  assert.equal(queryPostLocations(posts, replay, { history: late }).length, 2)
  assert.equal(history.has(menu.uri), false)
})
