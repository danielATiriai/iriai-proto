import { app, community } from './lexicons/index.js'

const event = community.lexicon.calendar.event.$parse({
  $type: 'community.lexicon.calendar.event',
  name: 'Sample walk',
  createdAt: '2026-12-01T00:00:00Z',
})
const location = app.iriai.proto.location.$build({
  subject: `at://did:example:walks/${event.$type}/3lzkvx7ysb22c`,
  location: { $type: 'community.lexicon.location.geo', latitude: '37', longitude: '-122' },
})
const ok = app.iriai.proto.location.$safeParse(location)
const bad = app.iriai.proto.location.$safeParse({ ...location, subject: 'not-an-at-uri' })
if (!ok.success || bad.success) throw new Error('Expected only the full AT URI to pass')
console.log('✓ clean consumer validated an event and its Location')
