import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isValidTid } from '@atproto/syntax'
import { buildSeedRecords, config, locationNsid, japantownSeeds, namedPlaces, seedLabel } from '../src/index.js'

const repo = config.steward.did
const createdAt = '2026-10-13T12:00:00.000Z'

describe('seed events', () => {
  it('are written by the steward of the named-place list', () => {
    assert.deepEqual(config.steward, namedPlaces.steward)
  })

  it('have unique ids', () => {
    const ids = japantownSeeds.seeds.map((s) => s.id)
    assert.equal(new Set(ids).size, ids.length)
  })

  const seed = {
    id: 'invented', name: 'Sample walk', description: 'A walk', source: 'https://example.org/walk',
    startsAt: '2026-10-15T18:30:00-07:00', place: namedPlaces.places[0].id,
  }

  it('builds one community event and its same-key Location', () => {
    const pair = buildSeedRecords(seed, { repo, createdAt })
    assert.ok(isValidTid(pair.eventRkey))
    assert.equal(pair.sidecarRkey, pair.eventRkey)
    assert.equal(pair.event.description, `${seed.description}\n\n${seedLabel(seed)}`)
    assert.deepEqual(pair.event.locations, [namedPlaces.places[0].address])
    assert.deepEqual(pair.sidecar, {
      $type: locationNsid, subject: `at://${repo}/${config.communityEventCollection}/${pair.eventRkey}`,
      location: namedPlaces.places[0].location,
    })
    const published = { eventRkey: pair.eventRkey, sidecarRkey: pair.eventRkey }
    assert.deepEqual(buildSeedRecords({ ...seed, published }, { repo, createdAt }), pair)
    const legacy = { ...published, sidecarRkey: '3lzkvx7ysb22c' }
    assert.throws(() => buildSeedRecords({ ...seed, published: legacy }, { repo, createdAt }), /different keys/)
  })

  it('converts local times with an offset to UTC', () => {
    const pair = buildSeedRecords(
      { ...seed, startsAt: '2026-10-15T18:30:00-07:00', endsAt: '2026-10-15T20:30:00-07:00' },
      { repo, createdAt },
    )
    assert.equal(pair.event.startsAt, '2026-10-16T01:30:00.000Z')
    assert.equal(pair.event.endsAt, '2026-10-16T03:30:00.000Z')
  })

  it('refuses a time without an offset, an end before the start, or an unknown place', () => {
    assert.throws(() => buildSeedRecords({ ...seed, startsAt: '2026-10-15T18:30:00' }, { repo, createdAt }), /UTC offset/)
    assert.throws(
      () => buildSeedRecords({ ...seed, endsAt: '2026-10-15T18:00:00-07:00' }, { repo, createdAt }),
      /endsAt must be after startsAt/,
    )
    assert.throws(() => buildSeedRecords({ ...seed, place: 'nowhere' }, { repo, createdAt }), /unknown place/)
  })

  it('refuses a handle in place of the repository DID', () => {
    assert.throws(
      () => buildSeedRecords(seed, { repo: config.steward.handle, createdAt }),
      /subject must use the repository DID/,
    )
  })

  it('writes the attendance mode, in person unless given', () => {
    assert.equal(buildSeedRecords({ ...seed, mode: 'hybrid' }, { repo, createdAt }).event.mode, 'community.lexicon.calendar.event#hybrid')
    assert.equal(buildSeedRecords(seed, { repo, createdAt }).event.mode, 'community.lexicon.calendar.event#inperson')
  })

  it('lists the approved Japantown seeds, Oct 15 to 30, with the two-day kimono sale as one event a day', () => {
    assert.equal(japantownSeeds.seeds.length, 9)
    const kimono = japantownSeeds.seeds.filter((s) => s.id.startsWith('family-treasures-kimono-sale-'))
    assert.deepEqual(
      kimono.map((s) => [s.startsAt, s.endsAt]),
      [
        ['2026-10-24T11:00:00-07:00', '2026-10-24T16:00:00-07:00'],
        ['2026-10-25T11:00:00-07:00', '2026-10-25T16:00:00-07:00'],
      ],
    )
    for (const seed of japantownSeeds.seeds) {
      const start = new Date(seed.startsAt)
      assert.ok(start >= new Date('2026-10-15T00:00:00-07:00') && start < new Date('2026-10-31T00:00:00-07:00'), seed.id)
    }
  })
})
