import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { cidForRawHash } from '@atproto/lex-data'
import {
  GEO, applyLocationEvidence, config, defsNsid, lexicons, readPosts,
  type LocationAssociation, type LocationEvidence, type PostQuery, type PostRecord,
} from '../src/index.js'
import { packageRoot } from '../src/contracts.js'

// Made-up records. Nothing here was published.
const owner = 'did:example:cafe'
const BLUESKY = 'app.bsky.feed.post'
const NATIVE = `${config.namespace}.post`
const createdAt = '2026-12-22T20:00:00Z'
const cid = (name: string) => cidForRawHash(createHash('sha256').update(name).digest()).toString()
const blob = (name: string, mimeType = 'image/png') => ({ $type: 'blob', ref: { $link: cid(name) }, mimeType, size: 9 })
const image = (name: string) => ({ image: blob(name), alt: `alt ${name}` })
const ratio = { width: 4, height: 3 }

const uriOf = (collection: string, key = 'k') => `at://${owner}/${collection}/${key}`
function record(collection: string, value: object, more: Partial<PostRecord> = {}): PostRecord {
  return { value: { $type: collection, createdAt, ...value }, uri: uriOf(collection), cid: cid(collection), owner, visible: true, ...more }
}
const bluesky = (value: object = {}, more?: Partial<PostRecord>) => record(BLUESKY, { text: 'Soup is back', ...value }, more)
const native = (value: object = {}, more?: Partial<PostRecord>) => record(NATIVE, value, more)
const picture = (name: string) => ({ $type: `${defsNsid}#image`, ...image(name) })
const place = (subject: string, key = subject.split('/').at(-1)): LocationAssociation => ({
  uri: uriOf(`${config.namespace}.location`, key), owner, subject, visible: true, authorized: true,
  location: { $type: GEO, latitude: '37', longitude: '-122' },
})
const bounds = { south: 36, north: 38, west: -123, east: -121 }

