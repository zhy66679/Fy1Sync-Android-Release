import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { ANDROID_APP_NAME } from '../src/app/androidBrand'
import upstream from '../vite.config'
export default defineConfig(async context => {
  const config = await upstream(context)
  return {
    ...config,
    // WebView already has Android's simplified Chinese fonts. Use the device
    // face immediately, without swapping in dozens of desktop CJK subsets as
    // a new panel opens. Keep the original Latin, display and scoreboard faces.
    resolve: {
      alias: [{ find: /^(?:\.\.\/|\.\/)fonts\/fonts\.css$/, replacement: fileURLToPath(new URL('./android-fonts.css', import.meta.url)) }],
    },
    plugins: [...(config.plugins ?? []), {
      name: 'fy1-android-entry',
      transformIndexHtml: { order: 'pre', handler: (html: string) => html.replace('/src/main.tsx', '/android-port/entry.ts')
        // Lock the app surface from first paint, without changing desktop HTML or system text scaling.
        .replace(/<meta name="viewport"[^>]*>/, '<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no" />')
        .replace('<title>Fy1Sync</title>', `<title>${ANDROID_APP_NAME}</title>`)
        .replace('<div id="root"></div>', '<div id="root"><div data-android-opening role="status" style="display:grid;place-items:center;height:100%;color:#b8bbc3;font:14px sans-serif">正在打开直播工作台…</div></div>')
        .replace('Fy1Sync 需要启用 JavaScript。', `${ANDROID_APP_NAME} 需要启用 JavaScript。`) },
    }],
    build: { ...config.build, outDir: 'dist/android-original-ui' },
  }
})
