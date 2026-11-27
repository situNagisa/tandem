// 可配置提示词：键、分类与当前文本。

// 所有内置提示词登记在 Host 的注册表；可编辑项存 ~/.tandem/prompts.json（未修改时跟随内置默认），
// 项目可用 <cwd>/.tandem/prompts.json 覆盖（只读，优先级高于用户级）。
export type PromptTemplateKey =
  | 'baseBehavior'
  | 'planMode'
  | 'delegationMore'
  | 'delegationLess'
  | 'delegationNone'
  | 'subagentDefault'
  | 'compact'
  | 'init'
  | 'prDraft'
  | 'ciFix'
  | 'autoTitle'
  | 'evalReview'
  | 'aiReview'
  | 'memoryRule'
  | 'wikiHint'
  | 'wikiGenerate'
  | 'wikiUpdate'
  | 'persona'
  | 'taskDescription'
  | 'toolGuidance'
  | 'safety'
  | 'environment';

export type PromptCategory = 'system' | 'workflow' | 'command' | 'aux';

export type PromptSource = 'builtin' | 'user' | 'project';

export interface PromptTemplate {
  key: PromptTemplateKey;
  label: string;
  description: string;
  /** 当前生效文本（项目覆盖 > 用户自定义 > 内置默认）。 */
  text: string;
  defaultText: string;
  /** 是否与内置默认不同（用户或项目改写）。 */
  modified: boolean;
  category: PromptCategory;
  /** 是否允许在设置页编辑；只读项仍可查看全文。 */
  editable: boolean;
  /** 只读原因。 */
  readOnlyReason?: string;
  /** 模板支持的变量名。 */
  variables?: string[];
  /** 当前文本来源。 */
  source: PromptSource;
  /** 项目级覆盖文本（存在时 text 优先取它）。 */
  projectText?: string;
}

// GET /api/prompt-templates?cwd= -> { templates: PromptTemplate[] }
// PUT /api/prompt-templates { values: Partial<Record<PromptTemplateKey,string>> } -> { templates: PromptTemplate[] }
// 空字符串表示恢复默认。模板变量：{{presets}}、{{cwd}}、{{delegation}}、{{name}}、{{log}}、{{text}}。
