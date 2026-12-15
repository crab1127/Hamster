import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './i18n'
import App from './App.tsx'
import { applyStoredTheme } from './theme/theme'

// 先定主题再渲染：桌面端 CSP 会拦掉 index.html 的内联脚本。
applyStoredTheme()

// 应用内不显示浏览器/WebView 的默认右键菜单。
document.addEventListener('contextmenu', (event) => event.preventDefault())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
