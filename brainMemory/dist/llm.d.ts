import type { BrainMemoryConfig } from './types.js';
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
}
export declare class LLMClient {
    private readonly apiKey;
    private readonly baseURL;
    private readonly model;
    private readonly timeoutMs;
    private readonly maxTokens?;
    private readonly extraBody;
    constructor(config: BrainMemoryConfig['llm']);
    /** 裸调用，OpenAI 兼容 /chat/completions，JSON mode。直接传结构化消息数组，保留顺序与角色 */
    chatJSON<T>(messages: ChatMessage[], signal?: AbortSignal): Promise<T>;
}
//# sourceMappingURL=llm.d.ts.map