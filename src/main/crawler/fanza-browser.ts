import { BrowserWindow } from 'electron'

// 用隐藏浏览器方式加载 FANZA 页面，提取所有示例图（已补充年龄验证 Cookie）
export async function fetchSampleImagesWithBrowser(
  url: string,
  proxy?: { protocol: string; host: string; port: number }
): Promise<string[]> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      webPreferences: {
        partition: 'crawler-session',
        javascript: true,
        images: true
      }
    })

    let settled = false
    let delayTimer: ReturnType<typeof setTimeout> | null = null
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null

    const finish = (result: string[]) => {
      if (settled) return
      settled = true
      if (delayTimer) clearTimeout(delayTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (!win.isDestroyed()) win.destroy()
      resolve(result)
    }

    const setupAndLoad = async () => {
      const session = win.webContents.session
      if (proxy && proxy.host && proxy.port) {
        await session.setProxy({
          proxyRules: `${proxy.protocol}://${proxy.host}:${proxy.port}`
        })
      } else {
        await session.setProxy({ mode: 'system' })
      }

      // 补充年龄确认 Cookie，避免被跳转拦截
      await session.cookies.set({
        url: 'https://www.dmm.co.jp',
        name: 'age_check_done',
        value: '1',
        domain: '.dmm.co.jp',
        path: '/'
      })

      if (!settled && !win.isDestroyed()) {
        win.loadURL(url, {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        })
      }
    }

    setupAndLoad().catch(() => finish([]))

    win.webContents.once('did-finish-load', () => {
      delayTimer = setTimeout(async () => {
        if (settled || win.isDestroyed()) return
        try {
          await win.webContents.executeJavaScript(`
            (async () => {
              window.scrollTo(0, document.body.scrollHeight);
              await new Promise(r => setTimeout(r, 800));
              window.scrollTo(0, 0);
            })()
          `)

          if (settled || win.isDestroyed()) return
          await new Promise((r) => setTimeout(r, 1200))
          if (settled || win.isDestroyed()) return

          const images = await win.webContents.executeJavaScript(`
            (() => {
              const urls = new Set();
              document.querySelectorAll('[data-lazy]').forEach(el => {
                const src = el.getAttribute('data-lazy');
                if (src && src.includes('pics.dmm.co.jp') && !src.includes('dummy') && !src.includes('loading')) {
                  urls.add(src);
                }
              });
              document.querySelectorAll('img').forEach(el => {
                const src = el.src;
                if (src && src.includes('pics.dmm.co.jp') && !src.includes('dummy') && !src.includes('loading')) {
                  urls.add(src);
                }
              });
              return Array.from(urls);
            })()
          `)

          finish(images as string[])
        } catch {
          finish([])
        }
      }, 1500)
    })

    win.webContents.once('did-fail-load', () => finish([]))
    timeoutTimer = setTimeout(() => finish([]), 15000)
  })
}
