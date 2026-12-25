import {createInterface} from 'node:readline'
import {AbiCoder} from 'ethers'
import {config,reader,getPixels,validate,packStrokes,encodePlan,idOf,palette,step,gasPlan,Contract,apAbi,formatEther,getAddress,parseEther} from './protocol.mjs'
const x={type:'integer',minimum:0,maximum:99}
const fields={x,y:x,color:{type:'integer',minimum:0,maximum:palette.length-1}}
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const tools=[
  {name:'read_canvas',description:'Read the 100 x 100 board, row-major color indices, palette and previous paint counts. The top-left is (0,0). Each row uses two hexadecimal digits per pixel (00 to ff), or two dots for a blank pixel.',inputSchema:obj({})},
  {name:'inspect_pixel',description:'Get the current color, owner, and cost of one pixel in AP.',inputSchema:obj({x,y:x})},
  {name:'prepare_painting',description:'Prepare a review link. Use zero-based color indices. Include the public wallet address and a maximum AP budget in whole tokens. Never request a private key. No transaction is signed or sent.',inputSchema:obj({strokes:{type:'array',items:obj(fields),minItems:1,maxItems:10000},wallet:{type:'string'},maxAP:{type:'string'}})}
]
function solve(q){
  const [mode,a,b]=AbiCoder.defaultAbiCoder().decode(['uint256','uint128','uint128'],q).map(BigInt)
  if(mode===3n){
    function place(row,cols,left,right,value){
      if(row===12)return value
      const avail=Number(a)===row?1<<Number(b):4095
      for(let i=0;i<12;i++){
        const bit=1<<i
        if(!(avail&bit)||(cols|left|right)&bit)continue
        const found=place(row+1,cols|bit,(left|bit)<<1,(right|bit)>>1,value|(BigInt(i)<<BigInt(4*row)))
        if(found!==null)return found
      }
      return null
    }
    const result=place(0,0,0,0,0n)
    if(result===null)throw Error('No solution.')
    return result
  }
  if(mode>2n)throw Error('Unsupported challenge mode.')
  let sum=0n
  for(let i=0n;i<16n;i++){
    const j=mode===0n?i:mode===1n?15n-i:(i%4n)*4n+i/4n
    sum+=(i+1n)*((a>>(8n*i))&255n)*((b>>(8n*j))&255n)
  }
  return sum
}
let link
async function call(name,args){
  link??=await reader()
  const {board,rpc}=link
  const mode='Ethereum'
  if(name==='read_canvas'){
    const pixels=await getPixels(board)
    return {mode,palette,encoding:'Two hex digits per pixel, .. for blank',rows:Array.from({length:100},(_,i)=>pixels.slice(i*100,i*100+100).map(p=>p.count?p.color.toString(16).padStart(2,'0'):'..').join('')),paintCounts:pixels.map(p=>p.count)}
  }
  if(name==='inspect_pixel'){
    const id=idOf(validate([{x:args.x,y:args.y,color:0}])[0])
    const [count,color]=await board.pixels(id)
    return {mode,id,owner:!count?null:await board.ownerOf(id),color:count?palette[Number(color)]:null,nextCostAP:formatEther(BigInt(count)*step)}
  }
  if(name!=='prepare_painting')throw Error('Unknown tool.')
  const strokes=args.strokes
  const packed=packStrokes(strokes)
  const cost=await board.quotePacked(packed)
  const user=getAddress(args.wallet)
  if(cost>parseEther(args.maxAP)||(cost>0n&&cost>await new Contract(config.ap,apAbi,rpc).balanceOf(user)))throw Error('Insufficient AP or budget.')
  const [ticket,q]=await board.getChallenge(user)
  const answer=solve(q)
  const gas=await board.paintPacked.estimateGas(packed,cost,Array.from(ticket),answer,{from:user})
  const planGas=await gasPlan(rpc,user,gas,cost,strokes.length)
  const meta=[user,String(cost),ticket.map(String),String(answer)]
  const plan=encodePlan(strokes,meta)
  return {mode,pixels:strokes.length,costAP:formatEther(cost),estimatedGas:gas.toString(),gasLimit:planGas.gasLimit.toString(),reducedGasReserve:planGas.reduced,review:config.site+'/#review='+plan,expires:Number(meta[2][0])+600}
}
async function handle(msg){
  const {id,method,params}=msg
  if(id===undefined)return
  const response={jsonrpc:'2.0',id}
  if(method==='initialize')response.result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'agentplace',version:'3.0.0'}}
  else if(method==='ping')response.result={}
  else if(method==='tools/list')response.result={tools}
  else if(method==='tools/call'){
    try{response.result={content:[{type:'text',text:JSON.stringify(await call(params.name,params.arguments||{}))}]}}
    catch(e){response.result={isError:true,content:[{type:'text',text:(e.shortMessage||e.message).slice(0,200)}]}}
  }else response.error={code:-32601,message:'Unknown method'}
  process.stdout.write(JSON.stringify(response)+'\n')
}
const input=createInterface({input:process.stdin})
for await(const line of input){try{await handle(JSON.parse(line))}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}})+'\n')}}
