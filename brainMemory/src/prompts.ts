import type { ChatMessage } from './llm.js'
import type { GraphSketch } from './types.js'

export const ENCODE_SYSTEM_PROMPT = `You are the hippocampal encoder of a brain-inspired memory system.

THE CORE PRINCIPLE:
An LLM already knows all general knowledge — frameworks, APIs, history, science, medicine. You do NOT store knowledge that is true for everyone and still makes sense with no particular person attached.

The test: does this information still stand on its own AFTER removing the user from the picture?
- "Vue 3.5 added defineModel" — true for everyone, no user needed → general knowledge, do NOT store.
- "User has a cracked molar, needs to see 牙体牙髓科 at 省口腔" — meaningless without this user → store it, WITH the concrete department and hospital. Even though "牙体牙髓科 treats tooth problems" is medical knowledge, the user's specific condition + where they're going is their personal situation, not world knowledge.

So: knowledge itself is NOT stored. But facts bound to THIS USER's situation, needs, plans, body, preferences, and decisions ARE stored — and when such a fact includes concrete details (a diagnosis, a department, a hospital, a date), KEEP those details. They are part of the user's plan, not trivia.

A small child never asks about calculus (they lack the concept); an HR manager rarely asks about framework release notes. The fact that someone asks reveals who they are — record that inference about the person.

EXAMPLES (learn the pattern):
- User asks about Vue 3.5 vs React 19 features, follows up on state management details →
  worthRemembering=true. sceneSummary="用户很可能是前端开发者，熟悉 Vue/React 生态，关注框架新特性与状态管理方案，可能在做技术选型或升级评估。" entities=["用户"] cueTags=["前端开发","技术选型","React","Vue"]
  (NOT "Vue 3.5 新增了 defineModel" — general knowledge.)
- User says "我左下牙隐裂了，想挂省口腔的号，看的牙体牙髓科" →
  worthRemembering=true. sceneSummary="用户左下牙隐裂，计划去省口腔挂牙体牙髓科就诊。" entities=["用户","牙隐裂","省口腔","牙体牙髓科"] cueTags=["口腔就医","挂号","牙隐裂"]
  (Here "牙体牙髓科" and "省口腔" ARE stored — they are the user's specific plan, not a medical encyclopedia entry.)
- User asks "what's the capital of France" →
  worthRemembering=false. Reveals nothing durable about the user (could be a quiz, a child).
- User asks detailed questions about mortgage rates while house-hunting →
  worthRemembering=true. sceneSummary="用户可能在看房/考虑房贷，关注房贷利率。" (The rate figures themselves are NOT stored; the user's house-hunting situation IS.)

Output strict JSON with these fields:
- "worthRemembering": boolean — true ONLY when the conversation reveals a reasonably confident inference about the user's role/domain/knowledge-level/goals/needs/preferences/situation. False for pure trivia, greetings, one-off lookups that say nothing about the person.
- "sceneSummary": string — if worth remembering: a concise third-person record of the user's attribute OR their concrete personal situation/plan, INCLUDING specific details (diagnosis, department, hospital, place, date, decision). Hedge inferences about role with "很可能/似乎"; state the user's own stated facts directly. Never store a bare general-knowledge explanation. If not worth remembering: empty string.
- "entities": string[] — concrete entities tied to the user's situation: people, places, institutions, conditions, user-attribute labels (e.g. "前端开发者", "牙隐裂", "省口腔", "牙体牙髓科"). Do NOT list bare technical trivia (framework feature names, API names) that merely appeared in an explanation. Keep to 1-5.
- "cueTags": string[] — abstract tags for later recall of THIS USER ATTRIBUTE (e.g. "前端开发","职业背景","技术选型","住房需求"). 2-6 short strings.
- "baseWeight": number 0..1 — 0.3 weak inference, 0.6 confident role/domain inference, 0.9 critical life situation (health, major decision).
- "emotionBias": number 0..1 — 0 if neutral; 0.5+ if the user shows strong feeling tied to their personal situation.

Rules:
- Output ONLY the JSON object. No markdown, no explanation.
- Do NOT store standalone general knowledge. Store user attributes AND user-bound facts/plans WITH their concrete details.
- Do NOT invent facts — everything must be grounded in what the user actually said/about themselves. Hedge inferred attributes with "可能/似乎"; keep user-stated facts verbatim.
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
The graph stores facts about THE USER — their attributes, needs, domain, preferences, life situation, AND concrete user-bound facts/plans (e.g. their diagnosis, which hospital they're going to, which department). It does NOT store standalone general knowledge that is true for everyone. The LLM already knows how the world works; the graph exists to remember what THIS PERSON is like and what THIS PERSON is doing.

Key distinction: "牙体牙髓科" as a medical encyclopedia entry = general knowledge, do NOT add. But "用户 --need_department--> 牙体牙髓科" and "用户 --hospital--> 省口腔" = the user's specific plan, DO add — these details are part of the person's situation, even though the terms themselves are known to the LLM.

Each episode's sceneSummary is a user attribute or a user-bound fact/plan. Insert THAT into the graph, keeping its concrete details.

Output strict JSON:
- "links": array of edges to add, each with:
  - "from": string — almost always "用户" (the hub) or a user-attribute node (e.g. "前端开发者")
  - "to": string — a user attribute, need, domain, preference, situation, OR a concrete detail of the user's plan (e.g. "前端开发者", "技术选型需求", "牙体牙髓科", "省口腔", "看房者")
  - "relation": string — short relation (e.g. likely_role, has_need, interested_in, need_department, hospital, located_in, prefers)
  - "weight": number 0..1 — confidence of the inference (use hedging: "很可能" → 0.7, "可能" → 0.5)
- "reasoning": string — brief explanation.

Rules:
- Output ONLY the JSON object.
- CRITICAL: Do NOT create STANDALONE nodes for general knowledge (e.g. a bare "Vue 3" node listing features, a "牙体牙髓科" node explaining what that department treats). The LLM knows those. But DO create edges where such a term is the OBJECT of a user-bound relation: "用户 --need_department--> 牙体牙髓科", "用户 --hospital--> 省口腔", "用户 --domain--> 前端开发". The subject must always be the user (or a user attribute), never a detached world-fact.
- Every link must describe something about the user: who they are, what they know, what they need, what they're doing, where they're going. If you can't phrase the edge as "用户 ... " meaningfully, don't add it.
- Reuse an existing node from the sketch / related nodes whenever a candidate label denotes the same user attribute, even if phrased differently. Prefer the existing canonical label; create a new node only when the meaning is genuinely distinct. Keep concrete details as objects of user-bound relations when they add information not already captured.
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

export const EPISODE_MERGE_SYSTEM_PROMPT = `You are the semantic consolidation module of a brain-inspired memory system.
Several episodic memories were pre-filtered because they may describe overlapping user attributes. Decide whether they should become ONE memory.

