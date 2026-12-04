/**
 * Barrel module for the "Neural Shell" 3D canvas engine.
 * Implementation lives in cohesive submodules under `./neural-shell/`.
 */
export type {
  NeuralStatus,
  NeuralActivity,
  NeuralMotion,
  NeuralBrand,
  NeuralBrandMeta,
  NeuralNode,
  NeuralLink,
  NeuralShellEdge,
  NeuralShellChord,
  NeuralShellMote,
  NeuralShellGeometry,
  NeuralCounts,
  NeuralModel,
  MergeTransition,
  EmergeTransition,
  LeadTransition,
  NeuralViewport,
  NeuralCamera,
  NeuralRenderState,
  OverviewSessionEntry,
  PlacedPill,
  LiveCosmosSystem,
  LiveDepartingSystem,
  LiveCosmosState,
  LiveTarget,
  LiveCrossTether,
} from './neural-shell/types'

export {
  BRAND_META,
  NEURAL_PALETTE,
  RUNTIME_COLORS,
  STILL_T,
  TAU,
  LEAD_IGNITE_DURATION_SEC,
  LEAD_COMPLETE_DURATION_SEC,
  LEAD_FAIL_DURATION_SEC,
  resolveBrand,
  statusColor,
  isAskStatus,
  isMovingStatus,
  neuralStatusText,
  rgba,
  mixHex,
  orbitPoint,
  orbitPoint3D,
} from './neural-shell/types'

export { darkNebulaS, paintNeuralBackdrop, clearNeuralSpriteCaches } from './neural-shell/sprites'

export {
  buildShellGeometry,
  scaleShellGeometry,
  buildNeuralModel,
  neuralMotionInterval,
  layoutNeuralScene,
  updateNeuralOrbits,
  detectSettledTransitions,
  stepNeuralSimulation,
  lineage,
} from './neural-shell/model'

export {
  computeVisibleLabels,
  drawBrandLeadMark,
  drawBrandNodeGlyph,
  drawPinLockReticle,
  drawLeadBurst,
  renderNeuralFrame,
  hitNeuralNode,
} from './neural-shell/renderer'

export {
  buildOverviewCards,
  renderOverviewFrame,
  hitOverviewSession,
  sameRealProject,
  liveCosmosBridges,
  liveCosmosCrossTethers,
  buildLiveCosmos,
  stepLiveCosmos,
  paintLiveCosmosBackdrop,
  renderLiveCosmosFrame,
  renderLiveStandbyFrame,
  hitLiveCosmos,
} from './neural-shell/multi-session'
