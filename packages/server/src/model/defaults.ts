// 官方模型表的全局默认值。单独成文件：model/ 的 store 与 output-limit 都要用它，
// 放在任一方都会让两者互相引用。

/** 模型在官方模型表或 LiteLLM 任一处有记录、两处都没有给出最大输出时，单次输出上限用的全局默认值（MODEL-17）。 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 1_048_576;
