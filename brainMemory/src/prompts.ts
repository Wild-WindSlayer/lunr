import type { ChatMessage } from './llm.js'

export const ENCODE_SYSTEM_PROMPT = `You are the hippocampal encoder of a brain-inspired memory system.
Extract ONE structured episodic memory from a conversation turn.

Output strict JSON with these fields:
- "worthRemembering": boolean — false ONLY for pure chit-chat, greetings, one-off calculations, or trivial exchanges with no lasting value. Default true when any personal fact, preference, decision, plan, problem, or strong emotion appears.
- "sceneSummary": string — a concise third-person summary of what happened, with scene context. Include concrete details (names, places, symptoms, decisions).
- "entities": string[] — named entities, concepts, places, people, objects mentioned.
- "cueTags": string[] — retrieval cues: abstract topic tags a user might later use to recall this (e.g. "口腔就医", "挂号", "牙隐裂").
- "baseWeight": number 0..1 — importance of this episode. 0.3 routine, 0.6 meaningful, 0.9 critical.
- "emotionBias": number 0..1 — 0 if neutral; 0.5+ if the user shows anxiety, frustration, strong preference, urgency, or repeated emphasis.

Rules:
- Output ONLY the JSON object. No markdown, no explanation.
- Do NOT invent facts not present in the conversation.
- Keep sceneSummary under 120 Chinese characters (or 2 English sentences).
- cueTags should be 2-6 short strings, not full sentences.`

/** 保留对话顺序与角色，直接作为消息数组传入；不再拼成单个字符串 */
export function encodeMessages(messages: Array<{ role: 'user' | 'assistant'; text: string }>): ChatMessage[] {
  return [
    { role: 'system', content: ENCODE_SYSTEM_PROMPT },
    {
      role: 'user',
      content: 'Extract one episodic memory from this conversation turn:',
    },
    ...messages.map(m => ({ role: m.role, content: m.text })),
  ]
}

export const EXTRACT_CUES_SYSTEM_PROMPT = `You extract retrieval cues and entities from a user message for a memory system.
Output strict JSON:
- "cues": string[] — 1-8 short cue tags. Include both literal keywords and abstract topic tags.
- "entities": string[] — named entities worth traversing in a concept graph.

Rules:
- Output ONLY the JSON object.
- If the message is a vague reference (e.g. "那个医院"), include likely related cues from context if obvious, but do not invent specifics.
- Prefer concrete nouns over verbs.`

/** 线索抽取：保留每条消息的角色与顺序，让 LLM 看清对话结构 */
export function cueMessages(messages: Array<{ role: 'user' | 'assistant'; text: string }>): ChatMessage[] {
  return [
    { role: 'system', content: EXTRACT_CUES_SYSTEM_PROMPT },
    { role: 'user', content: 'Extract retrieval cues from this conversation:' },
    ...messages.map(m => ({ role: m.role, content: m.text })),
  ]
}

export const CONSOLIDATE_SYSTEM_PROMPT = `You are the neocortical consolidation module of a brain-inspired memory system.
Given several episodic memories about the same topic, extract durable semantic facts.

Output strict JSON:
- "facts": array of objects, each with:
  - "subject": string — the entity the fact is about.
  - "predicate": string — short relation (e.g. "has_condition", "need_department", "prefers").
  - "object": string — the related entity or value.
  - "confidence": number 0..1 — how strongly the episodes support this fact.
  - "sourceEpisodes": string[] — ids of episodes supporting this fact.

Rules:
- Output ONLY the JSON object.
- Abstract away scene-specific details. Facts are timeless knowledge, not events.
- Merge duplicate facts. If two episodes conflict, prefer the one with higher weight and note lower confidence.
- Do NOT invent facts not supported by the episodes.`

export function consolidateMessages(episodes: Array<{ id: string; summary: string; entities: string[] }>): ChatMessage[] {
  const list = episodes
    .map((e, i) => `${i + 1}. [${e.id}] ${e.summary}  entities: ${e.entities.join(', ')}`)
    .join('\n')
  return [
    { role: 'system', content: CONSOLIDATE_SYSTEM_PROMPT },
    { role: 'user', content: `Episodic memories to consolidate:\n${list}` },
  ]
}

