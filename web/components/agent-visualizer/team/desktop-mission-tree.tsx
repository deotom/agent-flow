'use client'

import {memo,useCallback,useId,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react'
import type {MissionLink,MissionNode,MissionStage,MissionView} from '@/lib/mission-model'
import type {OfficeAppearance} from '@/lib/office-types'
import {OfficeAvatarPortrait} from '../office/office-avatar-portrait'

type Tone='working'|'running'|'thinking'|'waiting'|'queued'|'sent'|'done'|'failed'|'idle'
type Motion='full'|'low'|'off'
/** Props shared by the narrow tree and the wide DAG. */
export interface DesktopMissionGraphProps{
  mission:MissionView
  selected:string|null
  live:boolean
  motion?:Motion
  visible?:boolean
  atlas:CanvasImageSource|null
  appearanceFor:(id:string)=>OfficeAppearance|undefined
  onSelect:(id:string|null)=>void
  embedded?:boolean
  hideAlert?:boolean
}

const RUNTIME_LABEL:Record<string,string>={claude:'Claude',codex:'Codex',gemini:'Gemini',copilot:'Copilot',cursor:'Cursor'}
/** Edge colours per delivery stage; matches the approved Graph tab design. */
export const STAGE_COLOR:Record<MissionStage,string>={
  working:'#eebd76',waiting:'#ffb45e',queued:'#c6b89f',sent:'#b9b2dc',received:'#b8d48a',
  failed:'#f2ab95',discarded:'#8f8675',cancelled:'#8f8675',unknown:'#8f8675',
}
export const LIVE_STAGES:ReadonlySet<MissionStage>=new Set(['working','waiting','sent'])

export function missionStatus(node:MissionNode,stage:MissionStage|undefined):{label:string;tone:Tone}{
  if(node.status==='waiting_approval'||node.status==='waiting_input')return {label:'Needs you',tone:'waiting'}
  if(node.status==='failed'||stage==='failed')return {label:'Failed',tone:'failed'}
  if(stage==='cancelled'||stage==='discarded')return {label:stage==='cancelled'?'Cancelled':'Discarded',tone:'idle'}
  if(node.role!=='worker'&&node.summary.waiting>0)return {label:`${node.summary.waiting} Needs you`,tone:'waiting'}
  if(node.status==='thinking')return {label:'Thinking',tone:'thinking'}
  if(node.status==='running'||node.status==='background')return {label:node.role==='worker'?'Running':node.activity==='delegate'||node.summary.working?'Delegating':'Working',tone:node.role==='worker'?'running':'working'}
  if(node.status==='done'){
    if(stage==='queued')return {label:'Queued',tone:'queued'}
    if(stage==='sent')return {label:'Sent ↗',tone:'sent'}
    return {label:'Done',tone:'done'}
  }
  return {label:'Idle',tone:'idle'}
}

/** Delivery track: work → done → sent → ack. */
function trackFor(stage:MissionStage|undefined):Array<'off'|'active'|'wait'|'done'|'sent'>{
  switch(stage){
    case 'working':return ['active','off','off','off']
    case 'waiting':return ['wait','off','off','off']
    case 'queued':return ['done','active','off','off']
    case 'sent':return ['done','done','sent','off']
    case 'received':return ['done','done','done','done']
    default:return ['off','off','off','off']
  }
}

export function doingIcon(node:MissionNode):string{
  if(node.attention==='waiting')return '!'
  if(node.attention==='failed')return '✕'
  switch(node.activity){
    case 'command':return '$'
    case 'edit':return '</>'
    case 'search':return '⌕'
    case 'delegate':return '⑂'
    case 'compacting':return '⟳'
    case 'thinking':return '›'
    case 'tool':return 'fn'
    default:return node.role==='lead'?'⑂':'›'
  }
}

/** Plain-language form of the mission's code-style status line. */
export function humanStatus(line:string):string{
  return line.replace(/^[$›]\s*/,'')
    .replace(/^await you\(\) \/\/ approval$/,'Needs approval')
    .replace(/^await you\(\) \/\/ answer$/,'Needs your answer')
    .replace(/^sent \/\/ await ack$/,'Result sent · awaiting lead')
    .replace(/^throw \/\/ failed$/,'Failed')
    .replace(/^done \/\/ /,'Done · ')
    .replace(/ \/\/ /g,' · ')
}

interface Edge{id:string;d:string;color:string;stage:MissionStage;alert:boolean;port:[number,number];comet:Array<[number,number]>|null;len:number}
interface Layout{w:number;h:number;trunks:Array<{id:string;d:string;live:boolean}>;edges:Edge[]}

export function resample(poly:Array<[number,number]>,n:number){
  const seg=[0]
  for(let i=1;i<poly.length;i++)seg.push(seg[i-1]+Math.hypot(poly[i][0]-poly[i-1][0],poly[i][1]-poly[i-1][1]))
  const total=seg[seg.length-1]||1,out:Array<[number,number]>=[]
  for(let k=0;k<=n;k++){
    const target=k/n*total
    let i=1
    while(i<seg.length-1&&seg[i]<target)i++
    const t=(target-seg[i-1])/((seg[i]-seg[i-1])||1)
    out.push([poly[i-1][0]+(poly[i][0]-poly[i-1][0])*t,poly[i-1][1]+(poly[i][1]-poly[i-1][1])*t])
  }
  return {pts:out,len:total}
}

/**
 * Measures rendered cards and routes one shared trunk per parent with short
 * coloured branches into each child, so sibling edges never stack.
 */
function measure(canvas:HTMLElement,mission:MissionView):Layout|null{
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
  const trunks:Layout['trunks']=[],edges:Edge[]=[]
  for(const [from,links] of groups){
    const p=rect.get(from)!
    const tx=Math.round(p.left-box.left+16)+.5
    const top=p.bottom-box.top
    const rows=links.map(link=>{const r=rect.get(link.to)!;return {link,y:r.top-box.top+Math.min(22,r.height/2),x:r.left-box.left-2}}).sort((a,b)=>a.y-b.y)
    const last=rows[rows.length-1]
    trunks.push({id:from,d:`M${tx} ${top.toFixed(1)}V${(last.y-7).toFixed(1)}`,live:rows.some(row=>LIVE_STAGES.has(row.link.stage))})
    for(const {link,x,y} of rows){
      const color=STAGE_COLOR[link.stage]
      const d=`M${tx} ${(y-7).toFixed(1)}Q${tx} ${y.toFixed(1)} ${(tx+7).toFixed(1)} ${y.toFixed(1)}H${x.toFixed(1)}`
      const poly:Array<[number,number]>=[[tx,top],[tx,y-7],[tx+2,y-2],[tx+7,y],[x,y]]
      const live=LIVE_STAGES.has(link.stage)
      const {pts,len}=resample(link.stage==='sent'?[...poly].reverse():poly,16)
      edges.push({id:link.to,d,color,stage:link.stage,alert:link.alert==='waiting',port:[tx,y],comet:live?pts:null,len})
    }
  }
  return {w:box.width,h:box.height,trunks,edges}
}

export function findAttention(mission:MissionView):MissionNode|undefined{
  let found:MissionNode|undefined
  for(const node of mission.nodes.values()){
    if(node.attention==='waiting')return node
    if(node.attention==='failed')found??=node
  }
  return found
}

/** Delegation tree, selection spotlight and the most urgent agent. */
export function useMissionGraph(mission:MissionView,selected:string|null){
  const linkTo=useMemo(()=>new Map(mission.links.map(link=>[link.to,link])),[mission])
  const {roots,children}=useMemo(()=>{
    const children=new Map<string,MissionNode[]>(),roots:MissionNode[]=[]
    for(const node of mission.nodes.values()){
      const parent=linkTo.get(node.id)?.from
      if(!parent){roots.push(node);continue}
      const siblings=children.get(parent)??[]
      siblings.push(node)
      children.set(parent,siblings)
    }
    return {roots,children}
  },[mission,linkTo])

  // Spotlight: the selected agent, its delegation chain up, and its whole sub-team down.
  const chain=useMemo(()=>{
    if(!selected||!mission.nodes.has(selected))return null
    const set=new Set<string>()
    for(let id:string|undefined=selected;id;id=linkTo.get(id)?.from)set.add(id)
    const down=(id:string)=>{for(const kid of children.get(id)??[]){set.add(kid.id);down(kid.id)}}
    down(selected)
    return set
  },[selected,mission,linkTo,children])

  const attention=useMemo(()=>findAttention(mission),[mission])

  return {linkTo,roots,children,chain,attention}
}

/** Re-measures the connector overlay on mission changes and (rAF-throttled) canvas resizes. */
export function useFlowLayout<T>(mission:MissionView,measureCanvas:(canvas:HTMLElement,mission:MissionView)=>T|null):{canvas:RefObject<HTMLDivElement|null>;layout:T|null}{
  const canvas=useRef<HTMLDivElement>(null)
  const [layout,setLayout]=useState<T|null>(null)
  const relayout=useCallback(()=>{
    const el=canvas.current
    if(!el)return
    const next=measureCanvas(el,mission)
    setLayout(prev=>JSON.stringify(prev)===JSON.stringify(next)?prev:next)
  },[mission,measureCanvas])
  useLayoutEffect(()=>{
    relayout()
    const el=canvas.current
    if(!el||typeof ResizeObserver==='undefined')return
    let frame=0
    const observer=new ResizeObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(relayout)})
    observer.observe(el)
    return()=>{observer.disconnect();cancelAnimationFrame(frame)}
  },[relayout])
  return {canvas,layout}
}

