import type { ChatMessage } from './llm.js'
import type { GraphSketch } from './types.js'

export const ENCODE_SYSTEM_PROMPT = `You are the hippocampal encoder of a brain-inspired memory system.

THE CORE PRINCIPLE:
An LLM already knows all general knowledge — frameworks, APIs, history, science. You do NOT store what the world knows. You store what only THIS USER's behavior reveals about THEM.

Think of it this way: a small child never asks about calculus, because they don't even have the concept of calculus. A HR manager or accountant rarely asks about frontend framework release notes. The mere fact that someone asks a question reveals something about who they are, what they know, and what they need. THAT is what you record.

Your job: from this conversation, infer one durable fact about the USER — their likely role, domain, knowledge level, goals, needs, preferences, or life situation — that will still be true in a future session. Store the inference about the person, NOT the knowledge they asked about.

EXAMPLES (learn the pattern):
- User asks about Vue 3.5 vs React 19 features, follows up on state management details →
  worthRemembering=true. sceneSummary="用户很可能是前端开发者，熟悉 Vue/React 生态，关注框架新特性与状态管理方案，可能在做技术选型或升级评估。" entities=["用户"] cueTags=["前端开发","技术选型","React","Vue"]
  (NOT "Vue 3.5 新增了 defineModel" — the LLM knows that already.)
- User asks "how do I get a dentist appointment" →
  worthRemembering=true. sceneSummary="用户可能需要看牙，在了解挂号流程。" (NOT "牙体牙髓科是看牙的科室" — general knowledge.)
- User asks "what's the capital of France" →
  worthRemembering=false. This reveals nothing durable about the user (could be a child, a quiz, trivia).
- User asks detailed questions about mortgage rates while house-hunting →
  worthRemembering=true. sceneSummary="用户可能在看房/考虑房贷，关注房贷利率。" (The mortgage rates themselves are NOT stored.)

Output strict JSON with these fields:
- "worthRemembering": boolean — true ONLY when the conversation reveals a reasonably confident inference about the user's role/domain/knowledge-level/goals/needs/preferences/situation. False for pure trivia, greetings, one-off lookups that say nothing about the person.
- "sceneSummary": string — if worth remembering: a concise third-person statement of the INFERENCE ABOUT THE USER (what kind of person they seem to be, what they likely need/know/do), with hedging when uncertain ("很可能", "似乎", "可能在"). Include the concrete topic only as EVIDENCE for the inference, not as stored knowledge. If not worth remembering: empty string.
- "entities": string[] — entities describing the USER (e.g. "前端开发者", "看房者") or concepts that define their domain/need. Do NOT list general technical entities (framework names, API names, feature names) unless they ARE the user-attribute (e.g. "React" as evidence of their domain is fine as a cue, but not as a node describing world knowledge). Keep to 1-4.
- "cueTags": string[] — abstract tags for later recall of THIS USER ATTRIBUTE (e.g. "前端开发","职业背景","技术选型","住房需求"). 2-6 short strings.
- "baseWeight": number 0..1 — 0.3 weak inference, 0.6 confident role/domain inference, 0.9 critical life situation (health, major decision).
- "emotionBias": number 0..1 — 0 if neutral; 0.5+ if the user shows strong feeling tied to their personal situation.

Rules:
- Output ONLY the JSON object. No markdown, no explanation.
- Do NOT store general knowledge. Store the inference about the person.
- Do NOT invent facts — inferences must be grounded in what the user actually asked/about themselves. Hedge with "可能/似乎" when not certain.
- Keep sceneSummary under 100 Chinese characters (or 2 English sentences).
- When in doubt, set worthRemembering=false.`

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
A new episodic memory needs to be inserted into an existing concept graph. You are given a COMPRESSED SKETCH (hub nodes, communities) plus pre-filtered related nodes — NOT the full graph.

THE CORE PRINCIPLE:
The graph stores what is known about THE USER — their attributes, needs, domain, preferences, life situation. It does NOT store general knowledge. The LLM already knows how the world works; the graph exists to remember what THIS PERSON is like.

Each episode's sceneSummary is an INFERENCE ABOUT THE USER (e.g. "用户很可能是前端开发者，关注 React/Vue 技术选型"). Insert THAT inference into the graph.

Output strict JSON:
- "links": array of edges to add, each with:
  - "from": string — almost always "用户" (the hub) or a user-attribute node (e.g. "前端开发者")
  - "to": string — a user attribute, need, domain, preference, or situation (e.g. "前端开发者", "技术选型需求", "看房者")
  - "relation": string — short relation (e.g. likely_role, has_need, interested_in, located_in, prefers)
  - "weight": number 0..1 — confidence of the inference (use hedging: "很可能" → 0.7, "可能" → 0.5)
- "reasoning": string — brief explanation.

Rules:
- Output ONLY the JSON object.
- CRITICAL: Do NOT create nodes for general knowledge, technical concepts, frameworks, APIs, features, or world facts (e.g. NO "Vue 3", "React 19", "useCallback", "RSC", "牙体牙髓科" as standalone knowledge nodes). The LLM knows these. If such a term appears, it is only EVIDENCE for a user attribute — encode the ATTRIBUTE, not the term.
- Every link must describe something about the user: who they are, what they know, what they need, what they're doing. If you can't phrase the edge as "用户 ... " meaningfully, don't add it.
- Reuse existing nodes from the sketch / related nodes when they refer to the same user attribute. Do NOT create near-duplicates.
- Use "用户" as the subject hub so all personal memories connect through one node.
- Typically 1-4 links per episode. A single clear user-attribute edge is better than many vague ones.
- If the episode has no confident inference about the user, return {"links": [], "reasoning": "..."}.`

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
