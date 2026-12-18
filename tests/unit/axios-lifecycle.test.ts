import { it } from 'node:test'
import assert from 'node:assert/strict'
import axios from 'axios'
import { createAxiosInstrumentation } from '../../src/instrumentation/axios.js'

it('invalidates pending Axios setup and never double-wraps a prototype on repeated setup', async () => {
  const instrumentation = createAxiosInstrumentation(true)!
  const original = axios.Axios.prototype.request
  try {
    const pending = instrumentation.setup()
    assert.equal(instrumentation.setup(), pending)
    instrumentation.teardown()
    await pending
    assert.equal(axios.Axios.prototype.request, original)
    await instrumentation.setup()
    const wrapped = axios.Axios.prototype.request
    assert.notEqual(wrapped, original)
    await instrumentation.setup()
    assert.equal(axios.Axios.prototype.request, wrapped)
  } finally {
    instrumentation.teardown()
  }
  assert.equal(axios.Axios.prototype.request, original)
})
