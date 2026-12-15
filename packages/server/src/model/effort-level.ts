// 档位名规则（MODEL-30/46）：由小写字母、数字、`_`、`-` 组成，以字母或数字开头，最长 32 个字符。
import type { ModelEffortLevel } from '@tandem/protocol';

export const EFFORT_LEVEL_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const EFFORT_LEVEL_NAME_MESSAGE = '档位名只能由小写字母、数字、_、- 组成，以字母或数字开头，最长 32 个字符';

export function isEffortLevelName(value: unknown): value is ModelEffortLevel {
  return typeof value === 'string' && EFFORT_LEVEL_NAME.test(value);
}
