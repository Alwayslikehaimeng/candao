import { downloadToFile } from './http'
import { resolveEffectiveProxy } from './proxy'

export async function downloadImage(rawUrl: string, savePath: string): Promise<void> {
  const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl

  let referer = 'https://www.google.com/'
  if (url.includes('javbus.com')) referer = 'https://www.javbus.com/'
  else if (url.includes('dmm.co.jp')) referer = 'https://www.dmm.co.jp/'
  else if (url.includes('caribbeancom.com')) referer = 'https://www.caribbeancom.com/'
  else if (url.includes('fc2.com')) referer = 'https://adult.contents.fc2.com/'

  const proxy = await resolveEffectiveProxy()
  await downloadToFile(url, savePath, {
    timeoutMs: 30000,
    proxy: proxy || false,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Referer: referer
    }
  })
}
