import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { it } from 'node:test'
import { join } from 'node:path'

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const { namespace } = read('iriai-proto.config.json')

function check(schema: Record<string, any>, path: string) {
  assert.ok(!('enum' in schema), path)
  if (schema.type === 'string') assert.ok(schema.format || schema.maxLength, path)
  if (schema.type === 'union') assert.ok(!schema.closed, path)
  if (schema.type === 'array') {
    if (!path.endsWith('.langs')) assert.ok(['ref', 'union'].includes(schema.items.type), path)
    check(schema.items, path + '[]')
  }
  if (schema.record) check(schema.record, path)
  for (const key of Object.keys(schema.properties ?? {})) {
    const field = schema.properties[key]
    assert.ok(field.description?.trim(), path + '.' + key)
    assert.ok(!['credit', 'extra', 'kinds', 'status'].includes(key) && !key.startsWith('iriaiProto'), key)
    if (key === 'location') assert.equal(path, 'location#main')
    check(field, path + '.' + key)
  }
}

for (const id of ['app', 'place', 'post', 'location', 'defs']) {
  it(`${id} follows the Lexicon style guide`, () => {
    const { defs } = read(join('lexicons', ...namespace.split('.'), id + '.json'))
    assert.ok(!defs.credit)
    for (const name of Object.keys(defs)) {
      assert.ok(defs[name].description?.trim(), name)
      check(defs[name], id + '#' + name)
    }
  })
}
