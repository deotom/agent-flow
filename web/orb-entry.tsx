import { createRoot } from 'react-dom/client'
import { OrbView } from './components/orb/orb-view'
import './app/globals.css'
import './app/desktop-theme.css'

// Dedicated lightweight desktop entry for the floating ?orb=1 window.
const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')
document.documentElement.dataset.agentFlowHost = 'desktop'
createRoot(rootElement).render(<OrbView />)
