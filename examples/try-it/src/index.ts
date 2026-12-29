import { app, community } from './lexicons/index.js'

const repo = 'did:example:walks'
const key = '3lzkvx7ysb22c'
const event = community.lexicon.calendar.event.$parse({
  $type: 'community.lexicon.calendar.event',
  name: 'Sample walk',
  createdAt: '2026-12-01T00:00:00Z',
})
const association = app.iriai.proto.location.$parse({
  $type: 'app.iriai.proto.location',
  subject: `at://${repo}/${event.$type}/${key}`,
  location: { $type: 'community.lexicon.location.geo', latitude: '37', longitude: '-122' },
})

console.log(event.name, association.subject)
console.log(`at://${repo}/${association.$type}/${key}`, association.location)
