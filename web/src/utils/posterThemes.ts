import { getProjectKindMeta } from './projectKinds';

export interface PosterTheme {
  bg: string;
  accent: string;
  icon: string;
  svg: string;
}

export const POSTER_THEMES: Record<string, PosterTheme> = {
  动作射击: {
    bg: 'linear-gradient(135deg, #090d26 0%, #1e1b4b 52%, #083344 100%)',
    accent: 'rgba(34, 211, 238, 0.5)',
    icon: 'rocket',
    svg: '<circle cx="290" cy="40" r="68" fill="none" stroke="rgba(34,211,238,0.22)" stroke-width="1.5" stroke-dasharray="6 5"/><circle cx="290" cy="40" r="40" fill="rgba(56,189,248,0.12)"/><path d="M25 125 L120 70 L210 105 L335 30" fill="none" stroke="rgba(129,140,248,0.35)" stroke-width="2"/><polygon points="75,45 96,55 75,65 81,55" fill="rgba(34,211,238,0.55)"/><circle cx="55" cy="30" r="2" fill="#e0f2fe"/><circle cx="150" cy="24" r="2.2" fill="#a5b4fc"/><circle cx="220" cy="128" r="2" fill="#67e8f9"/>',
  },
  策略塔防: {
    bg: 'linear-gradient(135deg, #270b14 0%, #451a03 55%, #1e293b 100%)',
    accent: 'rgba(251, 191, 36, 0.5)',
    icon: 'shield',
    svg: '<g stroke="rgba(251,191,36,0.2)" fill="none" stroke-width="1.4"><polygon points="60,25 90,42 90,76 60,93 30,76 30,42"/><polygon points="120,59 150,76 150,110 120,127 90,110 90,76"/><polygon points="295,30 330,50 330,90 295,110 260,90 260,50"/></g><path d="M260 128 H340 V110 H328 V118 H314 V110 H300 V118 H286 V110 H272 V118 H260 Z" fill="rgba(245,158,11,0.22)"/>',
  },
  休闲益智: {
    bg: 'linear-gradient(135deg, #1e1038 0%, #4c1d95 50%, #831843 100%)',
    accent: 'rgba(244, 114, 182, 0.52)',
    icon: 'gamepad',
    svg: '<rect x="34" y="28" width="46" height="16" rx="4" fill="rgba(244,114,182,0.28)"/><rect x="88" y="28" width="46" height="16" rx="4" fill="rgba(56,189,248,0.28)"/><rect x="60" y="50" width="46" height="16" rx="4" fill="rgba(250,204,21,0.26)"/><path d="M90 132 Q190 35 305 110" fill="none" stroke="rgba(244,114,182,0.4)" stroke-width="2" stroke-dasharray="5 5"/><circle cx="298" cy="104" r="14" fill="rgba(244,114,182,0.32)" stroke="rgba(255,255,255,0.45)" stroke-width="1.5"/>',
  },
  效率工具: {
    bg: 'linear-gradient(135deg, #042f2e 0%, #0f3d3e 52%, #0f172a 100%)',
    accent: 'rgba(52, 211, 153, 0.48)',
    icon: 'zap',
    svg: '<g stroke="rgba(45,212,191,0.16)" stroke-width="1"><line x1="0" y1="40" x2="360" y2="40"/><line x1="0" y1="80" x2="360" y2="80"/><line x1="0" y1="120" x2="360" y2="120"/><line x1="90" y1="0" x2="90" y2="150"/><line x1="270" y1="0" x2="270" y2="150"/></g><rect x="252" y="84" width="16" height="44" rx="4" fill="rgba(52,211,153,0.3)"/><rect x="276" y="60" width="16" height="68" rx="4" fill="rgba(45,212,191,0.4)"/><rect x="300" y="38" width="16" height="90" rx="4" fill="rgba(16,185,129,0.52)"/>',
  },
  趣味测评: {
    bg: 'linear-gradient(135deg, #1e1b4b 0%, #3730a3 52%, #581c87 100%)',
    accent: 'rgba(167, 139, 250, 0.5)',
    icon: 'sparkles',
    svg: '<polygon points="295,22 338,65 295,122 252,65" fill="rgba(167,139,250,0.16)" stroke="rgba(196,181,253,0.4)" stroke-width="1.6"/><polygon points="295,42 322,68 295,102 268,68" fill="rgba(99,102,241,0.22)"/><circle cx="66" cy="94" r="46" fill="none" stroke="rgba(167,139,250,0.22)" stroke-width="1.5"/>',
  },
  生活记录: {
    bg: 'linear-gradient(135deg, #3b0724 0%, #831843 52%, #431407 100%)',
    accent: 'rgba(251, 113, 133, 0.5)',
    icon: 'book-open',
    svg: '<circle cx="82" cy="76" r="44" fill="rgba(251,113,133,0.18)"/><circle cx="122" cy="76" r="44" fill="rgba(253,186,116,0.14)"/><path d="M240 42 H330 M240 64 H316 M240 86 H324 M240 108 H296" stroke="rgba(254,205,211,0.32)" stroke-width="2.5" stroke-linecap="round"/>',
  },
  健康管理: {
    bg: 'linear-gradient(135deg, #052e16 0%, #065f46 52%, #0f172a 100%)',
    accent: 'rgba(74, 222, 128, 0.5)',
    icon: 'activity',
    svg: '<polyline points="12,86 78,86 98,42 120,116 142,64 158,86 238,86 258,48 278,108 296,86 348,86" fill="none" stroke="rgba(74,222,128,0.45)" stroke-width="2.4" stroke-linejoin="round"/><circle cx="290" cy="40" r="32" fill="rgba(16,185,129,0.14)"/>',
  },
  开发工具: {
    bg: 'linear-gradient(135deg, #020617 0%, #0f172a 55%, #1e3a8a 100%)',
    accent: 'rgba(56, 189, 248, 0.5)',
    icon: 'code',
    svg: '<rect x="24" y="24" width="124" height="88" rx="10" fill="rgba(15,23,42,0.55)" stroke="rgba(56,189,248,0.28)"/><line x1="40" y1="48" x2="96" y2="48" stroke="rgba(56,189,248,0.45)" stroke-width="3" stroke-linecap="round"/><line x1="40" y1="68" x2="124" y2="68" stroke="rgba(129,140,248,0.45)" stroke-width="3" stroke-linecap="round"/><line x1="40" y1="88" x2="82" y2="88" stroke="rgba(52,211,153,0.45)" stroke-width="3" stroke-linecap="round"/><path d="M274 44 L250 72 L274 100 M312 44 L336 72 L312 100" fill="none" stroke="rgba(56,189,248,0.34)" stroke-width="3" stroke-linecap="round"/>',
  },
  趣味工具: {
    bg: 'linear-gradient(135deg, #2e1065 0%, #7c2d12 52%, #1e1b4b 100%)',
    accent: 'rgba(251, 146, 60, 0.5)',
    icon: 'sparkles',
    svg: '<rect x="44" y="64" width="10" height="44" rx="5" fill="rgba(251,146,60,0.42)"/><rect x="64" y="42" width="10" height="66" rx="5" fill="rgba(244,114,182,0.44)"/><rect x="84" y="54" width="10" height="54" rx="5" fill="rgba(167,139,250,0.44)"/><rect x="104" y="34" width="10" height="74" rx="5" fill="rgba(56,189,248,0.42)"/><circle cx="290" cy="76" r="52" fill="none" stroke="rgba(251,146,60,0.28)" stroke-width="2" stroke-dasharray="8 6"/>',
  },
  演讲汇报: {
    bg: 'linear-gradient(135deg, #052e2b 0%, #0f4c5c 52%, #0f172a 100%)',
    accent: 'rgba(52, 211, 153, 0.55)',
    icon: 'presentation',
    svg: '<rect x="34" y="24" width="140" height="86" rx="10" fill="rgba(15,23,42,0.52)" stroke="rgba(52,211,153,0.35)"/><polyline points="54,88 84,60 112,74 152,42" fill="none" stroke="rgba(52,211,153,0.75)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><rect x="236" y="32" width="88" height="16" rx="6" fill="rgba(56,189,248,0.28)"/><rect x="236" y="58" width="68" height="10" rx="5" fill="rgba(148,163,184,0.24)"/><rect x="236" y="78" width="76" height="10" rx="5" fill="rgba(148,163,184,0.24)"/>',
  },
  '3D 展厅': {
    bg: 'linear-gradient(135deg, #0b1120 0%, #1d2b64 52%, #0c4a6e 100%)',
    accent: 'rgba(56, 189, 248, 0.58)',
    icon: 'box',
    svg: '<g fill="none" stroke="rgba(56,189,248,0.42)" stroke-width="1.8"><polygon points="285,22 332,48 332,102 285,128 238,102 238,48"/><line x1="285" y1="75" x2="285" y2="128"/><line x1="285" y1="75" x2="332" y2="48"/><line x1="285" y1="75" x2="238" y2="48"/></g><circle cx="88" cy="76" r="46" fill="none" stroke="rgba(129,140,248,0.28)" stroke-dasharray="5 5"/><circle cx="88" cy="76" r="18" fill="rgba(56,189,248,0.22)"/>',
  },
  宣传视频: {
    bg: 'linear-gradient(135deg, #2a0a1f 0%, #701a75 48%, #1e1b4b 100%)',
    accent: 'rgba(244, 114, 182, 0.6)',
    icon: 'film',
    svg: '<rect x="30" y="28" width="144" height="94" rx="12" fill="rgba(15,23,42,0.52)" stroke="rgba(244,114,182,0.45)"/><polygon points="92,56 126,75 92,94" fill="rgba(244,114,182,0.68)"/><line x1="220" y1="112" x2="336" y2="112" stroke="rgba(255,255,255,0.25)" stroke-width="4" stroke-linecap="round"/><line x1="220" y1="112" x2="294" y2="112" stroke="rgba(244,114,182,0.8)" stroke-width="4" stroke-linecap="round"/><circle cx="294" cy="112" r="6" fill="#f9a8d4"/>',
  },
};

