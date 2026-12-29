import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { it } from 'node:test'
import { cidForRawHash } from '@atproto/lex-data'
import { jsonToLex } from '@atproto/lexicon'
import { config, defsNsid, GEO, lexicons, locationNsid, matchLocation, readPosts, type LocationSubject } from '../src/index.js'

const app = `${config.namespace}.app`
const place = `${config.namespace}.place`
const post = `${config.namespace}.post`
const event = config.communityEventCollection
const createdAt = '2026-12-01T00:00:00Z'
const owner = 'did:example:publisher'
const uri = (collection: string) => `at://${owner}/${collection}/3lzkvx7ysb22c`
const cid = (name: string) => cidForRawHash(createHash('sha256').update(name).digest()).toString()
const blob = (name: string, mimeType = 'image/png') => ({ $type: 'blob', ref: { $link: cid(name) }, mimeType, size: 12 })
const credits = [{ role: 'creator', name: 'Sample Artist' }]
const image = { $type: `${defsNsid}#image`, image: blob('photo'), iriaiProtoCredits: credits }
const translations = { iriaiProtoTranslations: [{ lang: 'es', text: 'Hola' }] }

function validate(collection: string, fields: object) {
  const json = { $type: collection, ...fields }
  const decoded = jsonToLex(json as Parameters<typeof jsonToLex>[0])
  lexicons.assertValidRecord(collection, decoded)
  return decoded
}

it('accepts minimal Apps, optional store links, icons and future entries', () => {
  const name = 'Example'
  validate(app, { name })
  validate(app, { name, description: 'A directory' })
  validate(app, { name, description: 'A directory', entries: [] })
  const entries = ['iosEntry', 'androidEntry'].map(kind => ({ $type: `${app}#${kind}`, uri: 'https://store.example/app' }))
  validate(app, { name, entries })
  const future = { $type: 'example.store.entry', data: { value: 42 } }
  const value = validate(app, { name, entries: [future], icon: image, ...translations })
  assert.deepEqual(value, jsonToLex({ $type: app, name, entries: [future], icon: image, ...translations }))
  assert.throws(() => validate(app, {}))
  for (const { $type } of entries) assert.throws(() => validate(app, { name, entries: [{ $type }] }))
  assert.throws(() => validate(app, { name, icon: { image: 'https://example.org/icon' } }))
})

it('reads address, weekly periods and ordered Place photos in one record', () => {
  const name = 'Example Cafe'
  validate(place, { name })
  const fields = {
    name, address: { street: '1 Sample St', country: 'US' },
    hours: { timezone: 'America/Los_Angeles', periods: [{ day: 5, opens: '20:00', closes: '01:00' }, { day: 6, opens: '12:00' }] },
    media: [image, { ...image, image: blob('second') }],
    iriaiProtoTypes: [{ value: 'Cafe' }], iriaiProtoTags: [{ value: 'soup', lang: 'en' }], ...translations,
  }
  assert.deepEqual(validate(place, fields), jsonToLex({ $type: place, ...fields }))
  assert.throws(() => validate(place, {}))
  for (const period of [{ day: 3 }, { opens: '12:00' }]) {
    assert.throws(() => validate(place, { name, hours: { periods: [period] } }))
  }
  assert.throws(() => validate(place, { name, media: [{ ...image, image: 'https://example.org/photo' }] }))
})

it('preserves the community flyer and allows a subject alone for Location', () => {
  const fields = { name: 'Example', createdAt, media: [{ role: 'flyer', content: blob('poster'), iriaiProtoCredits: credits }], ...translations }
  assert.deepEqual(validate(event, fields), jsonToLex({ $type: event, ...fields }))
  for (const kind of ['app.bsky.feed.post', event, place, post, app]) validate(locationNsid, { subject: uri(kind) })
  assert.throws(() => validate(locationNsid, {}))
})

it('keeps extensions in the source and skips only unavailable media', () => {
  const external = (kind: string) => ({
    uri: 'https://files.example/' + kind, cid: cid(kind), mimeType: kind + (kind === 'video' ? '/mp4' : '/png'), size: 9,
  })
  const video = { $type: `${defsNsid}#video`, video: blob('movie', 'video/mp4'), poster: blob('still') }
  const input = (media: object[]) => ({
    owner, visible: true, uri: uri(post), cid: cid('post'), value: { $type: post, createdAt, text: 'Hi', media, ...translations },
  })
  for (const iriaiProtoCredits of [credits, 7]) {
    const record = input([image, { ...video, iriaiProtoCredits },
      { $type: `${defsNsid}#externalImage`, ...external('image') },
      { $type: `${defsNsid}#externalVideo`, ...external('video') }])
    const [view] = readPosts({ posts: [record] }).posts
    assert.deepEqual(view.source.value, record.value)
    assert.deepEqual(view.media.map(item => item.file.cid), ['photo', 'movie', 'image', 'video'].map(cid))
    assert.equal(view.media[1].poster?.cid, cid('still'))
    assert.ok(view.media.every(item => !('credit' in item)))
    const [partial] = readPosts({ posts: [record], unavailable: [cid('movie')] }).posts
    assert.equal(partial.text, 'Hi')
    assert.equal(partial.media.length, 3)
    assert.deepEqual(readPosts({ posts: [{ ...record, visible: false }] }), { posts: [], empty: 0 })
  }
  assert.deepEqual(readPosts({ posts: [input([image, { $type: video.$type }])] }), { posts: [], empty: 0 })
})

it('keeps the same Location when the verified subject changes', () => {
  const bluesky = 'app.bsky.feed.post'
  const name = 'Sample venue'
  const variants: [string, object[]][] = [
    [place, [{ name, address: { street: '99 Elsewhere', country: 'US' } }, { name, hours: { text: 'Daily' }, media: [image] }]],
    [event, [{ name, createdAt }, { name, createdAt, startsAt: '2026-12-02T00:00:00Z', media: [{ role: 'flyer', content: blob('flyer') }] }]],
    [app, [{ name }, { name: 'Updated', icon: image }]],
    [post, [{ text: 'Hi', createdAt }, { text: 'Edited', createdAt, media: [image] }]],
    [bluesky, [{ text: 'Hi', createdAt }, { text: 'Edited', createdAt,
      embed: { $type: 'app.bsky.embed.images', images: [{ image: blob('photo'), alt: 'Sample' }] } }]],
  ]
  for (const [collection, versions] of variants) {
    const tag = { uri: uri(locationNsid), subject: uri(collection), owner, authorized: true, visible: true,
      order: 1, location: { $type: GEO, latitude: '37', longitude: '-122' } }
    for (const [index, fields] of versions.entries()) {
      validate(collection, fields)
      const subject: LocationSubject = {
        uri: uri(collection), owner, valid: true, visible: true, order: index + 1, publishedAt: 1,
        mapping: { collection, kind: collection.endsWith('.post') ? 'post' : 'other' },
      }
      assert.deepEqual(matchLocation(subject, tag), { uri: tag.uri, latitude: 37, longitude: -122 })
      assert.equal(matchLocation(subject, { ...tag, subject: uri('example.other.record') }), undefined)
    }
  }
})
