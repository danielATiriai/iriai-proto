// Report every known break. Only stable NSIDs block the candidate.
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const config = JSON.parse(await readFile(join(root, 'iriai-proto.config.json'), 'utf8'))

export function compareFormat(before, after, stable) {
  const breaks = []
  if (!after) {
    breaks.push(`${before.id}: lexicon removed`)
  } else {
    for (const [name, def] of Object.entries(before.defs)) {
      compare(`${before.id}#${name}`, def, after.defs[name])
    }
  }
  return { differences: breaks, failed: breaks.length > 0 && stable.includes(before.id) }

  function compare(path, a, b) {
    if (!b) return breaks.push(`${path}: removed`)
    if (a.type !== b.type) return breaks.push(`${path}: type ${a.type} -> ${b.type}`)
    for (const key of ['format', 'ref', 'key', 'const']) {
      if (a[key] !== b[key]) breaks.push(`${path}: ${key} ${a[key]} -> ${b[key]}`)
    }
    if (a.type === 'union') {
      for (const ref of a.refs ?? []) if (!b.refs?.includes(ref)) breaks.push(`${path}: union member ${ref} removed`)
      if (!a.closed && b.closed) breaks.push(`${path}: open union closed`)
    }
    if (a.type === 'record') compare(`${path}.record`, a.record, b.record)
    if (a.type === 'array') compare(`${path}[]`, a.items, b.items)
    if (a.type === 'object' || a.type === 'params') {
      for (const [prop, schema] of Object.entries(a.properties ?? {})) compare(`${path}.${prop}`, schema, b.properties?.[prop])
      for (const req of b.required ?? []) {
        if (!(a.required ?? []).includes(req)) breaks.push(`${path}: ${req} newly required`)
      }
    }
  }
}

async function main() {
  const baseArg = process.argv.indexOf('--base')
  let base = baseArg > -1 ? process.argv[baseArg + 1] : undefined
  if (!base) {
    const own = new Set(git('tag', '--points-at', 'HEAD').split('\n').filter(Boolean))
    base = git('tag', '--list', 'v*', '--sort=-v:refname').split('\n').find((t) => t && !own.has(t))
  }
  if (!base) {
    console.log('✓ no earlier release to compare against')
    process.exit(0)
  }

  const dir = `lexicons/${config.namespace.split('.').join('/')}`
  const oldFiles = git('ls-tree', '-r', '--name-only', base, '--', dir).split('\n').filter((f) => f.endsWith('.json'))
  if (oldFiles.length === 0) {
    console.log(`✓ ${base} has no lexicons under ${config.namespace}; a namespace move is a new NSID by design`)
    process.exit(0)
  }

  let failed = false
  for (const file of oldFiles) {
    const before = JSON.parse(git('show', `${base}:${file}`))
    const after = await readFile(join(root, file), 'utf8').then(JSON.parse, () => null)
    const { differences, failed: blocked } = compareFormat(before, after, config.stable)
    for (const difference of differences) console.error(`${blocked ? 'stable' : 'experimental'}: ${difference}`)
    failed ||= blocked
  }

  if (failed) {
    console.error(`Breaking changes to stable formats against ${base}`)
    process.exitCode = 1
  } else console.log(`✓ compared ${oldFiles.length} lexicons against ${base}, no stable formats broken`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