export function getPosterTheme(item: any): PosterTheme {
  const cat = String(item?.category || '').trim();
  if (cat && POSTER_THEMES[cat]) return POSTER_THEMES[cat];
  if (item?.kind === 'minigame') return POSTER_THEMES['动作射击'];
  if (item?.kind === 'slides') return POSTER_THEMES['演讲汇报'];
  if (item?.kind === 'scene3d') return POSTER_THEMES['3D 展厅'];
  if (item?.kind === 'promo') return POSTER_THEMES['宣传视频'];
  if (item?.kind === 'dashboard') return POSTER_THEMES['开发工具'];
  return POSTER_THEMES['效率工具'];
}

export function kindBadgeClass(kind: unknown): string {
  const k = getProjectKindMeta(kind).kind;
  if (k === 'minigame') return 'badge-cyan';
  if (k === 'dashboard' || k === 'slides') return 'badge-green';
  if (k === 'promo') return 'badge-rose';
  if (k === 'scene3d') return 'badge-amber';
  return 'badge-indigo';
}

export function playCtaLabel(kind: unknown): string {
  const k = getProjectKindMeta(kind).kind;
  if (k === 'minigame') return '立即开玩';
  if (k === 'dashboard') return '查看大屏';
  if (k === 'slides') return '开始演示';
  if (k === 'scene3d') return '进入 3D 展厅';
  if (k === 'promo') return '播放宣传片';
  return '立即体验';
}
