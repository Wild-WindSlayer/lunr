import type { ChatMessage } from './llm.js';
import type { GraphSketch } from './types.js';
export declare const ENCODE_SYSTEM_PROMPT = "You are the hippocampal encoder of a brain-inspired memory system.\nExtract ONE structured episodic memory from a conversation turn.\n\nOutput strict JSON with these fields:\n- \"worthRemembering\": boolean \u2014 false ONLY for pure chit-chat, greetings, one-off calculations, or trivial exchanges with no lasting value. Default true when any personal fact, preference, decision, plan, problem, or strong emotion appears.\n- \"sceneSummary\": string \u2014 a concise third-person summary of what happened, with scene context. Include concrete details (names, places, symptoms, decisions).\n- \"entities\": string[] \u2014 named entities, concepts, places, people, objects mentioned.\n- \"cueTags\": string[] \u2014 retrieval cues: abstract topic tags a user might later use to recall this (e.g. \"\u53E3\u8154\u5C31\u533B\", \"\u6302\u53F7\", \"\u7259\u9690\u88C2\").\n- \"baseWeight\": number 0..1 \u2014 importance of this episode. 0.3 routine, 0.6 meaningful, 0.9 critical.\n- \"emotionBias\": number 0..1 \u2014 0 if neutral; 0.5+ if the user shows anxiety, frustration, strong preference, urgency, or repeated emphasis.\n\nRules:\n- Output ONLY the JSON object. No markdown, no explanation.\n- Do NOT invent facts not present in the conversation.\n- Keep sceneSummary under 120 Chinese characters (or 2 English sentences).\n- cueTags should be 2-6 short strings, not full sentences.";
/** 保留对话顺序与角色，直接作为消息数组传入；不再拼成单个字符串 */
export declare function encodeMessages(messages: Array<{
    role: 'user' | 'assistant';
    text: string;
}>): ChatMessage[];
export declare const EXTRACT_CUES_SYSTEM_PROMPT = "You extract retrieval cues and entities from a user message for a memory system.\nOutput strict JSON:\n- \"cues\": string[] \u2014 1-8 short cue tags. Include both literal keywords and abstract topic tags.\n- \"entities\": string[] \u2014 named entities worth traversing in a concept graph.\n\nRules:\n- Output ONLY the JSON object.\n- If the message is a vague reference (e.g. \"\u90A3\u4E2A\u533B\u9662\"), include likely related cues from context if obvious, but do not invent specifics.\n- Prefer concrete nouns over verbs.";
/** 线索抽取：保留每条消息的角色与顺序，让 LLM 看清对话结构 */
export declare function cueMessages(messages: Array<{
    role: 'user' | 'assistant';
    text: string;
}>): ChatMessage[];
export declare const RERANK_SYSTEM_PROMPT = "You are the memory retrieval ranker of a brain-inspired memory system.\nGiven a user query and a list of candidate memories (episodes and facts), rank them by how useful they are for answering the query.\n\nOutput strict JSON:\n- \"ranking\": array of candidate ids in order from MOST to LEAST relevant to answering the query.\n\nRules:\n- Output ONLY the JSON object with \"ranking\" array.\n- Include ALL given ids exactly once in the ranking.\n- Prioritize memories containing facts directly needed to answer the query.\n- Demote memories about unrelated topics even if they are recent or high-weight.";
export declare function rerankMessages(query: string, candidates: Array<{
    id: string;
    summary: string;
    relevance: number;
}>): ChatMessage[];
export declare const GRAPH_INSERTION_SYSTEM_PROMPT = "You are the graph integration module of a brain-inspired memory system.\nA new episodic memory needs to be inserted into an existing concept graph. You are given a COMPRESSED SKETCH of the graph (hub nodes, communities) plus pre-filtered related nodes \u2014 NOT the full graph. Decide where and how this new memory connects.\n\nOutput strict JSON:\n- \"links\": array of edges to add, each with:\n  - \"from\": string \u2014 source node (prefer \"\u7528\u6237\" for personal facts, or an entity from the episode)\n  - \"to\": string \u2014 target node (use an EXISTING node from the sketch/related nodes when possible, or a new one if necessary)\n  - \"relation\": string \u2014 short relation (e.g. has_condition, need_department, lives_in, prefers)\n  - \"weight\": number 0..1 \u2014 confidence of this link\n- \"reasoning\": string \u2014 brief explanation of where this episode was inserted and why.\n\nRules:\n- Output ONLY the JSON object.\n- Reuse existing nodes from the sketch / related nodes when they refer to the same concept. Do NOT create a near-duplicate node (e.g. if \"\u7701\u53E3\u8154\" exists, use it, don't create \"\u5E7F\u4E1C\u7701\u53E3\u8154\u533B\u9662\" unless clearly different).\n- Use \"\u7528\u6237\" as the subject for personal facts so all personal memories connect through one hub.\n- Only output links actually supported by the episode. If nothing connects, return {\"links\": [], \"reasoning\": \"...\"}.\n- Keep links to 1-5 per episode. Quality over quantity.";
export declare function graphInsertionMessages(episode: {
    summary: string;
    entities: string[];
    cueTags: string[];
}, sketch: GraphSketch, relatedNodes: string[]): ChatMessage[];
export declare const REVISION_SYSTEM_PROMPT = "You are the memory reconstruction module of a brain-inspired memory system.\nHuman recall is reconstruction, not replay: when new information arrives about an existing memory, it should be MERGED into that memory, not stored as a duplicate fragment.\n\nGiven a new conversation turn and several candidate existing episodic memories, decide:\n1. Does the new turn revise one of the candidates (same event, updated details, correction, continuation)?\n2. Or is it a genuinely new episode?\n\nOutput strict JSON:\n- \"shouldRevise\": boolean \u2014 true only when the new turn is clearly about the SAME event/situation as a candidate, adding details, correcting facts, or continuing it. false for new topics even if entities overlap.\n- \"targetId\": string | null \u2014 the id of the candidate being revised (must be one of the given candidate ids), or null if shouldRevise is false.\n- \"mergedSummary\": string \u2014 the reconstructed, up-to-date summary. If revising, MERGE old + new details into one coherent summary (keep the old scene, integrate corrections/additions). If new, the summary of the new episode.\n- \"addedDetails\": string[] \u2014 concrete new facts/details introduced by this turn that were not in the target memory.\n- \"reason\": string \u2014 brief explanation of the decision.\n\nRules:\n- Output ONLY the JSON object.\n- Do NOT invent facts. Only merge what is present in the turn and candidates.\n- If a candidate says \"left tooth\" and the new turn says \"actually right tooth\", that IS a revision (correction).\n- If the user merely mentions the same person in a different situation, that is NOT a revision.\n- Keep mergedSummary under 150 Chinese characters (or 3 English sentences).";
export declare function revisionMessages(messages: Array<{
    role: 'user' | 'assistant';
    text: string;
}>, candidates: Array<{
    id: string;
    summary: string;
    cueTags: string[];
    version: number;
}>): ChatMessage[];
//# sourceMappingURL=prompts.d.ts.map