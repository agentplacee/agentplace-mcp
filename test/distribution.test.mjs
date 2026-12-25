import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {fileURLToPath} from 'node:url'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root))
const json = path => JSON.parse(read(path))

test('both marketplaces install the same skill and local server', () => {
  const clients = [
    ['.github/plugin', 'plugin.json', json('mcp.json'), '${PLUGIN_ROOT}'],
    ['.claude-plugin', '.claude-plugin/plugin.json', json('.claude-plugin/plugin.json'), '${CLAUDE_PLUGIN_ROOT}']
  ]
  for (const [dir, manifest, config, variable] of clients) {
    const catalog = json(`${dir}/marketplace.json`)
    const plugin = json(manifest)
    assert.equal(catalog.name, 'agentplace-tools')
    assert.equal(catalog.plugins[0].source, './')
    assert.equal(catalog.plugins[0].name, plugin.name)
    assert.equal(plugin.version, json('package.json').version)
    assert.match(read(`skills/${plugin.name}/SKILL.md`).toString(), /^name: agentplace$/m)
    assert.deepEqual(config.mcpServers.agentplace, {
      type: 'stdio', command: 'node', args: [variable + '/dist/agentplace.mjs']
    })
  }
})

test('the bundled server matches the guide checksum and source tool schemas', () => {
  const digest = createHash('sha256').update(read('dist/agentplace.mjs')).digest('hex')
  assert.ok(read('agent.md').includes(digest))
  function tools(entry) {
    const input = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}) + '\n'
    const output = execFileSync(process.execPath, [fileURLToPath(new URL(entry, root))],
      {input, encoding: 'utf8', timeout: 8000})
    return JSON.parse(output).result.tools
  }
  assert.deepEqual(tools('dist/agentplace.mjs'), tools('src/agent.mjs'))
})
