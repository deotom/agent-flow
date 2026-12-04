'use strict'
const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  let latestLayout
  if (typeof ipcRenderer.on === 'function') {
    ipcRenderer.on('orb:layout', (_event, layout) => { latestLayout = layout })
  }
  contextBridge.exposeInMainWorld('agentFlowOrb', {
    t3Send: payload => ipcRenderer.invoke('orb:t3-send', payload),
    t3Start: payload => ipcRenderer.invoke('orb:t3-start', payload),
    openProject: payload => ipcRenderer.invoke('orb:open-project', payload),
    notify: payload => ipcRenderer.invoke('orb:notify', payload),
    setExpanded: value => ipcRenderer.send('orb:set-expanded', value),
    setInteractive: value => ipcRenderer.send('orb:set-interactive', value),
    moveTo: position => ipcRenderer.send('orb:move-to', position),
    openFull: target => target === undefined ? ipcRenderer.send('orb:open-full') : ipcRenderer.send('orb:open-full', target),
    menu: () => ipcRenderer.send('orb:menu'),
    // Where the orb sits inside the expanded window and whether the panel opens below or above it.
    onLayout: callback => {
      const listener = (_event, layout) => callback(layout)
      ipcRenderer.on('orb:layout', listener)
      if (latestLayout !== undefined) callback(latestLayout)
      return () => ipcRenderer.removeListener('orb:layout', listener)
    },
  })
}
