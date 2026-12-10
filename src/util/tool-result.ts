export interface AgentToolTextContent {
  type: 'text';
  text: string;
}

export interface AgentToolResult<T = unknown> {
  content: AgentToolTextContent[];
  details: T;
}

/**
 * Wrap a plain tool payload into the standard AgentToolResult shape
 * (`{ content: [{ type: 'text', text }], details }`) that the tool pipeline,
 * the agent loop and the web console all consume.
 */
export function toAgentToolResult<T>(payload: T): AgentToolResult<T> {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
  return {
    content: [{ type: 'text', text }],
    details: payload,
  };
}
