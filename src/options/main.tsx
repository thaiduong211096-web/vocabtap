import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import Options from './Options'
import { initStagewiseToolbar } from '../shared/stagewise'
import { installOptionsPreviewChromeMock } from './previewChromeMock'

installOptionsPreviewChromeMock()
initStagewiseToolbar()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Options />
  </React.StrictMode>,
)