const read = (posts: PostRecord[], more: Partial<PostQuery> = {}) => readPosts({ posts, ...more })
const only = (post: PostRecord, more?: Partial<PostQuery>) => {
  const { posts } = read([post], more)
  assert.equal(posts.length, 1)
  return posts[0]
}
const files = (post: PostRecord, more?: Partial<PostQuery>) => only(post, more).media.map(({ file }) => file.cid)
const facet = (byteStart: number, byteEnd: number, ...features: object[]) => ({
  index: { byteStart, byteEnd },
  features: features.length ? features : [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://cafe.example' }],
})

it('1. reads two originals, each with its own address, text and references', () => {
  const ref = (key: string) => ({ uri: uriOf(BLUESKY, key), cid: cid(key) })
  const reply = { root: ref('root'), parent: ref('parent') }
  const soup = bluesky({ text: ' Café ☕ ', langs: ['fr', 'en'], reply, facets: [facet(1, 6)] })
  const announcement = 'é'.repeat(599) + '\n'
  const about = [{ uri: uriOf('example.test.place') }, { uri: uriOf('example.test.event') }]
  const uris = [{ uri: 'https://cafe.example/menu', name: 'Menu' }, { uri: 'https://cafe.example' }]
  const menu = native({ text: announcement, langs: ['es', 'en'], uris, about })
  const { posts, empty } = read([soup, menu])
  assert.equal(empty, 0)
  assert.deepEqual(posts, [
    {
      uri: soup.uri, cid: soup.cid, owner, collection: BLUESKY, text: ' Café ☕ ', langs: ['fr', 'en'], createdAt: '2026-12-22T20:00:00.000Z',
      annotations: [{ byteStart: 1, byteEnd: 6, features: [{ kind: 'link', uri: 'https://cafe.example' }] }],
      reply, about: [], links: [], media: [], places: [], source: { value: soup.value },
    },
    {
      uri: menu.uri, cid: menu.cid, owner, collection: NATIVE, text: announcement, langs: ['es', 'en'], createdAt: '2026-12-22T20:00:00.000Z',
      annotations: [], about, links: uris, media: [], places: [], source: { value: menu.value },
    },
  ])
  assert.equal(posts[0].source.value, soup.value)

  const bare = native({ text: 'x' })
  const view = only(bare)
  assert.deepEqual([view.langs, view.about, view.links, view.annotations], [[], [], [], []])
  assert.deepEqual(bare.value, { $type: NATIVE, createdAt, text: 'x' })
})

it('1. shows a mention and a tag beside the link', () => {
  const text = '@cafe #soup'
  const features = [{ $type: 'app.bsky.richtext.facet#mention', did: owner }, { $type: 'app.bsky.richtext.facet#tag', tag: 'soup' }]
  assert.deepEqual(only(bluesky({ text, facets: [facet(0, 5, features[0]), facet(6, 11, features[1])] })).annotations, [
    { byteStart: 0, byteEnd: 5, features: [{ kind: 'mention', did: owner }] },
    { byteStart: 6, byteEnd: 11, features: [{ kind: 'tag', tag: 'soup' }] },
  ])
})

it('2. compares publication times as instants and breaks a tie by URI', () => {
  const west = bluesky({ createdAt: '2026-12-22T12:00:00-08:00' })
  const utc = native({ text: 'menu' })
  const order = (posts: PostRecord[]) => read(posts).posts.map(({ uri }) => uri)
  assert.deepEqual(read([west, utc]).posts.map((post) => post.createdAt), Array(2).fill('2026-12-22T20:00:00.000Z'))
  assert.deepEqual(order([west, utc]), [west.uri, utc.uri])
  assert.deepEqual(order([utc, west]), [west.uri, utc.uri])
  assert.deepEqual(order([west, native({ text: 'menu', createdAt: '2026-12-22T20:00:01Z' })]), [utc.uri, west.uri])
})

it('3. leaves out an annotation whose range is wrong, and nothing else', () => {
  const text = 'Café ☕'
  const good = facet(0, 5)
  for (const [start, end] of [[0, 4], [4, 5], [3, 3], [5, 3], [0, 10], [9, 12], [7, 9]]) {
    const post = bluesky({ text, facets: [facet(start, end), good] })
    const view = only(post)
    assert.equal(view.text, text)
    assert.deepEqual(view.annotations, [
      { byteStart: 0, byteEnd: 5, features: [{ kind: 'link', uri: 'https://cafe.example' }] },
    ], `${start} to ${end}`)
    assert.deepEqual(view.source.value, bluesky({ text, facets: [facet(start, end), good] }).value)
  }
  assert.equal(only(bluesky({ text, facets: [facet(0, 9)] })).annotations.length, 1)
})

it('3. passes on what it does not know without rendering it', () => {
  const strange = { $type: 'example.test.facet#button', uri: 'https://elsewhere.example', nested: { a: 1, file: blob('F'), link: { $link: cid('L') }, bytes: { $bytes: 'AAEC' } } }
  const link = { $type: 'app.bsky.richtext.facet#link', uri: 'https://cafe.example', later: true }
  const value = { facets: [facet(0, 4, strange, link)], later: { b: 2 } }
  const view = only(bluesky(value))
  assert.deepEqual(view.annotations[0].features, [{ kind: 'unknown', value: strange }, { kind: 'link', uri: 'https://cafe.example' }])
  assert.deepEqual(view.source.value, bluesky(value).value)
  const extra = { uri: 'https://elsewhere.example', authorized: true }
  const post = only(native({ text: 'x', extra }))
  assert.deepEqual([post.links, post.about, (post.source.value as { extra: unknown }).extra], [[], [], extra])
})

describe('4. inline media', () => {
  const post = native({ text: 'Menu', media: ['A', 'B', 'C'].map(picture) })

  it('drops only unavailable files and keeps the text and order', () => {
    assert.deepEqual(files(post, { unavailable: [cid('B')] }), [cid('A'), cid('C')])
    const view = only(post, { unavailable: ['A', 'B', 'C'].map(cid) })
    assert.equal(view.text, 'Menu')
    assert.deepEqual(view.media, [])
    assert.equal(view.source.value, post.value)
  })

  it('ignores even a visible authorized legacy Media record', () => {
    const old = { ...record(`${config.namespace}.media`, { subject: post.uri, items: [picture('D')] }), authorized: true }
    for (const claim of [old, { ...old, visible: false }, { ...old, authorized: false }, { ...old, owner: 'did:example:other' }]) {
      const query = { posts: [post, claim], media: [claim] }
      assert.deepEqual(readPosts(query), read([post]))
    }
  })

  it('never grants access from fields in the value or its pictures', () => {
    const hidden = native({ visible: true, media: [{ ...picture('secret'), authorized: true }] }, { visible: false })
    assert.deepEqual(read([hidden]), { posts: [], empty: 0 })
    assert.deepEqual(read([{ ...post, owner: 'did:example:other' }]), { posts: [], empty: 0 })
  })
})

describe('5. places', () => {
  const soup = bluesky({}, { uri: uriOf(BLUESKY, 'soup') })
  const menu = native({ text: 'menu', location: { $type: GEO, latitude: '37', longitude: '-122' }, about: [{ uri: uriOf('example.test.place') }], uris: [{ uri: 'https://maps.example/37,-122' }] })
  const nearby = (tags: LocationAssociation[], posts = [soup, menu], facts: LocationEvidence[] = []) =>
    read(posts, { locations: tags, bounds, history: applyLocationEvidence(new Map(), facts) }).posts.map(({ uri }) => uri)
  const fact = (uri: string, order: number, kind: LocationEvidence['kind']) => ({ uri, order, kind })

  it('keeps the two restaurant posts independent when one tag is removed', () => {
    const soupTag = place(soup.uri)
    const placeTag = place(uriOf('example.test.place', 'cafe'))
    const menuTag = place(menu.uri)
    assert.deepEqual(nearby([soupTag, placeTag, menuTag]), [soup.uri, menu.uri])
    assert.deepEqual(nearby([placeTag, menuTag]), [menu.uri])
    assert.deepEqual(read([soup, menu], { account: owner, locations: [placeTag, menuTag] }).posts.map(({ uri }) => uri), [soup.uri, menu.uri])
  })

  for (const post of [soup, menu]) {
    const tag = place(post.uri)
    it(`${post.uri} matches only by its own tag`, () => {
      assert.equal(read([soup, menu], { account: owner }).posts.length, 2)
      assert.deepEqual(nearby([]), [])
      assert.deepEqual(nearby([tag]), [post.uri])
      assert.deepEqual(only(post, { locations: [tag] }).places, [{ uri: tag.uri, latitude: 37, longitude: -122 }])
    })
    it(`${post.uri} keeps its tag after a text correction and loses it after a deletion`, () => {
      const corrected = { ...post, cid: cid('corrected') }
      assert.deepEqual(nearby([tag], [corrected], [fact(tag.uri, 1, 'create'), fact(post.uri, 2, 'text')]), [post.uri])
      const recreated = [fact(tag.uri, 1, 'create'), fact(post.uri, 2, 'delete'), fact(post.uri, 3, 'create')]
      assert.deepEqual(nearby([tag], [post], recreated), [])
      assert.deepEqual(nearby([tag], [post], [...recreated].reverse()), [])
      assert.equal(read([post], { history: applyLocationEvidence(new Map(), recreated) }).posts.length, 1)
      const fresh = place(post.uri)
      assert.deepEqual(nearby([tag, fresh], [post], [...recreated, fact(fresh.uri, 4, 'create')]), [post.uri])
      // Without history a snapshot can show a leftover tag.
      assert.deepEqual(nearby([tag], [post]), [post.uri])
    })
  }
})

it('6. gives the same result for frozen inputs, and changes and fetches nothing', (t) => {
  const freeze = <T>(value: T): T => {
    if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(freeze)
    return value
  }
  const fetched = t.mock.method(globalThis, 'fetch', () => { throw new Error('no requests') })
  const post = bluesky({ embed: { $type: 'app.bsky.embed.images', images: [image('A')] } })
  const query = (): PostQuery => ({
    posts: [post, native({ text: 'secret', media: [picture('denied')] }, { visible: false })],
    locations: [place(post.uri)],
    unavailable: [cid('Z')],
  })
  const frozen = freeze(query())
  const first = readPosts(frozen)
  assert.deepEqual(readPosts(frozen), first)
  assert.deepEqual(readPosts(query()), first)
  assert.deepEqual(frozen, query())
  assert.equal(first.posts.length, 1)
  assert.doesNotMatch(JSON.stringify(first), new RegExp(`secret|${cid('denied')}|${NATIVE}/`))
  assert.equal(fetched.mock.callCount(), 0)
})

describe('7. kinds of media', () => {
  const gallery = { $type: 'app.bsky.embed.gallery', items: ['A', 'B', 'C'].map((name) => ({ $type: 'app.bsky.embed.gallery#image', ...image(name), aspectRatio: ratio })) }
  const images = { $type: 'app.bsky.embed.images', images: [image('A'), image('B')] }
  const captions = [{ lang: 'en', file: blob('captions', 'text/vtt') }]
  const video = { $type: 'app.bsky.embed.video', video: blob('V', 'video/mp4'), alt: 'a pot', captions }
  const card = { $type: 'app.bsky.embed.external', external: { uri: 'https://cafe.example', title: 'Café', description: 'Soup', thumb: blob('thumb') } }
  const quote = { $type: 'app.bsky.embed.record', record: { uri: uriOf(BLUESKY, 'quoted'), cid: cid('quoted') } }
  const withMedia = (media: object) => ({ $type: 'app.bsky.embed.recordWithMedia', record: { record: quote.record }, media })
  const kinds = (embed: object) => {
    const post = bluesky({ embed })
    const view = only(post)
    assert.equal(view.text, 'Soup is back')
    assert.deepEqual((view.source.value as { embed: unknown }).embed, embed)
    for (const item of view.media) assert.deepEqual(item.source, { uri: post.uri, cid: post.cid })
    return view.media.map((item) => [item.kind, item.file.cid, item.alt])
  }
  const three = ['A', 'B', 'C'].map((name) => ['image', cid(name), `alt ${name}`])

  it('Bluesky', () => {
    assert.deepEqual(kinds(gallery), three)
    assert.deepEqual(kinds(video), [['video', cid('V'), 'a pot']])
    assert.deepEqual(kinds(withMedia(images)), three.slice(0, 2))
    assert.deepEqual(kinds(withMedia(gallery)), three)
    assert.deepEqual(kinds(withMedia(video)), [['video', cid('V'), 'a pot']])
    for (const none of [withMedia(card), card, quote, { $type: 'example.test.embed', images: [image('A')] }]) assert.deepEqual(kinds(none), [])
    assert.deepEqual(only(bluesky({ embed: gallery })).media[0].aspectRatio, ratio)
  })

  it('Bluesky, with a quote inside a quote, which the schema does not check', () => {
    for (const inner of [withMedia(images), withMedia({}), { $type: 'app.bsky.embed.recordWithMedia#main', media: { images: null } }]) {
      assert.deepEqual(kinds(withMedia(inner)), [])
    }
  })

  it('Bluesky, with fields that its schema does not have', () => {
    const extra = { poster: 'https://files.example/P', externalPoster: 'P', role: 7, credit: 'Ana' }
    for (const embed of [{ ...video, ...extra }, { ...images, images: [{ ...image('A'), ...extra }] }, { ...gallery, items: [{ ...gallery.items[0], ...extra }] }]) {
      const [item, ...rest] = only(bluesky({ embed })).media
      assert.equal(rest.length, 0)
      assert.deepEqual(Object.keys(item).filter((key) => key in extra), [])
    }
  })

  const away = (name: string, mimeType: string) => ({ uri: `https://files.example/${name}`, cid: cid(name), mimeType, size: 7 })
  const file = { $type: `${defsNsid}#video`, video: blob('V', 'video/webm'), poster: blob('P'), alt: 'a pot', aspectRatio: ratio, iriaiProtoCredits: [{ name: 'Ana', role: 'creator' }] }
  const items = [
    file,
    { ...picture('A'), role: `${defsNsid}#flyer` },
    { $type: `${defsNsid}#externalImage`, ...away('B', 'image/jpeg') },
    { $type: `${defsNsid}#externalVideo`, ...away('W', 'video/mp4'), externalPoster: away('Q', 'image/png') },
  ]
  const withItems = (media: object[]) => native({ text: 'menu', media })

  it('native', () => {
    const post = withItems([...items, { $type: 'example.test.media#model', uri: 'https://files.example/m' }])
    const view = only(post)
    assert.equal(view.source.value, post.value)
    const source = { uri: post.uri, cid: post.cid }
    assert.deepEqual(view.media, [
      { kind: 'video', file: { cid: cid('V'), mimeType: 'video/webm', size: 9 }, poster: { cid: cid('P'), mimeType: 'image/png', size: 9 }, alt: 'a pot', aspectRatio: ratio, source },
      { kind: 'image', file: { cid: cid('A'), mimeType: 'image/png', size: 9 }, alt: 'alt A', role: `${defsNsid}#flyer`, source },
      { kind: 'image', file: away('B', 'image/jpeg'), source },
      { kind: 'video', file: away('W', 'video/mp4'), poster: away('Q', 'image/png'), source },
    ])
  })

  it('a missing poster leaves its video', () => {
    const view = only(withItems(items), { unavailable: [cid('P'), cid('Q')] })
    assert.deepEqual(view.media.map(({ file, poster }) => [file.cid, poster]), [[cid('V'), undefined], [cid('A'), undefined], [cid('B'), undefined], [cid('W'), undefined]])
  })

  it('takes a role only from a picture, and a poster by address only from a video by address', () => {
    const [video, , , videoAway] = items
    const view = only(withItems([{ ...video, poster: undefined, externalPoster: 7, role: 7 }, { ...videoAway, role: 7 }]))
    assert.deepEqual(view.media.map(({ poster, role }) => [poster?.cid, role]), [[undefined, undefined], [cid('Q'), undefined]])
  })

  it('falls back to the poster by address when the stored one is gone', () => {
    const both = { ...items[3], poster: blob('P') }
    const poster = (unavailable: string[]) => only(withItems([both]), { unavailable }).media[0].poster?.cid
    assert.deepEqual([poster([]), poster([cid('P')]), poster([cid('P'), cid('Q')])], [cid('P'), cid('Q'), undefined])
  })

  it('a file by address of the wrong type rejects the whole post', () => {
    for (const wrong of [
      { ...items[2], mimeType: 'video/mp4' },
      { ...items[3], mimeType: 'text/html' },
      { ...items[3], externalPoster: away('Q', 'video/mp4') },
    ]) {
      assert.deepEqual(read([withItems([wrong, picture('A')])]), { posts: [], empty: 0 })
    }
  })

  it('an address or a wrong type in place of the video file rejects the whole post', () => {
    for (const video of ['https://files.example/V', { uri: 'https://files.example/V' }, away('V', 'video/mp4'), blob('V', 'image/png')]) {
      assert.deepEqual(read([withItems([{ ...file, video }, picture('A')])]), { posts: [], empty: 0 })
    }
  })
})

it('8. leaves out posts with nothing to show, and counts only those', () => {
  const at = (key: string) => ({ uri: uriOf(BLUESKY, key) })
  const card = { $type: 'app.bsky.embed.external', external: { uri: 'https://cafe.example', title: '', description: '' } }
  const quote = { $type: 'app.bsky.embed.record', record: { uri: uriOf(BLUESKY, 'q'), cid: cid('q') } }
  const posts = [
    native(),
    bluesky({ text: ' \n\u00a0\t' }, at('spaces')),
    bluesky({ text: '', embed: card }, at('card')),
    bluesky({ text: '', embed: quote }, at('quote')),
    bluesky({ text: '', embed: { $type: 'app.bsky.embed.images', images: [image('gone')] } }, at('gone')),
  ]
  const { visible: _visible, ...unsaid } = bluesky({ text: '' }, at('unsaid'))
  const more = [...posts, bluesky({ text: '' }, { ...at('hidden'), visible: false }), unsaid as PostRecord, bluesky({ text: '', langs: 'en' }, at('broken'))]
  for (const input of [posts, more]) {
    for (const area of [undefined, bounds]) {
      assert.deepEqual(read(input, { locations: [place(posts[1].uri)], unavailable: [cid('gone')], bounds: area }), { posts: [], empty: 5 })
    }
  }
  const deleted = applyLocationEvidence(new Map(), [{ uri: posts[0].uri, order: 2, kind: 'delete' }])
  assert.equal(read([{ ...posts[0], order: 1 }], { history: deleted }).empty, 0)
  assert.equal(read(posts, { account: 'did:example:other' }).empty, 0)
})

it('9. leaves out a broken record whole and does not count it', () => {
  const good = native({ text: 'menu' })
  const link = (uri: string) => facet(0, 4, { $type: 'app.bsky.richtext.facet#link', uri })
  for (const broken of [
    bluesky({ facets: [link('not a uri')] }),
    bluesky({ facets: [facet(-1, 4)] }),
    bluesky({ text: 'x'.repeat(301) }),
    bluesky({ createdAt: 'yesterday' }),
    bluesky({ createdAt: undefined }),
    // The schema accepts these two, and neither is an instant in JavaScript.
    bluesky({ createdAt: '2016-12-31T23:59:60Z' }),
    bluesky({ createdAt: '20261222T200000Z' }),
    bluesky({ $type: NATIVE }),
    bluesky({}, { cid: 'not a cid' }),
    bluesky({}, { uri: `at://cafe.example/${BLUESKY}/k` }),
    bluesky({}, { owner: 'did:example:other' }),
    bluesky({}, { uri: uriOf('example.test.post') }),
    bluesky({ embed: { $type: 'app.bsky.embed.images', images: [{ image: blob('V', 'video/mp4'), alt: '' }] } }),
    bluesky({ embed: { $type: 'app.bsky.embed.video', video: blob('V', 'video/webm') } }),
  ]) {
    const { posts, empty } = read([broken, good])
    assert.deepEqual([posts.map(({ uri }) => uri), empty], [[good.uri], 0])
  }
})

it('takes only the last of several inputs with one URI, also when that one is hidden or broken', () => {
  const post = bluesky()
  const texts = (last: PostRecord) => read([post, last]).posts.map(({ text }) => text)
  assert.deepEqual(texts(bluesky({ text: 'Corrected' })), ['Corrected'])
  for (const last of [bluesky({}, { visible: false }), bluesky({ text: 7 }), bluesky({ text: '' })]) assert.deepEqual(texts(last), [])
})

it('10. says what each missing input leaves out', () => {
  const post = native({ text: 'menu', media: [picture('A')] })
  const history = applyLocationEvidence(new Map(), [])
  const all: PostQuery = { posts: [{ ...post, order: 1 }], locations: [place(post.uri)], history, unavailable: [] }
  const without = <T extends object>(from: T, key: string) => Object.fromEntries(Object.entries(from).filter(([k]) => k !== key)) as T
  const counts = (query: PostQuery) => readPosts(query).posts.map(({ media, places }) => [media.length, places.length])
  assert.deepEqual(counts(all), [[1, 1]])
  for (const key of ['value', 'uri', 'cid', 'owner', 'visible']) assert.deepEqual(readPosts({ ...all, posts: [without(post, key)] }), { posts: [], empty: 0 }, key)
  assert.deepEqual(counts({ ...without(all, 'history'), posts: [post] }), [[1, 1]])
  assert.deepEqual(counts(without(all, 'unavailable')), [[1, 1]])
  assert.deepEqual(counts({ ...all, unavailable: [cid('unrelated')] }), [[1, 1]])
  assert.deepEqual(counts(without(all, 'locations')), [[1, 0]])
  assert.deepEqual(counts({ ...all, posts: [native({ text: 'menu' })] }), [[0, 1]])
})

describe('candidate registry', () => {
  it('exports Post and shared media without either draft', () => {
    assert.ok(lexicons.getDef(NATIVE))
    for (const kind of ['image', 'video', 'externalImage', 'externalVideo']) assert.ok(lexicons.getDef(`${defsNsid}#${kind}`))
    for (const file of ['post.json', 'media.json']) assert.equal(existsSync(join(packageRoot, 'drafts', file)), false)
  })

  it('lists only the four records and shared definitions', () => {
    const listed = execFileSync(process.execPath, ['scripts/publish.mjs', '--list'], { cwd: packageRoot, encoding: 'utf8' })
    assert.deepEqual(listed.trim().split('\n'), ['app', 'defs', 'location', 'place', 'post'].map(id => `${config.namespace}.${id}`))
    assert.doesNotMatch(readFileSync(join(packageRoot, 'scripts/bundle.mjs'), 'utf8'), /'drafts'/)
  })
})
