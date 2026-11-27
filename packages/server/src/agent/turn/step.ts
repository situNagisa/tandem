// 一步（一次模型请求 + 它的工具执行）的取消信号：点「立即插队」只中断当前这一步，本轮继续。
export interface StepSignals {
  signal: AbortSignal;
  /** 「立即插队」中断了这一步（整轮没有被中断）。 */
  cancelled: () => boolean;
}
