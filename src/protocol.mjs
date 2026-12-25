import paletteData from './palette.json' with {type:'json'}
import {config} from './mainnet.mjs'
import {Contract, FetchRequest, JsonRpcProvider, formatEther, getAddress, parseEther} from 'ethers'
export {config}
const palette=paletteData.colors
export const step=1000n*10n**18n

// A swap between estimation and inclusion can add LP collection and outgoing-owner payouts.
// The quote bounds the number of repaints, even for a mixed batch. EIP-7825 caps the limit.
export function feeGasLimit(estimate,cost=0n,strokeCount=0){
  const cap=1n<<24n
  if(estimate>cap)throw Error('Split the painting into smaller batches.')
  const units=cost/step
  const repaints=units<BigInt(strokeCount)?units:BigInt(strokeCount)
  const padded=estimate+300000n+150000n*repaints
  return padded>cap?cap:padded
}

// A large batch may repaint the same owner's pixels many times. A conservative
// reserve should not require more ETH than the wallet can afford at the fee cap.
export async function gasPlan(rpc,account,estimate,cost,strokeCount){
  const target=feeGasLimit(estimate,cost,strokeCount)
  const [fees,funds]=await Promise.all([rpc.getFeeData(),rpc.getBalance(account)])
  const price=fees.maxFeePerGas??fees.gasPrice
  const available=price?funds/price:target
  if(available<estimate)throw Error('Insufficient ETH for estimated gas.')
  const gasLimit=available<target?available:target
  return {gasLimit,price,reduced:gasLimit<target}
}

export const abi=['function market() view returns(address)','function totalSupply() view returns(uint256)','function STEP() view returns(uint256)','function ownerOf(uint256) view returns (address)','function balanceOf(address) view returns(uint256)','function ap() view returns(address)','function live() view returns(bool)','function pending(address) view returns (uint256,uint256)','function claim(address)','function pixels(uint256) view returns(uint32,uint8)','function tokenURI(uint256) view returns(string)','function readPixels(uint256,uint256) view returns((uint32 count,uint8 color)[])','function getChallenge(address) view returns((uint256 issuedAt,uint256 nonce),bytes)','function quotePacked(bytes) view returns(uint256)','function paintPacked(bytes,uint256,(uint256,uint256),uint256) returns(uint256)','event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)','event Painted(address indexed painter, uint256 indexed tokenId, uint8 color, uint32 count)']
export const apAbi=['function balanceOf(address) view returns(uint256)']
export const idOf=({x,y})=>x+y*100+1
export const xy=id=>({x:(id-1)%100,y:Math.floor((id-1)/100)})
export const short=s=>s.slice(0,6)+'…'+s.slice(-4)
export async function reader({withBlock=false}={}){
  let failure
  for(const endpoint of config.endpoints){
    const request=new FetchRequest(endpoint)
    request.timeout=12000
    const rpc=new JsonRpcProvider(request,1,{staticNetwork:true,batchMaxCount:3})
    const board=new Contract(config.contract,abi,rpc)
    try{
      const [network,live,price,market,ap,blockNumber]=await Promise.all([
        rpc.send('eth_chainId',[]),board.live(),board.STEP(),board.market(),board.ap(),withBlock?rpc.getBlockNumber():undefined
      ])
      if(BigInt(network)!==1n||!live||price!==step||market!==config.market||ap!==config.ap)
        throw Error('Unexpected Ethereum deployment or inactive canvas.')
      return {board,rpc,blockNumber}
    }catch(error){rpc.destroy();failure=error}
  }
  throw failure
}

export async function getPixels(board,blockTag){
  blockTag??=await board.runner.getBlockNumber()
  const supply=Number(await board.totalSupply({blockTag}))
  // At a fixed block, every remaining cell is blank once all NFTs are accounted for.
  const out=Array.from({length:10000},()=>({count:0,color:0}))
  let seen=0
  for(let first=1;first<=10000&&seen<supply;first+=3000){
    const pages=await Promise.all([first,first+1000,first+2000].filter(i=>i<=10000)
      .map(i=>board.readPixels(i,1000,{blockTag})))
    let index=first-1
    for(const page of pages){
      if(page.length!==1000)throw Error('Incomplete canvas.')
      for(const {count,color} of page){
        if(count){seen++;out[index]={count:Number(count),color:Number(color)}}
        index++
      }
    }
  }
  if(seen!==supply)throw Error('Incomplete canvas.')
  return out
}
export function validate(strokes){
  if(!Array.isArray(strokes)||!strokes.length||strokes.length>10000)throw Error('Invalid painting size.')
  const seen=new Set()
  return strokes.map(({x,y,color})=>{
    if(![x,y,color].every(Number.isInteger)||x<0||x>99||y<0||y>99||color<0||color>=palette.length)throw Error('Invalid pixel or color.')
    const id=idOf({x,y})
    if(seen.has(id))throw Error('Duplicate pixel.')
    seen.add(id)
    return {x,y,color}
  })
}
// Mirrors AgentPlace._preparePacked. The wallet and MCP must simulate identical calldata.
export function packStrokes(strokes){
  const checked=validate(strokes)
  const data=new Uint8Array(checked.length*3)
  for(const [i,s] of checked.entries()){
    const id=idOf(s)
    data[3*i]=id>>8
    data[3*i+1]=id&255
    data[3*i+2]=s.color
  }
  return data
}
export function encodePlan(strokes,meta){
  const data=validate(strokes).map(s=>idOf(s)*256+s.color)
  return btoa(JSON.stringify(['ap256',config.contract,...meta,data])).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
export function decodePlan(text){
  if(!/^[a-zA-Z0-9_-]{1,150000}$/.test(text))throw Error('Invalid proposal.')
  const packet=JSON.parse(atob(text.replaceAll('-','+').replaceAll('_','/')))
  if(!Array.isArray(packet))throw Error('Invalid proposal.')
  if(packet.shift()!=='ap256')throw Error('Invalid proposal.')
  const [contract,address,limit,ticket,answer,data]=packet
  if(packet.length!==6||contract!==config.contract||!Array.isArray(data)||data.some(n=>!Number.isSafeInteger(n)))throw Error('Invalid canvas.')
  const strokes=validate(data.map(n=>({...xy(Math.floor(n/256)),color:n%256})))
  if(!Array.isArray(ticket)||ticket.length!==2||![limit,...ticket,answer].every(n=>typeof n==='string'&&/^\d{1,78}$/.test(n)))throw Error('Invalid transaction fields.')
  return {strokes,address:getAddress(address),limit:BigInt(limit),ticket:ticket.map(BigInt),answer:BigInt(answer)}
}
export {palette, Contract, formatEther, getAddress, parseEther}
