// 发给模型或用户的固定文案：工具结果、Hook 反馈、计划审批与通知在协议里必须有内容，
// 上游没有给出说明时用这里的占位，避免空串。

/** tool_result 的 content 不能为空串：工具没有任何输出时用这个占位。 */
export const EMPTY_TOOL_OUTPUT = '(无输出)';

/** PreToolUse Hook 阻止了调用但没给出原因时，回填给模型的说明。 */
export const HOOK_BLOCKED_NO_REASON = '（Hook 未提供原因）';

/** Stop Hook 要求继续但没给出原因时，回填给模型的说明。 */
export const STOP_HOOK_NO_REASON = '（Hook 未提供具体原因）';

/** ExitPlanMode 获批但用户没写说明时，回填给模型的下一步。 */
export const PLAN_APPROVED_TEXT = '计划已获批准，请开始执行。';

/** ExitPlanMode 被拒但用户没写原因时的说明。 */
export const PLAN_REVISE_TEXT = '用户要求继续完善计划';

/** 工具调用被权限拒绝但宿主没给出原因时的说明。 */
export const AUTH_DENIED_TEXT = '操作被拒绝';

/** Host 重启后审批被拒绝但用户没写原因时的说明。 */
export const RESTART_DENIED_TEXT = 'Host 重启后审批被拒绝';

/** 模型要求每个 tool_use 都有配对的 tool_result：没派发或没执行时的说明。 */
export const TOOL_NOT_EXECUTED = '工具未执行';

/** 上游拒绝思考参数但没给出详情时的提示。 */
export const EFFORT_DROP_NO_DETAIL = '上游未返回错误详情';

/** 便宜直做：用户消息没有正文时的子代理描述。 */
export const CHEAP_TASK_DESCRIPTION = '便宜直做';

/** 提示词没有自定义覆盖时，来源标为内置。 */
export const BUILTIN_PROMPT_SOURCE = 'builtin';

/** 远端主机没报告 CPU 架构时环境信息里的占位。 */
export const UNKNOWN_ARCH = '未知';
