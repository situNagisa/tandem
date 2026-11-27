// 会话视图的轮、窗口与跳转：目录外只经这里引用。
export { applyTurnMark, turnsOfMarks, turnIdsByMessage, type ConversationTurn } from './model'
export {
  useConversation,
  useCurrentTurn,
  useLocalWindow,
  useTurnList,
  type Conversation,
  type ConversationOptions,
  type WindowApi,
} from './useConversation'
export { currentTurnNo, topTurnNoAt, useCurrentTurnTracking } from './currentTurn'
export { useWindowEdges } from './windowEdges'
export { useTurnNav, type TurnProgress } from './progress'
export {
  JumpRunner,
  LANDING_ATTR,
  clearLanding,
  goalOf,
  isJumpCurrent,
  isJumpPending,
  jumpTo,
  markJumpTarget,
  renderLanding,
  sessionJumpKey,
  settleJump,
  subscribeJump,
  targetElement,
  useJumpRequest,
  type JumpAlign,
  type JumpRequest,
  type JumpTarget,
} from './jump'
export { createConversationScroll } from './scroll'
export type { ConversationScroll } from './scrollApi'
export {
  ChatScrollScope,
  useChatScroll,
  useConversationScroll,
} from './scrollScope'
export { JUMP_MS, FOLLOW_MS, type ScrollSnapshot } from './scrollState'
export { countAfter, lineSource, sessionSource, type ConversationSource } from './fetch'
export { backToBottom, type BackToBottomOptions } from './backToBottom'
export {
  clearViewedLineUnless,
  leaveViewedLine,
  lineConversationKey,
  openViewedLine,
  sessionKeyOf,
  useViewedLine,
  viewedLineOf,
  type ViewedLine,
} from './viewedLine'
export { prefetchLineSession, useLineSession, type LineSession } from './lineSession'
export {
  JUMP_ROWS_ABOVE,
  JUMP_ROWS_BELOW,
  WINDOW_EXTEND_ROWS,
  WINDOW_INITIAL_ROWS,
  WINDOW_MAX_ROWS,
  WINDOW_OPEN_ROWS,
  capWindow,
  dropFromEnd,
  dropFromStart,
  tailWindow,
  turnOfMessage,
  turnStartSet,
  windowAround,
  windowFields,
  windowFromSnapshot,
  windowOf,
  withEarlier,
  withLater,
  withReplacedMessage,
  withTailMessage,
  type ConversationWindow,
  type WindowCarrier,
} from './window'
