// 服务端测试的公共预加载（package.json 的 test 脚本以 --import 载入）：测试不访问 LiteLLM 的真实地址。
// 刷新路由会先拉 LiteLLM 汇总数据；默认让这次抓取按「拉不到」处理（沿用已有副本），
// 需要它的用例自己替换 globalThis.fetch。
const LITELLM_FILE = 'model_prices_and_context_window.json';
const realFetch = globalThis.fetch;

globalThis.fetch = ((input: unknown, init?: unknown) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : String((input as { url?: string }).url ?? input);
  if (url.includes(LITELLM_FILE)) {
    return Promise.reject(new Error('测试里不访问 LiteLLM 的真实地址'));
  }
  return (realFetch as (a: unknown, b?: unknown) => Promise<Response>)(input, init);
}) as typeof fetch;
