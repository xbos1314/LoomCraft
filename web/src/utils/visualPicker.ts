export interface PickedAncestorItem {
  label: string;
  tagName: string;
  selector: string;
  depthFromTarget: number;
}

export interface PickedElementContext {
  tagName: string;
  friendlyLabel: string;
  selector: string;
  domPath: string;
  textSnippet: string;
  htmlSnippet: string;
  pageUrl: string;
  isChart: boolean;
  isCanvas: boolean;
  isButton: boolean;
  isInput: boolean;
  rect: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  styles: {
    color: string;
    backgroundColor: string;
    fontSize: string;
    fontWeight: string;
    borderRadius: string;
    display: string;
  };
  ancestors: PickedAncestorItem[];
}

export interface VisualPickerCallbacks {
  onHover?: (ctx: PickedElementContext | null) => void;
  onSelect: (ctx: PickedElementContext) => void;
  onError?: (reason: string) => void;
}

export interface VisualPickerController {
  destroy: () => void;
  selectAncestor: (depthFromTarget: number) => void;
  clearSelection: () => void;
  refreshOverlay: () => void;
}

const OVERLAY_ATTR = 'data-lc-picker-ui';
const STYLE_ID = '__lc_visual_picker_style__';
const ROOT_ID = '__lc_visual_picker_root__';

function cleanClassList(el: Element): string[] {
  const raw = typeof (el as HTMLElement).className === 'string'
    ? (el as HTMLElement).className
    : el.getAttribute('class') || '';
  return raw
    .split(/\s+/)
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith('lc-picker') && c.length <= 42 && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(c));
}

function escapeCssIdent(str: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(str);
  }
  return str.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

function getShortNodeLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.getAttribute('id');
  if (id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(id) && !id.startsWith('__')) {
    return `${tag}#${id}`;
  }
  const classes = cleanClassList(el).slice(0, 2);
  if (classes.length > 0) {
    return `${tag}.${classes.join('.')}`;
  }
  return tag;
}

function detectElementTraits(el: Element): {
  friendlyLabel: string;
  isChart: boolean;
  isCanvas: boolean;
  isButton: boolean;
  isInput: boolean;
} {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();
  const classesJoined = cleanClassList(el).join(' ').toLowerCase();
  const hasEchartsSelf = el.hasAttribute('_echarts_instance_') || Boolean(el.closest('[_echarts_instance_]'));
  const hasCanvasChild = tag === 'canvas' || Boolean(el.querySelector('canvas'));
  const isChart = hasEchartsSelf || (hasCanvasChild && /chart|echart|graph|plot|pie|bar|line|radar|gauge/i.test(classesJoined));
  const isCanvas = tag === 'canvas' && !isChart;
  const isButton =
    tag === 'button' ||
    role === 'button' ||
    (tag === 'a' && /btn|button|action|tab/i.test(classesJoined)) ||
    /btn|button/i.test(classesJoined);
  const isInput = tag === 'input' || tag === 'textarea' || tag === 'select';

  let friendlyLabel = '页面区块';
  if (isChart) friendlyLabel = 'ECharts 图表';
  else if (isCanvas) friendlyLabel = 'Canvas 画布';
  else if (isButton) friendlyLabel = '操作按钮';
  else if (isInput) friendlyLabel = '输入控件';
  else if (tag === 'img' || tag === 'svg') friendlyLabel = '图标 / 图片';
  else if (/^h[1-6]$/.test(tag) || /title|heading/i.test(classesJoined)) friendlyLabel = '标题元素';
  else if (tag === 'nav' || tag === 'header' || /nav|header|topbar|tabbar/i.test(classesJoined)) friendlyLabel = '导航 / 顶栏';
  else if (tag === 'table' || tag === 'tr' || tag === 'td' || tag === 'th') friendlyLabel = '数据表格';
  else if (/kpi|metric|stat|summary/i.test(classesJoined)) friendlyLabel = '指标卡片';
  else if (/card|panel|box|modal|dialog/i.test(classesJoined)) friendlyLabel = '卡片容器';
  else if (/list|item|row|feed|danmaku|bullet/i.test(classesJoined)) friendlyLabel = '列表项';
  else if (tag === 'p' || tag === 'span' || tag === 'label') friendlyLabel = '文本元素';

  return { friendlyLabel, isChart, isCanvas, isButton, isInput };
}

