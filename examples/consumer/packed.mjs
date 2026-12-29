// Run from an empty consumer with the candidate tarball installed.
import assert from 'node:assert/strict'
import { config, locationNsid, matchFacet, matchLocation, readPosts } from '@iriai/proto'

const owner = 'did:example:walks'
const uri = collection => `at://${owner}/${collection}/3lzkvx7ysb22c`
const cid = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
for (const collection of ['app.bsky.feed.post', `${config.namespace}.post`]) {
  const value = { $type: collection, text: 'A walk', createdAt: '2026-12-01T00:00:00Z', iriaiProtoTranslations: [] }
  const post = { uri: uri(collection), cid, value, owner, visible: true }
  const subject = { ...post, valid: true, mapping: { collection, kind: 'post' }, publishedAt: Date.parse(value.createdAt) }
  const tag = { uri: uri(locationNsid), owner, visible: true, authorized: true, subject: post.uri }
  assert.ok(matchFacet(subject, tag))
  assert.equal(matchLocation(subject, tag), undefined)
  for (const change of [{ authorized: undefined }, { owner: 'did:example:other' }, { subject: uri('example.other.item') },
    { uri: tag.uri + 'x' }, { visible: false }]) assert.equal(matchFacet(subject, { ...tag, ...change }), false)
  assert.equal(matchFacet({ ...subject, visible: false }, tag), false)
  const point = { ...tag, location: { $type: 'community.lexicon.location.geo', latitude: '37', longitude: '-122' } }
  const [view] = readPosts({ posts: [post], locations: [point] }).posts
  assert.equal(view.source.value, value)
  assert.equal(view.places[0].latitude, 37)
  assert.deepEqual(readPosts({ posts: [{ ...post, visible: false }], locations: [point] }).posts, [])
}
