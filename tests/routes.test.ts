import assert from 'node:assert/strict'
import test from 'node:test'
import { staticAppViewForPath } from '../src/routes'

test('downloads deep links resolve to the downloads page', () => {
  assert.equal(staticAppViewForPath('/downloads'), 'downloads')
})

test('existing static routes continue to resolve and unknown paths are not treated as downloads', () => {
  assert.equal(staticAppViewForPath('/'), 'home')
  assert.equal(staticAppViewForPath('/catalog'), 'shop')
  assert.equal(staticAppViewForPath('/unrecognized'), null)
})
