import type { BrainMemoryConfig } from './types.js';
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
}
export declare class LLMClient {
    private readonly apiKey;
    private readonly baseURL;
    private readonly model;
    constructor(config: BrainMemoryConfig['llm']);
    /** 裸调用，OpenAI 兼容 /chat/completions，JSON mode */
    chatJSON<T>(system: string, user: string, signal?: AbortSignal): Promise<T>;
}
//# sourceMappingURL=llm.d.ts.map