export const GLOBAL_CONSOLIDATION_SYSTEM_PROMPT = `You are the neocortical GLOBAL integration module of a brain-inspired memory system.
Local consolidation already handled episodes that share entities. Your job is different: find CROSS-SCENE associations between episodes that have NO shared entities but belong to the same person's life.

Example: one episode says "user lives in Tianhe near Sports West station", another says "user wants to register at Provincial Stomatological Hospital". They share no entities, but both are about the user's location/commute — a global fact like "user --lives_near--> [hospital area]" or "user --commute_constraint--> ..." may connect them.

Output strict JSON:
- "facts": array of objects, each with:
  - "subject": string — always use "用户" (the user) as subject for personal facts, or a concrete entity.
  - "predicate": string — short relation.
  - "object": string — the related entity or value.
  - "confidence": number 0..1 — how strongly the episodes support this cross-scene link.
  - "sourceEpisodes": string[] — ids of the (2+) episodes supporting it.

Rules:
- Output ONLY the JSON object.
- Only output facts supported by MULTIPLE episodes from DIFFERENT local groups. Do NOT repeat local facts.
- Do NOT invent facts. If no cross-scene association exists, return {"facts": []}.
- Use "用户" consistently as the subject for personal attributes.
- Keep predicates short and consistent (e.g. lives_in, prefers, needs, owns, works_at).`

export function globalConsolidationMessages(
  episodes: Array<{ id: string; summary: string; entities: string[] }>,
  existingFacts: Array<{ subject: string; predicate: string; object: string }>,
): ChatMessage[] {
  const list = episodes
    .map((e, i) => `${i + 1}. [${e.id}] ${e.summary}  entities: ${e.entities.join(', ')}`)
    .join('\n')
  const known = existingFacts.length > 0
    ? existingFacts.map(f => `${f.subject} --${f.predicate}--> ${f.object}`).join('\n')
    : '(none)'
  return [
    { role: 'system', content: GLOBAL_CONSOLIDATION_SYSTEM_PROMPT },
    { role: 'user', content: `Episodes across different scenes:\n${list}\n\nFacts already known (do NOT repeat):\n${known}` },
  ]
}

export const REVISION_SYSTEM_PROMPT = `You are the memory reconstruction module of a brain-inspired memory system.
Human recall is reconstruction, not replay: when new information arrives about an existing memory, it should be MERGED into that memory, not stored as a duplicate fragment.

Given a new conversation turn and several candidate existing episodic memories, decide:
1. Does the new turn revise one of the candidates (same event, updated details, correction, continuation)?
2. Or is it a genuinely new episode?

Output strict JSON:
- "shouldRevise": boolean — true only when the new turn is clearly about the SAME event/situation as a candidate, adding details, correcting facts, or continuing it. false for new topics even if entities overlap.
- "targetId": string | null — the id of the candidate being revised (must be one of the given candidate ids), or null if shouldRevise is false.
- "mergedSummary": string — the reconstructed, up-to-date summary. If revising, MERGE old + new details into one coherent summary (keep the old scene, integrate corrections/additions). If new, the summary of the new episode.
- "addedDetails": string[] — concrete new facts/details introduced by this turn that were not in the target memory.
- "reason": string — brief explanation of the decision.

Rules:
- Output ONLY the JSON object.
- Do NOT invent facts. Only merge what is present in the turn and candidates.
- If a candidate says "left tooth" and the new turn says "actually right tooth", that IS a revision (correction).
- If the user merely mentions the same person in a different situation, that is NOT a revision.
- Keep mergedSummary under 150 Chinese characters (or 3 English sentences).`

export function revisionMessages(
  messages: Array<{ role: 'user' | 'assistant'; text: string }>,
  candidates: Array<{ id: string; summary: string; cueTags: string[]; version: number }>,
): ChatMessage[] {
  const list = candidates
    .map((e, i) => `${i + 1}. [${e.id}] (v${e.version}) ${e.summary}  cues: ${e.cueTags.join(', ')}`)
    .join('\n')
  return [
    { role: 'system', content: REVISION_SYSTEM_PROMPT },
    { role: 'user', content: 'New conversation turn:' },
    ...messages.map(m => ({ role: m.role, content: m.text })),
    { role: 'user', content: `Candidate existing memories:\n${list}` },
  ]
}
