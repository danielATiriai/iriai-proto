import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { config, defsNsid, locationNsid, lexicons } from '../src/index.js'

describe('lexicons', () => {
  it('reads the namespace from configuration', () => {
    assert.equal(locationNsid, `${config.namespace}.location`)
    assert.ok(lexicons.getDef(locationNsid))
    assert.ok(!lexicons.getDef(`${defsNsid}#eventView`))
    assert.ok(!lexicons.getDef(`${defsNsid}#eventVersion`))
  })

  it('pins the community records the ATProto service validates (SPEC-018 section 3)', () => {
    for (const nsid of ['community.lexicon.calendar.event', 'community.lexicon.calendar.rsvp']) {
      assert.ok(lexicons.getDef(nsid), nsid)
    }
  })
})
