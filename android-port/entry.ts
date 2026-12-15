import { storageReady } from './preload'
import './button-press'
import './responsive.css'
import './appearance.css'
import './quality.css'
import './surfaces.css'

// Start fetching the UI and its styles alongside the private state reads.
// No Session is constructed and no migration can run until both have settled.
try {
  const [renderer] = await Promise.all([import('../src/render'), storageReady])
  renderer.mountApp()
} catch (error) {
  const notice = document.querySelector('[data-android-opening]')
  if (notice) notice.textContent = '直播工作台未能启动，请关闭应用后重新打开。'
  throw error
}
