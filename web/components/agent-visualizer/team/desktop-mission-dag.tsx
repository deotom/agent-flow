'use client'

import {memo,useId,useLayoutEffect,useMemo,useState} from 'react'
import type {MissionNode,MissionStage,MissionView} from '@/lib/mission-model'
import {OfficeAvatarPortrait} from '../office/office-avatar-portrait'
import {LIVE_STAGES,STAGE_COLOR,cardState,cometKeyframes,cometSeconds,doingIcon,humanStatus,prefersSmoothScroll,resample,revealNode,useFlowLayout,useMissionGraph,type DesktopMissionGraphProps} from './desktop-mission-tree'

const WIDE_ENTER=900,WIDE_EXIT=860

/** Hysteresis keeps a resize near the threshold from flapping; a hidden (0px) pane keeps its layout. */
export const isWideGraph=(width:number,wide:boolean)=>width>0?width>=(wide?WIDE_EXIT:WIDE_ENTER):wide

/** Tracks whether the graph area is wide enough for the DAG. Starts narrow, so SSR renders the tree. */
export function useWideGraph(){
  const [element,setElement]=useState<HTMLElement|null>(null)
  const [wide,setWide]=useState(false)
  useLayoutEffect(()=>{
    if(!element)return
    const check=()=>setWide(previous=>isWideGraph(element.clientWidth,previous))
    check()
    if(typeof ResizeObserver==='undefined')return
    let frame=0
    const observer=new ResizeObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(check)})
    observer.observe(element)
    return()=>{observer.disconnect();cancelAnimationFrame(frame)}
  },[element])
  return [setElement,wide] as const
}

/** Source port height on the parent's right edge: sibling `index` of `count`, ordered top to bottom. */
export const fanPortY=(top:number,height:number,index:number,count:number)=>top+height*(.22+.56*(count===1?.5:index/(count-1)))

type Point=[number,number]
interface Edge{id:string;d:string;color:string;stage:MissionStage;alert:boolean;port:Point;comet:Point[]|null;len:number}
interface Layout{w:number;h:number;edges:Edge[]}

function bezier(p0:Point,p1:Point,p2:Point,p3:Point,n:number):Point[]{
  return Array.from({length:n+1},(_,i)=>{
    const t=i/n,m=1-t
    const at=(axis:0|1)=>m*m*m*p0[axis]+3*m*m*t*p1[axis]+3*m*t*t*p2[axis]+t*t*t*p3[axis]
    return [at(0),at(1)]
  })
}

/** Measures rendered cards and curves each link from the parent's right edge to the child's left-middle. */
function measureDag(canvas:HTMLElement,mission:MissionView):Layout|null{
  const box=canvas.getBoundingClientRect()
  if(!box.width||!box.height)return null
  const rect=new Map<string,DOMRect>()
  canvas.querySelectorAll<HTMLElement>('[data-flow-node]').forEach(el=>rect.set(el.dataset.flowNode!,el.getBoundingClientRect()))
  const groups=new Map<string,typeof mission.links>()
  for(const link of mission.links){
    if(!rect.has(link.from)||!rect.has(link.to))continue
    const list=groups.get(link.from)??[]
    list.push(link)
    groups.set(link.from,list)
  }
  const edges:Edge[]=[]
  for(const [from,links] of groups){
    const p=rect.get(from)!
    const rows=links.map(link=>{const r=rect.get(link.to)!;return {link,x:r.left-box.left-2,y:r.top-box.top+r.height/2}}).sort((a,b)=>a.y-b.y)
    rows.forEach(({link,x,y},i)=>{
      const start:Point=[p.right-box.left,fanPortY(p.top-box.top,p.height,i,rows.length)]
      const reach=Math.max(14,(x-start[0])*.5)
      const c1:Point=[start[0]+reach,start[1]],c2:Point=[x-reach,y],end:Point=[x,y]
      const at=(point:Point)=>`${point[0].toFixed(1)} ${point[1].toFixed(1)}`
      const d=`M${at(start)}C${at(c1)} ${at(c2)} ${at(end)}`
      let comet:Point[]|null=null,len=0
      if(LIVE_STAGES.has(link.stage)){
        const curve=bezier(start,c1,c2,end,32)
        // A sent result travels back up, child to parent.
        const path=resample(link.stage==='sent'?curve.reverse():curve,20)
        comet=path.pts
        len=path.len
      }
      edges.push({id:link.to,d,color:STAGE_COLOR[link.stage],stage:link.stage,alert:link.alert==='waiting',port:start,comet,len})
    })
  }
  return {w:box.width,h:box.height,edges}
}

