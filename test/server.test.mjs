import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {config, decodePlan, encodePlan, gasPlan, getPixels, packStrokes, palette, step, validate} from '../src/protocol.mjs'

test('stdio initializes, ignores notifications, and advertises three tools without RPC', () => {
  const requests = [
    {id:1, method:'initialize', params:{protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'test',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2, method:'tools/list'},
    {id:3, method:'ping'}
  ]
  const input = requests.map(r => JSON.stringify({jsonrpc:'2.0', ...r})).join('\n') + '\n'
  const proc = spawnSync(process.execPath, [fileURLToPath(new URL('../src/agent.mjs', import.meta.url))],
    {input, encoding:'utf8', timeout:8000})
  assert.equal(proc.status, 0, proc.stderr)
  const replies = proc.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(replies.map(r => r.id), [1,2,3])
  assert.equal(replies[0].result.serverInfo.name, 'agentplace')
  const tools = replies[1].result.tools
  assert.deepEqual(tools.map(t => t.name), ['read_canvas','inspect_pixel','prepare_painting'])
  assert.deepEqual(tools[2].inputSchema.required, ['strokes','wallet','maxAP'])
  assert.deepEqual(replies[2].result, {})
})

const strokes = [{x:0,y:0,color:0}, {x:99,y:99,color:255}]
test('a stroke encodes a 1-based token ID and an 8-bit color', () => {
  assert.equal(palette.length,256)
  assert.deepEqual([...packStrokes(strokes)], [0,1,0,39,16,255])
  assert.throws(() => validate([strokes[0],strokes[0]]), /Duplicate/)
  for (const invalid of [{x:100},{y:-1},{color:256},{x:0.1}]) {
    assert.throws(() => validate([{...strokes[0], ...invalid}]), /Invalid/)
  }
})

test('review payload preserves wallet, quote, challenge and pixels', () => {
  const meta = [config.contract, String(step), ['1200','3'], '42']
  const plan = decodePlan(encodePlan(strokes,meta))
  assert.deepEqual(plan, {address:config.contract,limit:step,ticket:[1200n,3n],answer:42n,strokes})
})

test('a painted pixel with index 0 is distinct from a blank pixel', async () => {
  const board = {
    async totalSupply(){return 1n},
    async readPixels(first,length,{blockTag}){
      assert.equal(blockTag,123)
      return Array.from({length},(_,i)=>({count:first+i===4?1n:0n,color:0n}))
    }
  }
  const pixels = await getPixels(board,123)
  assert.equal(pixels.length,10000)
  assert.deepEqual(pixels[3],{count:1,color:0})
  assert.equal(pixels[4].count,0)
  await assert.rejects(getPixels({...board,readPixels:async()=>[]},123),/Incomplete/)
})

test('gas reserve respects available ETH and rejects an unaffordable estimate', async () => {
  const rpc = {getFeeData:async()=>({maxFeePerGas:2n}), getBalance:async()=>400000n}
  const plan = await gasPlan(rpc,config.contract,100000n,step,1)
  assert.equal(plan.gasLimit,200000n)
  assert.equal(plan.reduced,true)
  await assert.rejects(gasPlan(rpc,config.contract,200001n,step,1),/Insufficient ETH/)
})
