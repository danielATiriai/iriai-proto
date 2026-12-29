import assert from 'node:assert/strict'
import { it } from 'node:test'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { compareFormat } = await import(pathToFileURL(resolve('scripts/check-evolution.mjs')).href)
const id = 'example.test.shop'
const before = { id, defs: { main: { type: 'object', properties: { name: { type: 'string' } } } } }
const after = { id, defs: { main: { type: 'object', properties: {} } } }

it('lists removed fields but fails only for the named stable format', () => {
  for (const stable of [[], ['example.test.other'], [id]]) {
    assert.deepEqual(compareFormat(before, after, stable), {
      differences: [`${id}#main.name: removed`], failed: stable.includes(id),
    })
  }
  assert.deepEqual(compareFormat(after, before, [id]), { differences: [], failed: false })
})

it('reports a removed format and all removed definitions', () => {
  assert.deepEqual(compareFormat(before, null, []), { differences: [`${id}: lexicon removed`], failed: false })
  assert.deepEqual(compareFormat({ id, defs: { a: {}, b: {} } }, { id, defs: {} }, [id]), {
    differences: [`${id}#a: removed`, `${id}#b: removed`], failed: true,
  })
})
