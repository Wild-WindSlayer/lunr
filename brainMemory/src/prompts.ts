import type { ChatMessage } from './llm.js'
import type { GraphSketch } from './types.js'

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

export const RERANK_SYSTEM_PROMPT = `You are the memory retrieval ranker of a brain-inspired memory system.
Given a user query and a list of candidate memories (episodes and facts), rank them by how useful they are for answering the query.

Output strict JSON:
- "ranking": array of candidate ids in order from MOST to LEAST relevant to answering the query.

Rules:
- Output ONLY the JSON object with "ranking" array.
- Include ALL given ids exactly once in the ranking.
- Prioritize memories containing facts directly needed to answer the query.
- Demote memories about unrelated topics even if they are recent or high-weight.`

export function rerankMessages(
  query: string,
  candidates: Array<{ id: string; summary: string; relevance: number }>,
): ChatMessage[] {
  const list = candidates
    .map((c, i) => `${i + 1}. [${c.id}] (score=${c.relevance}) ${c.summary}`)
    .join('\n')
  return [
    { role: 'system', content: RERANK_SYSTEM_PROMPT },
    { role: 'user', content: `User query: ${query}\n\nCandidates:\n${list}` },
  ]
}

export const GRAPH_INSERTION_SYSTEM_PROMPT = `You are the graph integration module of a brain-inspired memory system.
A new episodic memory needs to be inserted into an existing concept graph. You are given a COMPRESSED SKETCH of the graph (hub nodes, communities) plus pre-filtered related nodes — NOT the full graph. Decide where and how this new memory connects.

Output strict JSON:
- "links": array of edges to add, each with:
  - "from": string — source node (prefer "用户" for personal facts, or an entity from the episode)
  - "to": string — target node (use an EXISTING node from the sketch/related nodes when possible, or a new one if necessary)
  - "relation": string — short relation (e.g. has_condition, need_department, lives_in, prefers)
  - "weight": number 0..1 — confidence of this link
- "reasoning": string — brief explanation of where this episode was inserted and why.

Rules:
- Output ONLY the JSON object.
- CRITICAL COVERAGE: Every entity listed in the episode's "entities" field MUST appear in at least one link (as "from" or "to"). Do NOT silently drop entities. If an entity is a person, connect it with treated_by / knows / mentioned_with. If a place, connect with visited / lives_in / route_to. If a time, connect with has_appointment / occurred_at.
- Reuse existing nodes from the sketch / related nodes when they refer to the same concept. Do NOT create a near-duplicate node (e.g. if "省口腔" exists, use it, don't create "广东省口腔医院" unless clearly different).
- Use "用户" as the subject for personal facts so all personal memories connect through one hub.
- Only output links actually supported by the episode. If nothing connects, return {"links": [], "reasoning": "..."}.
- Keep links to 1-8 per episode (up to 8 to allow full entity coverage). Quality over quantity.`

export function graphInsertionMessages(
  episode: { summary: string; entities: string[]; cueTags: string[] },
  sketch: GraphSketch,
  relatedNodes: string[],
): ChatMessage[] {
  const hubs = sketch.hubs.map(h => `  ${h.node} (degree ${h.degree})`).join('\n') || '  (empty)'
  const communities = sketch.communities
    .map((c, i) => `  ${i + 1}. ${c.nodes.join(', ')}`)
    .join('\n') || '  (empty)'
  const related = relatedNodes.join(', ') || '(none)'
  const sketchText = [
    `Graph: ${sketch.nodeCount} nodes, ${sketch.edgeCount} edges`,
    `Hub nodes:\n${hubs}`,
    `Communities:\n${communities}`,
    `Nodes related to this episode: ${related}`,
  ].join('\n')

  return [
    { role: 'system', content: GRAPH_INSERTION_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `Current graph sketch:\n${sketchText}\n\nNew episode to insert:\n  Summary: ${episode.summary}\n  Entities (each MUST be covered by a link): ${episode.entities.join(', ')}\n  Cues: ${episode.cueTags.join(', ')}`,
    },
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
