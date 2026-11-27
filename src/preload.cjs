const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wa', {
  config: () => ipcRenderer.invoke('config'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  tree: () => ipcRenderer.invoke('folder:tree'),
  showFolder: () => ipcRenderer.send('folder:show'),
  read: rel => ipcRenderer.invoke('file:read', rel),
  save: (rel, text) => ipcRenderer.invoke('file:save', { rel, text }),
  resolveLink: name => ipcRenderer.invoke('link:resolve', name),
  convert: rel => ipcRenderer.invoke('file:convert', rel),
  graph: () => ipcRenderer.invoke('graph:data'),
  lint: () => ipcRenderer.invoke('lint:run'),
  logs: () => ipcRenderer.invoke('logs'),
  run: (agentId, action, input, followUp) => ipcRenderer.send('agent:run', { agentId, action, input, followUp }),
  stop: () => ipcRenderer.send('agent:stop'),
  answerWrite: (id, ok) => ipcRenderer.send('write:answer', { id, ok }),
  openAgentsFile: () => ipcRenderer.send('agents:open'),
  on: (ch, fn) => ipcRenderer.on(ch, (_e, payload) => fn(payload))
});