/** One uniquely named keyframe set per comet, so it follows the measured path with transforms only. */
export function cometKeyframes(prefix:string,comets:ReadonlyArray<{comet:Array<[number,number]>|null}>):string{
  return comets.map((edge,i)=>`@keyframes ${prefix}${i}{${edge.comet!.map((p,k,all)=>
    `${(k/(all.length-1)*100).toFixed(1)}%{transform:translate3d(${p[0].toFixed(1)}px,${p[1].toFixed(1)}px,0);opacity:${k===0||k===all.length-1?0:1}}`).join('')}}`).join('\n')
}

/** Seconds per comet pass: longer paths take longer, within a readable range. */
export const cometSeconds=(edge:{len:number;stage:MissionStage})=>Math.max(1.1,Math.min(2.4,edge.len/70))*(edge.stage==='waiting'?.85:1)

/** Smooth scrolling only when motion is allowed by the app setting and the OS. */
export function prefersSmoothScroll(motion:Motion|undefined):boolean{
  if(motion==='off')return false
  return typeof matchMedia!=='function'||!matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function revealNode(canvas:HTMLElement|null,id:string,smooth=true){
  const escaped=typeof CSS!=='undefined'&&CSS.escape?CSS.escape(id):id.replace(/["\\]/g,'\\$&')
  canvas?.querySelector<HTMLElement>(`[data-flow-node="${escaped}"]`)?.scrollIntoView({block:'nearest',behavior:smooth?'smooth':'auto'})
}

/** Status tone, accessible name and active effect of one agent card. */
export function cardState(node:MissionNode,link:MissionLink|undefined,parent:MissionNode|undefined,live:boolean){
  const {label,tone}=missionStatus(node,link?.stage)
  const description=[node.name,live?label:`Last known: ${label}`,parent?`reports to ${parent.name}`:'',node.collapsed?`${node.hiddenChildren} hidden`:''].filter(Boolean).join(', ')
  const busy=live&&(tone==='running'||tone==='working'||tone==='thinking')
  const fx=!live?undefined:node.attention==='waiting'?'waiting':node.activity==='edit'?'edit':node.role==='lead'&&busy?'lead':undefined
  return {label,tone,description,busy,fx}
}

export const DesktopMissionTree=memo(function DesktopMissionTree({mission,selected,live,motion='full',visible=true,atlas,appearanceFor,onSelect,embedded=false,hideAlert=false}:DesktopMissionGraphProps) {
  const uid=useId().replace(/[^a-zA-Z0-9]/g,'')
  const {linkTo,roots,children,chain,attention}=useMissionGraph(mission,selected)
  const {canvas,layout}=useFlowLayout<Layout>(mission,measure)

  const animate=live&&motion!=='off'
  // Keyframes depend only on measured geometry, so clock-driven renders reuse them.
  const comets=useMemo(()=>animate&&layout?layout.edges.filter(edge=>edge.comet):[],[animate,layout])
  const keyframes=useMemo(()=>cometKeyframes(`afc${uid}`,comets),[uid,comets])

  const jump=(id:string)=>{
    onSelect(id)
    revealNode(canvas.current,id,prefersSmoothScroll(motion))
  }

  const card=(node:MissionNode)=>{
    const link=linkTo.get(node.id),parent=link&&mission.nodes.get(link.from)
    const {label,tone,description,busy,fx}=cardState(node,link,parent,live)
    const appearance=appearanceFor(node.id)
    const dim=chain?!chain.has(node.id):false
    if(node.collapsed)return <button type="button" className="af-flow-chip" data-flow-node={node.id} data-dim={dim||undefined}
      aria-pressed={selected===node.id} aria-label={description} onClick={()=>onSelect(selected===node.id?null:node.id)}>
      <span className="af-flow-chip-left"><span className="af-flow-role" data-role="sublead">Sub-lead</span><span className="af-flow-name">{node.name}</span></span>
      <span className="af-flow-chip-badge">+{node.hiddenChildren} settled ✓</span>
    </button>
    const [runtime,model]=(node.modelLine??'').split('::')
    const track=node.role==='lead'?null:trackFor(link?.stage)
    const ctx=node.context&&node.context.max>0?Math.round(node.context.used/node.context.max*100):null
    return <button type="button" className="af-flow-card" data-flow-node={node.id} data-role={node.role} data-tone={tone}
      data-fx={fx} data-dim={dim||undefined} data-chain={chain?.has(node.id)||undefined}
      aria-pressed={selected===node.id} aria-label={description}
      title={[description,node.modelLine?.replace('::',' · '),node.statusLine].filter(Boolean).join('\n')}
      onClick={()=>onSelect(selected===node.id?null:node.id)}>
      <span className="af-flow-aura" aria-hidden="true"/>
      <span className="af-flow-top">
        <span className="af-flow-avatar" data-fx={busy&&node.role==='lead'?'delegate':undefined}>
          {busy&&node.role==='lead'&&<span className="af-flow-rotor" aria-hidden="true"/>}
          {busy&&tone==='thinking'&&<span className="af-flow-orbit" aria-hidden="true"/>}
          {appearance?<OfficeAvatarPortrait appearance={appearance} avatarArt={atlas} runtime={node.runtime} size={34}/>:
            <span className="af-flow-initial" aria-hidden="true">{node.name.trim().slice(0,1)}</span>}
        </span>
        <span className="af-flow-head">
          <span className="af-flow-name-line">
            {node.role!=='worker'&&<span className="af-flow-role" data-role={node.role}>{node.role==='lead'?'Lead':'Sub-lead'}</span>}
            <span className="af-flow-name">{node.name}</span>
          </span>
          <span className="af-flow-model">{[runtime&&runtime!=='agent'&&(RUNTIME_LABEL[runtime]??runtime),model&&model!=='unknown'?model:'',node.role==='sublead'?`${node.summary.children} workers`:''].filter(Boolean).join(' · ')||' '}</span>
        </span>
        <span className="af-flow-status" data-tone={tone}>{label}</span>
      </span>
      <span className="af-flow-doing" data-tone={node.attention??(tone==='sent'?'sent':node.activity==='edit'?'edit':undefined)} data-fx={busy&&node.activity==='command'?'command':undefined}>
        <span className="af-flow-doing-icon" aria-hidden="true">{doingIcon(node)}</span>
        <span className="af-flow-doing-text">{humanStatus(node.statusLine)}</span>
        {busy&&node.activity==='command'&&<span className="af-flow-eq" aria-hidden="true"><i/><i/><i/></span>}
        {busy&&node.activity==='edit'&&<span className="af-flow-codebars" aria-hidden="true"><i/><i/><i/></span>}
      </span>
      {(ctx!==null||track)&&<span className="af-flow-foot">
        <span className="af-flow-meta">{ctx!==null&&<span className="af-flow-ctx">CTX <span className="af-flow-ctx-bar"><i style={{transform:`scaleX(${Math.min(1,ctx/100)})`}}/></span> {ctx}%</span>}</span>
        {track&&<span className="af-flow-track" aria-hidden="true">{track.map((s,i)=><i key={i} data-s={s}/>)}</span>}
      </span>}
    </button>
  }
  const branch=(nodes:MissionNode[],depth:number)=><div className="af-flow-branch" data-depth={Math.min(depth,3)}>
    {nodes.map(node=><div key={node.id} className="af-flow-item">
      {card(node)}
      {!node.collapsed&&children.has(node.id)&&branch(children.get(node.id)!,depth+1)}
    </div>)}
  </div>

  const inner=<>
    {!hideAlert&&attention&&<div className="af-flow-alert" data-tone={attention.attention} role="status">
      <span className="af-flow-alert-msg"><span className="af-flow-alert-badge" aria-hidden="true">!</span>
        <span className="af-flow-alert-text"><strong>{attention.name}</strong> · {attention.attention==='waiting'?humanStatus(attention.statusLine):'Failed'}</span></span>
      <button type="button" className="af-flow-jump" onClick={()=>jump(attention.id)}>Jump</button>
    </div>}
    <div className="af-flow-canvas" ref={canvas}>
      {layout&&<svg className="af-flow-svg" aria-hidden="true">
        <defs>{Object.entries(STAGE_COLOR).map(([stage,color])=><marker key={stage} id={`afm${uid}${stage}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
          <path d="M1 1.5 8.5 5 1 8.5z" fill={color}/></marker>)}</defs>
        {layout.trunks.map(trunk=><path key={trunk.id} d={trunk.d} fill="none" stroke={trunk.live?'#6e6249':'#4a4637'} strokeWidth="1.6" strokeLinecap="round" data-dim={chain&&!chain.has(trunk.id)||undefined}/>)}
        {layout.edges.map(edge=><g key={edge.id} data-dim={chain&&!chain.has(edge.id)||undefined}>
          {edge.alert&&<path d={edge.d} fill="none" stroke={edge.color} strokeOpacity=".22" strokeWidth="7" strokeLinecap="round"/>}
          <path d={edge.d} fill="none" stroke={edge.color} strokeWidth={edge.alert?2.2:1.8} strokeOpacity={edge.stage==='received'?.6:.95} strokeLinecap="round"
            strokeDasharray={edge.stage==='sent'?'5 4':edge.stage==='queued'?'2 4':undefined}
            markerEnd={edge.stage==='received'||edge.stage==='sent'?undefined:`url(#afm${uid}${edge.stage})`}/>
        </g>)}
      </svg>}
      {layout&&<div className="af-flow-fx" aria-hidden="true">
        {layout.edges.map(edge=><span key={edge.id} className="af-flow-port" data-live={animate&&LIVE_STAGES.has(edge.stage)||undefined}
          style={{['--port-at' as string]:`translate(${edge.port[0]}px,${edge.port[1]}px)`,transform:'var(--port-at)',background:edge.color,boxShadow:`0 0 7px ${edge.color}`}}/>)}
        {comets.map((edge,i)=>{
          const dur=cometSeconds(edge)
          const stagger=-((i*.37)%1)*dur
          return [0,.07,.14].map((dt,b)=><span key={`${edge.id}-${b}`} className="af-flow-comet" data-bead={b}
            style={{background:b===0?'#fff7e6':edge.color,color:edge.color,animation:`afc${uid}${i} calc(${dur.toFixed(2)}s * var(--jv-speed, 1)) linear infinite`,animationDelay:`calc(${(stagger+dt).toFixed(2)}s * var(--jv-speed, 1))`}}/>)
        })}
      </div>}
      {keyframes&&<style>{keyframes}</style>}
      <div className="af-flow-col">
        {roots.map(root=><div key={root.id} className="af-flow-item">
          {card(root)}
          {!root.collapsed&&children.has(root.id)&&branch(children.get(root.id)!,1)}
        </div>)}
      </div>
    </div>
  </>

  return embedded
    ? <div className="af-flow-embed" data-animate={animate} data-paused={!visible||undefined}>{inner}</div>
    : <section className="af-flow-scroll" aria-label="Team relationships" tabIndex={0} data-animate={animate} data-paused={!visible||undefined}>{inner}</section>
})
