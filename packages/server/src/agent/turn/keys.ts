// 没有可用 Key 时的统一错误：文案只有这一处，带上会话、账号与分组，便于定位。
import type { Host } from '../../host.js';
import type { SessionRecord } from '../../types.js';
import { KeysExhaustedError } from '../../key-rotation.js';

export function noAvailableKeysError(
  host: Host,
  rec: SessionRecord,
  profileId: string,
  groupId: string | undefined,
): KeysExhaustedError {
  const where = `会话 ${rec.id}，账号 ${profileId}${groupId ? `，分组 ${groupId}` : ''}`;
  const detail = host.keysUnavailableMessage(profileId, groupId);
  if (detail === undefined) {
    return new KeysExhaustedError(`没有可用的 API Key（${where}）：账号没有配置 Key`);
  }
  return new KeysExhaustedError(`没有可用的 API Key（${where}）：${detail}`);
}
