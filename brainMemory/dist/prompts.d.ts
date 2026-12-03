import type { ChatMessage } from './llm.js';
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
export declare const CONSOLIDATE_SYSTEM_PROMPT = "You are the neocortical consolidation module of a brain-inspired memory system.\nGiven several episodic memories about the same topic, extract durable semantic facts.\n\nOutput strict JSON:\n- \"facts\": array of objects, each with:\n  - \"subject\": string \u2014 the entity the fact is about.\n  - \"predicate\": string \u2014 short relation (e.g. \"has_condition\", \"need_department\", \"prefers\").\n  - \"object\": string \u2014 the related entity or value.\n  - \"confidence\": number 0..1 \u2014 how strongly the episodes support this fact.\n  - \"sourceEpisodes\": string[] \u2014 ids of episodes supporting this fact.\n\nRules:\n- Output ONLY the JSON object.\n- Abstract away scene-specific details. Facts are timeless knowledge, not events.\n- Merge duplicate facts. If two episodes conflict, prefer the one with higher weight and note lower confidence.\n- Do NOT invent facts not supported by the episodes.";
export declare function consolidateMessages(episodes: Array<{
    id: string;
    summary: string;
    entities: string[];
}>): ChatMessage[];
export declare const GLOBAL_CONSOLIDATION_SYSTEM_PROMPT = "You are the neocortical GLOBAL integration module of a brain-inspired memory system.\nLocal consolidation already handled episodes that share entities. Your job is different: find CROSS-SCENE associations between episodes that have NO shared entities but belong to the same person's life.\n\nExample: one episode says \"user lives in Tianhe near Sports West station\", another says \"user wants to register at Provincial Stomatological Hospital\". They share no entities, but both are about the user's location/commute \u2014 a global fact like \"user --lives_near--> [hospital area]\" or \"user --commute_constraint--> ...\" may connect them.\n\nOutput strict JSON:\n- \"facts\": array of objects, each with:\n  - \"subject\": string \u2014 always use \"\u7528\u6237\" (the user) as subject for personal facts, or a concrete entity.\n  - \"predicate\": string \u2014 short relation.\n  - \"object\": string \u2014 the related entity or value.\n  - \"confidence\": number 0..1 \u2014 how strongly the episodes support this cross-scene link.\n  - \"sourceEpisodes\": string[] \u2014 ids of the (2+) episodes supporting it.\n\nRules:\n- Output ONLY the JSON object.\n- Only output facts supported by MULTIPLE episodes from DIFFERENT local groups. Do NOT repeat local facts.\n- Do NOT invent facts. If no cross-scene association exists, return {\"facts\": []}.\n- Use \"\u7528\u6237\" consistently as the subject for personal attributes.\n- Keep predicates short and consistent (e.g. lives_in, prefers, needs, owns, works_at).";
export declare function globalConsolidationMessages(episodes: Array<{
    id: string;
    summary: string;
    entities: string[];
}>, existingFacts: Array<{
    subject: string;
    predicate: string;
    object: string;
}>): ChatMessage[];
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