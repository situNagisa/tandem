// 会话的线与轮：轮的唯一算法、原线文件的读写与消息日志的行格式。
// 目录外只经这里引用；store.ts 只调用这里，不自己实现线或轮的规则。
export {
  countTurns,
  isUserTurnMessage,
  userTurnMessages,
  type TurnMessageLike,
} from './messages.js';
export {
  TURN_PREVIEW_LENGTH,
  keepFromIndex,
  turnMarkOf,
  turnMarkStartingAt,
  turnMarks,
  turnOf,
  turnsOf,
  type Turn,
} from './turns.js';
export {
  assistantUsageOf,
  turnStats,
  type SubagentLookup,
  type TurnStatsOptions,
  type TurnSubagent,
} from './stats.js';
export {
  lineFileOf,
  loadLines,
  readLineFile,
  removeAllLineFiles,
  removeLineFile,
  sessionLineOf,
  writeLineFile,
  type LineFile,
  type LineHeader,
} from './lines.js';
export {
  PAGE_BYTES_MAX,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  appendLogSync,
  buildLogPayload,
  fingerprintMessage,
  fingerprintOf,
  fsyncDir,
  parseLogLine,
  readLogMessages,
  readLogPage,
  writeFileSyncFully,
  writeLogAtomicSync,
  type LogPage,
  type LogPageOptions,
  type LogPayload,
} from './log.js';
