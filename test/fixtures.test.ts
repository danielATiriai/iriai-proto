import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { config, resolveLocation, checkLocation, lexicons, locationNsid } from '../src/index.js'
import { packageRoot } from '../src/contracts.js'

interface Fixture {
  description: string
  record: { location?: unknown }
  expect: 'valid' | 'invalid'
  /** For invalid fixtures: a substring of the issue the fixture must be rejected for. */
  expectIssue?: string
  resolution?: Record<string, unknown>
  roundTrip?: boolean
}

/** Fixtures write "{ns}" for the configured namespace, so they follow a namespace move. */
function expand(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll('{ns}', config.namespace)
  if (Array.isArray(value)) return value.map(expand)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v)]))
  return value
}

function load(kind: 'valid' | 'invalid'): [string, Fixture][] {
  const dir = join(packageRoot, 'fixtures', kind)
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => [f, expand(JSON.parse(readFileSync(join(dir, f), 'utf8'))) as Fixture])
}

function issues(record: Fixture['record']): string[] {
  try {
    lexicons.assertValidRecord(locationNsid, record)
  } catch (error) {
    return [(error as Error).message]
  }
  return record.location === undefined ? [] : checkLocation(record.location)
}

describe('valid Location fixtures', () => {
  for (const [name, fixture] of load('valid')) {
    it(`${name}: ${fixture.description}`, () => {
      assert.equal(fixture.expect, 'valid')
      const copy = structuredClone(fixture.record)
      assert.deepEqual(issues(copy), [])
      if (fixture.roundTrip) assert.deepEqual(copy, fixture.record)
      if (fixture.resolution) {
        const resolved = resolveLocation(copy.location) as Record<string, unknown>
        for (const [key, expected] of Object.entries(fixture.resolution)) {
          if (typeof expected === 'number' && typeof resolved[key] === 'number') {
            assert.ok(Math.abs((resolved[key] as number) - expected) < 1e-9, `${key}: ${resolved[key]} != ${expected}`)
          } else {
            assert.equal(resolved[key], expected, `resolution.${key}`)
          }
        }
      }
    })
  }
})

describe('invalid Location fixtures', () => {
  for (const [name, fixture] of load('invalid')) {
    it(`${name}: ${fixture.description}`, () => {
      assert.equal(fixture.expect, 'invalid')
      const errors = issues(fixture.record)
      // Rejected for its own reason, not for an unrelated error.
      assert.ok(fixture.expectIssue, `${name} must name its expectIssue`)
      assert.ok(
        errors.some((issue) => issue.includes(fixture.expectIssue!)),
        `${name}: expected an issue containing "${fixture.expectIssue}", got ${JSON.stringify(errors)}`,
      )
    })
  }
})