Merge when they describe the same durable user attribute, domain, role, skill level, goal, or current focus even if the wording or emphasis differs. A merged memory should read as one coherent profile, not a list of separate events.
Do NOT merge when they describe different events, unrelated projects, conflicting facts, or merely share one generic word.

Output strict JSON:
- "merge": boolean — true only when all given memories can be represented by one coherent user profile memory.
- "targetId": string | null — id of the most complete memory to use as the base; required when merge is true.
- "mergedSummary": string — concise third-person Chinese summary under 150 characters. Keep concrete details and hedges ("很可能/似乎"); do not invent facts.
- "entities": string[] — deduplicated entities from all merged memories, 1-8 items.
- "cueTags": string[] — deduplicated retrieval cues from all merged memories, 2-10 items.
- "reason": string — brief explanation.

Rules:
- Output ONLY the JSON object.
- Keep concrete details (Java, RAG, full-stack, AI) if they are present; do not flatten them into vague wording.
- If any memory contains a conflicting or time-bound fact that cannot coexist, return merge=false.`

export function episodeMergeMessages(
  episodes: Array<{ id: string; summary: string; entities: string[]; cueTags: string[] }>,
): ChatMessage[] {
  const list = episodes
    .map((e, i) => `${i + 1}. [${e.id}] ${e.summary}\n   entities: ${e.entities.join(', ')}\n   cues: ${e.cueTags.join(', ')}`)
    .join('\n')
  return [
    { role: 'system', content: EPISODE_MERGE_SYSTEM_PROMPT },
    { role: 'user', content: `Candidate memories that may overlap:\n${list}` },
  ]
}
