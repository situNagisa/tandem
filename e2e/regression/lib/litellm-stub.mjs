// e2e 预加载（Host 子进程以 NODE_OPTIONS=--import 载入）：LiteLLM 汇总数据的抓取不访问真实网络，
// 用 litellm-fixture.json 的原始内容应答；其它请求原样发出。
import { readFileSync } from 'node:fs'

const fixture = JSON.parse(readFileSync(new URL('./litellm-fixture.json', import.meta.url), 'utf8'))
const body = JSON.stringify(fixture.raw)
const realFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input?.url ?? String(input))
  if (url.startsWith(fixture.url)) {
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
  }
  return realFetch(input, init)
}
