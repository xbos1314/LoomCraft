import http from 'node:http';

import { requireAuth, sendJson, type RequestContext } from './server.js';
import { countMiniprogramsByKind } from '../db/miniprograms.js';
import {
  pickStudioSuggestions,
  resolveSuggestionSlot,
  type KindAffinity,
  type StudioSuggestion,
} from '../studio/suggestions.js';
import { logger } from '../util/logger.js';

/**
 * 工坊首屏的推荐位。
 *
 * 设计要点：**这个接口绝不调用模型**。它只做两件事——读该账号最近作品算亲和度，
 * 再用确定性种子选 3 条模板。所以刷新多少次都是 0 次模型调用、响应在毫秒级；
 * 同一个账号在同一时段内拿到的是同一组，不会出现 chip 乱跳。
 *
 * 接上 LLM 之后，模型只在后台异步写回缓存，读取路径仍然走这里。
 */

/** 读该账号各品类作品数当亲和度；聚合查询，不读作品行；失败不阻断推荐。 */
async function loadKindAffinity(accountId: string): Promise<KindAffinity> {
  try {
    return await countMiniprogramsByKind(accountId);
  } catch (err) {
    logger.warn(`Studio suggestions: failed to load affinity for ${accountId}: ${String(err)}`);
    return {};
  }
}

function serialize(item: StudioSuggestion) {
  return {
    kind: item.kind,
    icon: item.icon,
    label: item.label,
    prompt: item.prompt,
    tag: item.tag,
  };
}

export async function handleStudioSuggestions(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const auth = requireAuth(ctx);
  const slot = resolveSuggestionSlot();
  const affinity = await loadKindAffinity(auth.accountId);
  const items = pickStudioSuggestions({ accountId: auth.accountId, slot, affinity });

  sendJson(res, 200, {
    ok: true,
    slot,
    /** 当前只产出模板；接上模型后这里会出现 `llm`，前端无需区分。 */
    source: 'template',
    items: items.map(serialize),
  });
}