function buildUniqueSelector(el: Element, doc: Document): string {
  const id = el.getAttribute('id');
  if (id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(id) && !id.startsWith('__')) {
    const sel = `#${escapeCssIdent(id)}`;
    try {
      if (doc.querySelectorAll(sel).length === 1) return sel;
    } catch {
      // ignore invalid selector
    }
  }

  const testId = el.getAttribute('data-testid') || el.getAttribute('data-id');
  if (testId) {
    const attrName = el.hasAttribute('data-testid') ? 'data-testid' : 'data-id';
    const sel = `[${attrName}="${testId.replace(/"/g, '\\"')}"]`;
    try {
      if (doc.querySelectorAll(sel).length === 1) return sel;
    } catch {
      // ignore
    }
  }

  const parts: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur.tagName.toLowerCase() !== 'html' && cur.tagName.toLowerCase() !== 'body' && depth < 5) {
    const tag = cur.tagName.toLowerCase();
    const curId = cur.getAttribute('id');
    if (curId && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(curId) && !curId.startsWith('__')) {
      parts.unshift(`#${escapeCssIdent(curId)}`);
      break;
    }

    const classes = cleanClassList(cur).slice(0, 2);
    let part = classes.length > 0 ? `${tag}.${classes.map(escapeCssIdent).join('.')}` : tag;

    const parent: Element | null = cur.parentElement;
    if (parent) {
      const sameTagSiblings = Array.from(parent.children).filter((s) => s.tagName === cur!.tagName);
      if (sameTagSiblings.length > 1) {
        const idx = sameTagSiblings.indexOf(cur) + 1;
        part += `:nth-of-type(${idx})`;
      }
    }

    parts.unshift(part);
    const candidate = parts.join(' > ');
    try {
      if (doc.querySelectorAll(candidate).length === 1) return candidate;
    } catch {
      // keep walking
    }
    cur = parent;
    depth++;
  }

  return parts.join(' > ') || el.tagName.toLowerCase();
}

function buildSanitizedHtmlSnippet(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  // Strip picker overlay nodes if any
  clone.querySelectorAll?.(`[${OVERLAY_ATTR}]`).forEach((n) => n.remove());
  // Truncate verbose SVG / canvas / data-uri payloads
  clone.querySelectorAll?.('svg').forEach((svg) => {
    svg.innerHTML = '<!-- svg -->';
  });
  clone.querySelectorAll?.('img').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('data:') && src.length > 64) {
      img.setAttribute('src', `${src.slice(0, 48)}...`);
    }
  });
  // Strip Vue scoped data-v-* attributes for cleaner AI matching
  const stripDataV = (node: Element) => {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith('data-v-')) {
        node.removeAttribute(attr.name);
      }
    }
    Array.from(node.children).slice(0, 12).forEach(stripDataV);
  };
  stripDataV(clone);

  const compact = clone.outerHTML.replace(/\s+/g, ' ').trim();
  return compact.length > 420 ? `${compact.slice(0, 420)}...` : compact;
}