/** Wide layout of the desktop Graph tab: one column per delegation depth, lead on the left. */
export const DesktopMissionDag=memo(function DesktopMissionDag({mission,selected,live,motion='full',visible=true,atlas,appearanceFor,onSelect,embedded=false,hideAlert=false}:DesktopMissionGraphProps){
  const uid=useId().replace(/[^a-zA-Z0-9]/g,'')
  const {linkTo,roots,children,chain,attention}=useMissionGraph(mission,selected)
  const {canvas,layout}=useFlowLayout<Layout>(mission,measureDag)

  // Depth-first, so siblings stay together in their parent's order and curves do not cross.
  const columns=useMemo(()=>{
    const columns:MissionNode[][]=[]
    const walk=(node:MissionNode,depth:number)=>{
      (columns[depth]??=[]).push(node)
      if(!node.collapsed)for(const kid of children.get(node.id)??[])walk(kid,depth+1)
    }
    for(const root of roots)walk(root,0)
    return columns
  },[roots,children])

  const animate=live&&motion!=='off'
  const comets=useMemo(()=>animate&&layout?layout.edges.filter(edge=>edge.comet):[],[animate,layout])
  const keyframes=useMemo(()=>cometKeyframes(`afd${uid}-`,comets),[uid,comets])
  const dimmed=(id:string)=>chain&&!chain.has(id)||undefined

  const jump=(id:string)=>{
    onSelect(id)
    revealNode(canvas.current,id,prefersSmoothScroll(motion))
  }

  const card=(node:MissionNode)=>{
    const link=linkTo.get(node.id),parent=link&&mission.nodes.get(link.from)
    const {label,tone,description,busy,fx}=cardState(node,link,parent,live)
    const toggle=()=>onSelect(selected===node.id?null:node.id)
    if(node.collapsed)return <button key={node.id} type="button" className="af-flow-chip af-dag-chip" data-flow-node={node.id} data-dim={dimmed(node.id)}
      aria-pressed={selected===node.id} aria-label={description} title={description} onClick={toggle}>
      <span className="af-flow-chip-left"><span className="af-flow-role" data-role="sublead">Sub-lead</span><span className="af-flow-name">{node.name}</span></span>
      <span className="af-flow-chip-badge">+{node.hiddenChildren} settled ✓</span>
    </button>
    const appearance=appearanceFor(node.id)
    // A lead or sub-lead has no request of its own here: report the ones waiting below it.
    const rollup=tone==='waiting'&&!node.attention
    const doingTone=rollup?'waiting':node.attention??(tone==='sent'?'sent':node.activity==='edit'?'edit':undefined)
    return <button key={node.id} type="button" className="af-flow-card af-dag-card" data-flow-node={node.id} data-role={node.role} data-tone={tone}
      data-fx={fx} data-dim={dimmed(node.id)} data-chain={chain?.has(node.id)||undefined}
      aria-pressed={selected===node.id} aria-label={description}
      title={[description,node.modelLine?.replace('::',' · '),node.statusLine].filter(Boolean).join('\n')}
      onClick={toggle}>
      <span className="af-flow-aura" aria-hidden="true"/>
      <span className="af-flow-top">
        <span className="af-flow-avatar" data-fx={busy&&node.role==='lead'?'delegate':undefined}>
          {busy&&node.role==='lead'&&<span className="af-flow-rotor" aria-hidden="true"/>}
          {busy&&tone==='thinking'&&<span className="af-flow-orbit" aria-hidden="true"/>}
          {appearance?<OfficeAvatarPortrait appearance={appearance} avatarArt={atlas} runtime={node.runtime} size={22}/>:
            <span className="af-flow-initial" aria-hidden="true">{node.name.trim().slice(0,1)}</span>}
        </span>
        <span className="af-flow-head">
          <span className="af-flow-name">{node.name}</span>
          {node.role!=='worker'&&<span className="af-flow-role" data-role={node.role}>{node.role==='lead'?'Lead':'Sub-lead'}</span>}
        </span>
      </span>
      <span className="af-flow-doing" data-tone={doingTone} data-fx={busy&&!rollup&&node.activity==='command'?'command':undefined}>
        <span className="af-flow-doing-icon" aria-hidden="true">{rollup?'!':doingIcon(node)}</span>
        <span className="af-flow-doing-text">{rollup?label:humanStatus(node.statusLine)}</span>
        {busy&&!rollup&&node.activity==='command'&&<span className="af-flow-eq" aria-hidden="true"><i/><i/><i/></span>}
        {busy&&!rollup&&node.activity==='edit'&&<span className="af-flow-codebars" aria-hidden="true"><i/><i/><i/></span>}
      </span>
    </button>
  }

  const content=<>
    {!hideAlert&&attention&&<div className="af-flow-alert" data-tone={attention.attention} role="status">
      <span className="af-flow-alert-msg"><span className="af-flow-alert-badge" aria-hidden="true">!</span>
        <span className="af-flow-alert-text"><strong>{attention.name}</strong> · {attention.attention==='waiting'?humanStatus(attention.statusLine):'Failed'}</span></span>
      <button type="button" className="af-flow-jump" onClick={()=>jump(attention.id)}>Jump</button>
    </div>}
    <div className="af-dag-canvas" ref={canvas} style={{gridTemplateColumns:`repeat(${columns.length}, minmax(170px, 240px))`}}>
      {layout&&<svg className="af-flow-svg" aria-hidden="true">
        <defs>{Object.entries(STAGE_COLOR).map(([stage,color])=><marker key={stage} id={`afdm${uid}${stage}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
          <path d="M1 1.5 8.5 5 1 8.5z" fill={color}/></marker>)}</defs>
        {layout.edges.map(edge=><g key={edge.id} data-dim={dimmed(edge.id)}>
          {edge.alert&&<path d={edge.d} fill="none" stroke={edge.color} strokeOpacity=".22" strokeWidth="7" strokeLinecap="round"/>}
          <path d={edge.d} fill="none" stroke={edge.color} strokeWidth={edge.alert?2.2:1.8} strokeOpacity={edge.stage==='received'?.6:.95} strokeLinecap="round"
            strokeDasharray={edge.stage==='sent'?'5 4':edge.stage==='queued'?'2 4':undefined}
            markerEnd={edge.stage==='received'||edge.stage==='sent'?undefined:`url(#afdm${uid}${edge.stage})`}/>
        </g>)}
      </svg>}
      {layout&&<div className="af-flow-fx" aria-hidden="true">
        {comets.map((edge,i)=>{
          const dur=cometSeconds(edge)
          // One cycle early plus a per-bead lag: every bead starts mid-flight, with the small ones trailing the head.
          const start=-((i*.37)%1)*dur-dur
          return <span key={edge.id} className="af-dag-comet" data-dim={dimmed(edge.id)}>
            {[0,.07,.14].map((lag,b)=><span key={b} className="af-flow-comet" data-bead={b}
              style={{background:b===0?'#fff7e6':edge.color,color:edge.color,animation:`afd${uid}-${i} calc(${dur.toFixed(2)}s * var(--jv-speed, 1)) linear infinite`,animationDelay:`calc(${(start+lag).toFixed(2)}s * var(--jv-speed, 1))`}}/>)}
          </span>
        })}
      </div>}
      {/* Source ports sit on the parent's edge, so they are layered above the cards. */}
      {layout&&<div className="af-dag-ports" aria-hidden="true">
        {layout.edges.map(edge=><span key={edge.id} className="af-flow-port af-dag-port" data-dim={dimmed(edge.id)}
          data-live={animate&&LIVE_STAGES.has(edge.stage)&&!dimmed(edge.id)||undefined}
          style={{['--port-at' as string]:`translate(${edge.port[0]}px,${edge.port[1]}px)`,transform:'var(--port-at)',borderColor:edge.color}}/>)}
      </div>}
      {keyframes&&<style>{keyframes}</style>}
      {columns.map((nodes,depth)=><div key={depth} className="af-dag-col" data-depth={depth}>{nodes.map(card)}</div>)}
    </div>
  </>

  return embedded
    ? <div className="af-flow-embed af-dag-embed" data-animate={animate} data-paused={!visible||undefined}>{content}</div>
    : <section className="af-flow-scroll af-dag" aria-label="Team relationships" tabIndex={0} data-animate={animate} data-paused={!visible||undefined}>{content}</section>
})