function extractContext(el: Element, doc: Document, win: Window): PickedElementContext {
  const rect = el.getBoundingClientRect();
  const cs = win.getComputedStyle(el);
  const traits = detectElementTraits(el);
  const selector = buildUniqueSelector(el, doc);

  // Build ancestor chain (up to 4 parents, excluding html/body)
  const ancestors: PickedAncestorItem[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur.tagName.toLowerCase() !== 'body' && cur.tagName.toLowerCase() !== 'html' && depth <= 4) {
    ancestors.unshift({
      label: getShortNodeLabel(cur),
      tagName: cur.tagName.toLowerCase(),
      selector: buildUniqueSelector(cur, doc),
      depthFromTarget: depth,
    });
    cur = cur.parentElement;
    depth++;
  }

  const domPath = ancestors.map((a) => a.label).join(' › ');
  const rawText = ((el as HTMLElement).innerText || el.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  const textSnippet = rawText.length > 160 ? `${rawText.slice(0, 160)}...` : rawText;

  let pageUrl = '';
  try {
    pageUrl = `${win.location.pathname}${win.location.hash || ''}`;
  } catch {
    pageUrl = '';
  }

  return {
    tagName: el.tagName.toLowerCase(),
    friendlyLabel: traits.friendlyLabel,
    selector,
    domPath,
    textSnippet,
    htmlSnippet: buildSanitizedHtmlSnippet(el),
    pageUrl,
    isChart: traits.isChart,
    isCanvas: traits.isCanvas,
    isButton: traits.isButton,
    isInput: traits.isInput,
    rect: {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    styles: {
      color: cs.color || '',
      backgroundColor: cs.backgroundColor || '',
      fontSize: cs.fontSize || '',
      fontWeight: cs.fontWeight || '',
      borderRadius: cs.borderRadius || '',
      display: cs.display || '',
    },
    ancestors,
  };
}

function isIgnorableElement(el: Element | null): boolean {
  if (!el) return true;
  if (el.closest?.(`[${OVERLAY_ATTR}]`)) return true;
  const tag = el.tagName.toLowerCase();
  return tag === 'html' || tag === 'body' || tag === 'head' || tag === 'script' || tag === 'style';
}

function resolveSmartTarget(rawEl: Element | null): Element | null {
  if (!rawEl || isIgnorableElement(rawEl)) return null;
  // If user hovers an ECharts internal canvas/div, promote to the ECharts container for much cleaner context
  const echartsRoot = rawEl.closest?.('[_echarts_instance_]');
  if (echartsRoot) return echartsRoot;
  // Promote SVG sub-primitives or inline labels directly inside a button/link to the interactive control itself
  const tag = rawEl.tagName.toLowerCase();
  if (['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'tspan'].includes(tag)) {
    return rawEl.closest('button, a, svg') || rawEl.parentElement;
  }
  if (['span', 'strong', 'em', 'b', 'i', 'small', 'svg'].includes(tag)) {
    const interactiveParent = rawEl.closest('button, a');
    if (interactiveParent) return interactiveParent;
  }
  return rawEl;
}

export function attachIframeVisualPicker(
  iframe: HTMLIFrameElement,
  callbacks: VisualPickerCallbacks,
): VisualPickerController | null {
  let doc: Document | null = null;
  let win: Window | null = null;
  try {
    doc = iframe.contentDocument;
    win = iframe.contentWindow;
  } catch {
    callbacks.onError?.('当前预览页为跨域页面，无法开启 DOM 点选');
    return null;
  }
  if (!doc || !win || !doc.body) {
    callbacks.onError?.('预览页尚未加载完成，请稍候再试');
    return null;
  }

  // Remove any leftover overlay
  doc.getElementById(STYLE_ID)?.remove();
  doc.getElementById(ROOT_ID)?.remove();

  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.setAttribute(OVERLAY_ATTR, '1');
  styleEl.textContent = `
    html, body, body * {
      cursor: crosshair !important;
    }
    #${ROOT_ID} {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483645;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .lc-picker-hover-box {
      position: fixed;
      display: none;
      pointer-events: none;
      border: 2px dashed #38bdf8;
      background: rgba(56, 189, 248, 0.13);
      border-radius: 6px;
      box-shadow: 0 0 0 1px rgba(14, 165, 233, 0.25), 0 0 18px rgba(56, 189, 248, 0.35);
      transition: left 0.06s ease-out, top 0.06s ease-out, width 0.06s ease-out, height 0.06s ease-out;
      box-sizing: border-box;
    }
    .lc-picker-hover-tag {
      position: absolute;
      left: -2px;
      top: -26px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 8px;
      border-radius: 6px;
      background: rgba(8, 15, 34, 0.94);
      border: 1px solid rgba(56, 189, 248, 0.72);
      color: #e0f2fe;
      font-size: 11px;
      font-weight: 700;
      line-height: 18px;
      white-space: nowrap;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
    }
    .lc-picker-hover-tag.below {
      top: auto;
      bottom: -26px;
    }
    .lc-picker-hover-dim {
      color: #7dd3fc;
      font-weight: 500;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .lc-picker-selected-box {
      position: fixed;
      display: none;
      pointer-events: none;
      border: 2px solid #818cf8;
      background: rgba(99, 102, 241, 0.14);
      border-radius: 8px;
      box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.22), 0 0 26px rgba(99, 102, 241, 0.5);
      box-sizing: border-box;
    }
    .lc-picker-selected-tag {
      position: absolute;
      left: -2px;
      top: -26px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: 6px;
      background: linear-gradient(135deg, #4f46e5, #0284c7);
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      line-height: 18px;
      white-space: nowrap;
      box-shadow: 0 6px 18px rgba(79, 70, 229, 0.55);
    }
    .lc-picker-selected-tag.below {
      top: auto;
      bottom: -26px;
    }
  `;
  (doc.head || doc.documentElement).appendChild(styleEl);

  const rootEl = doc.createElement('div');
  rootEl.id = ROOT_ID;
  rootEl.setAttribute(OVERLAY_ATTR, '1');

  const hoverBox = doc.createElement('div');
  hoverBox.className = 'lc-picker-hover-box';
  hoverBox.setAttribute(OVERLAY_ATTR, '1');
  const hoverTag = doc.createElement('div');
  hoverTag.className = 'lc-picker-hover-tag';
  hoverBox.appendChild(hoverTag);

  const selectedBox = doc.createElement('div');
  selectedBox.className = 'lc-picker-selected-box';
  selectedBox.setAttribute(OVERLAY_ATTR, '1');
  const selectedTag = doc.createElement('div');
  selectedTag.className = 'lc-picker-selected-tag';
  selectedBox.appendChild(selectedTag);

  rootEl.appendChild(hoverBox);
  rootEl.appendChild(selectedBox);
  doc.body.appendChild(rootEl);

  let hoveredEl: Element | null = null;
  let selectedEl: Element | null = null;

  const positionBox = (box: HTMLDivElement, tagEl: HTMLDivElement, el: Element | null, mode: 'hover' | 'selected') => {
    if (!el || !doc?.contains(el)) {
      box.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = `${Math.max(0, r.left)}px`;
    box.style.top = `${Math.max(0, r.top)}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;

    const traits = detectElementTraits(el);
    const shortLabel = getShortNodeLabel(el);
    const dim = `${Math.round(r.width)}×${Math.round(r.height)}`;
    if (mode === 'hover') {
      hoverTag.innerHTML = `<span>${traits.friendlyLabel}</span><span class="lc-picker-hover-dim">${shortLabel} · ${dim}</span>`;
    } else {
      selectedTag.textContent = `已锁定 · ${traits.friendlyLabel} (${shortLabel})`;
    }
    tagEl.classList.toggle('below', r.top < 32);
  };

  const handleMouseMove = (e: MouseEvent) => {
    const raw = doc?.elementFromPoint(e.clientX, e.clientY) || null;
    const target = resolveSmartTarget(raw);
    if (target === hoveredEl) return;
    hoveredEl = target;
    if (!target || target === selectedEl) {
      hoverBox.style.display = 'none';
      callbacks.onHover?.(null);
      return;
    }
    positionBox(hoverBox, hoverTag, target, 'hover');
    if (doc && win) {
      callbacks.onHover?.(extractContext(target, doc, win));
    }
  };

  const handleMouseLeave = () => {
    hoveredEl = null;
    hoverBox.style.display = 'none';
    callbacks.onHover?.(null);
  };

  const interceptClickLike = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  const handleClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const raw = doc?.elementFromPoint(e.clientX, e.clientY) || null;
    const target = resolveSmartTarget(raw);
    if (!target || !doc || !win) return;
    selectedEl = target;
    hoverBox.style.display = 'none';
    positionBox(selectedBox, selectedTag, selectedEl, 'selected');
    callbacks.onSelect(extractContext(selectedEl, doc, win));
  };

  const handleScrollOrResize = () => {
    if (hoveredEl && hoveredEl !== selectedEl) {
      positionBox(hoverBox, hoverTag, hoveredEl, 'hover');
    }
    if (selectedEl) {
      positionBox(selectedBox, selectedTag, selectedEl, 'selected');
    }
  };

  doc.addEventListener('mousemove', handleMouseMove, true);
  doc.addEventListener('mouseleave', handleMouseLeave, true);
  doc.addEventListener('mousedown', interceptClickLike, true);
  doc.addEventListener('mouseup', interceptClickLike, true);
  doc.addEventListener('click', handleClick, true);
  win.addEventListener('scroll', handleScrollOrResize, true);
  win.addEventListener('resize', handleScrollOrResize, true);

  return {
    selectAncestor(depthFromTarget: number) {
      if (!selectedEl || !doc || !win) return;
      let cur: Element | null = selectedEl;
      for (let i = 0; i < depthFromTarget && cur; i++) {
        const p: Element | null = cur.parentElement;
        if (!p || isIgnorableElement(p)) break;
        cur = p;
      }
      if (!cur || cur === selectedEl) return;
      selectedEl = cur;
      positionBox(selectedBox, selectedTag, selectedEl, 'selected');
      callbacks.onSelect(extractContext(selectedEl, doc, win));
    },
    clearSelection() {
      selectedEl = null;
      selectedBox.style.display = 'none';
    },
    refreshOverlay() {
      handleScrollOrResize();
    },
    destroy() {
      try {
        doc?.removeEventListener('mousemove', handleMouseMove, true);
        doc?.removeEventListener('mouseleave', handleMouseLeave, true);
        doc?.removeEventListener('mousedown', interceptClickLike, true);
        doc?.removeEventListener('mouseup', interceptClickLike, true);
        doc?.removeEventListener('click', handleClick, true);
        win?.removeEventListener('scroll', handleScrollOrResize, true);
        win?.removeEventListener('resize', handleScrollOrResize, true);
        styleEl.remove();
        rootEl.remove();
      } catch {
        // iframe may have navigated or unmounted
      }
    },
  };
}

export function getVisualEditQuickSuggestions(ctx: PickedElementContext): string[] {
  if (ctx.isChart) {
    return [
      '调整该图表配色与标签排布，防止文字重叠',
      '切换为更直观的图表展示形式并补充数值标签',
      '放大该图表高度并优化图例与坐标轴可读性',
    ];
  }
  if (ctx.isCanvas) {
    return [
      '增强画面光影与粒子反馈特效',
      '优化交互手感、碰撞判定与视觉清晰度',
      '调整画布配色与 HUD 计分显示层次',
    ];
  }
  if (ctx.isButton) {
    return [
      '增强按钮渐变高亮与悬停反馈动效',
      '放大按钮尺寸并优化文案使其更醒目',
      '调整按钮配色与圆角风格以匹配整体主题',
    ];
  }
  if (ctx.isInput) {
    return [
      '优化输入框高度、边框高亮与占位提示文案',
      '增加一键清空与输入校验提示',
      '增强移动端触控友好度与聚焦光效',
    ];
  }
  return [
    '优化该区域排版间距，消除多余空白',
    '增强视觉层次、配色对比与边框光效',
    '精简冗余信息并突出核心数据展示',
  ];
}

export function buildVisualEditPrompt(input: {
  projectName: string;
  appId: string;
  projectKind: 'miniapp' | 'minigame' | 'dashboard' | 'slides' | 'scene3d' | 'promo';
  instruction: string;
  element: PickedElementContext;
}): string {
  const kindLabelMap: Record<string, string> = {
    miniapp: 'AI 小程序',
    minigame: 'AI 小游戏',
    dashboard: 'AI 数据大屏',
    slides: 'AI 交互式演讲 PPT',
    scene3d: 'AI 3D 交互展厅',
    promo: 'AI 动态宣传视频 / 海报',
  };
  const kindLabel = kindLabelMap[input.projectKind] || 'AI 小程序';
  const el = input.element;
  const styleSummary = [
    `${el.rect.width}×${el.rect.height}px`,
    el.styles.color ? `color=${el.styles.color}` : '',
    el.styles.backgroundColor && el.styles.backgroundColor !== 'rgba(0, 0, 0, 0)'
      ? `bg=${el.styles.backgroundColor}`
      : '',
    el.styles.fontSize ? `font=${el.styles.fontSize}` : '',
    el.styles.borderRadius && el.styles.borderRadius !== '0px' ? `radius=${el.styles.borderRadius}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return [
    `[可视化点选精修] 请对当前项目「${input.projectName}」（appId: ${input.appId}，类型: ${kindLabel}）中选中的界面元素进行精准修改：`,
    '',
    '【修改需求】',
    input.instruction.trim(),
    '',
    '【选中元素定位信息】',
    el.pageUrl ? `- 预览路径：${el.pageUrl}` : '',
    `- 元素类型：${el.friendlyLabel}（<${el.tagName}>）`,
    `- CSS 选择器：\`${el.selector}\``,
    `- 层级路径：${el.domPath}`,
    `- 文本内容：${el.textSnippet || '（无纯文本）'}`,
    `- 当前尺寸与样式：${styleSummary}`,
    '- DOM 片段：',
    '```html',
    el.htmlSnippet,
    '```',
    '',
    '【工程与提速约束】',
    '1. 请优先使用局部精准修改（仅改目标组件与样式），严禁整文件重写无关代码，严禁破坏已有功能及 data/ 持久化数据。',
    '2. 修改完成后直接调用一次 loomcraft_miniprogram.build（传入 auto_ready=true），一步完成规范校验、极速增量构建与实时预览刷新。',
  ]
    .filter((line) => line !== '')
    .join('\n');
}
