import fs from 'node:fs';
import path from 'node:path';
import { ensureProjectSkeleton, type MiniprogramProjectPaths } from './storage.js';

export interface Scene3DTemplateInput {
  appId: string;
  name?: string;
  prompt?: string;
  notes?: string;
  templateName?: string;
}

function writeFile(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildStarterSceneConfig(displayName: string, prompt: string): Record<string, unknown> {
  return {
    title: displayName,
    subtitle: prompt.slice(0, 100) || 'Three.js WebGL 3D 交互展厅与数字孪生场景',
    cameraPresets: [
      { id: 'overview', label: '全景俯瞰', pos: [8.5, 6.2, 9.5], target: [0, 1.3, 0] },
      { id: 'core', label: '核心特写', pos: [3.8, 3.0, 4.2], target: [0, 1.8, 0] },
      { id: 'cluster', label: '算力机柜区', pos: [-6.5, 3.6, 5.2], target: [-2.4, 1.2, 0] },
      { id: 'hero', label: '低角仰视', pos: [0.5, 1.4, 8.8], target: [0, 2.0, 0] },
    ],
    hotspots: [
      {
        id: 'core-engine',
        title: '中央智造核心舱',
        category: '核心主控',
        status: 'active',
        metric: '算力负载 74% · 温度 42°C',
        description: '负责多智能体任务调度、全栈构建沙箱与实时数据总线分发，采用双环磁浮光栅视觉设计。',
        position: [0, 2.4, 0],
        cameraPos: [4.0, 3.2, 4.4],
        targetPos: [0, 2.0, 0],
      },
      {
        id: 'compute-rack',
        title: 'AI 算力节点矩阵',
        category: '基础设施',
        status: 'normal',
        metric: '8 节点在线 · 吞吐 1.8 GB/s',
        description: '高密度液冷机柜阵列，实时映射 CPU/内存/GPU 利用率并支持故障节点高亮预警。',
        position: [-2.8, 1.7, 0.2],
        cameraPos: [-6.4, 3.5, 4.6],
        targetPos: [-2.6, 1.4, 0],
      },
      {
        id: 'energy-tower',
        title: '边缘网关与通信塔',
        category: '网络互联',
        status: 'normal',
        metric: '延迟 11ms · 99.98% 可用',
        description: '支撑公网直链发布、手机扫码遥控与多租户安全隔离，提供毫秒级指令回传。',
        position: [2.8, 1.9, -0.3],
        cameraPos: [6.4, 3.6, 4.4],
        targetPos: [2.6, 1.5, -0.2],
      },
      {
        id: 'sensor-ring',
        title: '全息态势监测环',
        category: '数字孪生',
        status: 'warning',
        metric: '实时传感 128 路 · 1 条待检',
        description: '环绕主体的动态监测环，开启「爆炸拆解」可逐层透视内部结构与连接拓扑。',
        position: [0, 0.7, 2.5],
        cameraPos: [2.8, 2.4, 6.2],
        targetPos: [0, 1.1, 1.2],
      },
    ],
  };
}

export function initializeScene3DTemplate(input: Scene3DTemplateInput): MiniprogramProjectPaths {
  const paths = ensureProjectSkeleton(input.appId);
  const displayName = (input.name || input.appId).trim();
  const prompt = (input.prompt || '3D 交互展厅与数字孪生场景').trim();
  const notes = (input.notes || '无').trim();
  const templateName = input.templateName || 'loom-3d';
  const apiPrefix = `/api/scene3d/${input.appId}`;

  const starterConfig = buildStarterSceneConfig(displayName, prompt);
  const serializedConfig = JSON.stringify(starterConfig, null, 2);

  writeFile(
    paths.readmePath,
    `# ${displayName}（AI 3D 交互展厅 / 数字孪生）

由「织机智造 AI 智能体创作平台」Loom3D 引擎初始化的 Three.js WebGL 3D 场景项目。

## 项目信息
- App ID: \`${input.appId}\`
- 类型: 3D 交互展厅 / 数字孪生（Scene3D）
- 模板基座: \`${templateName}\`（Vue 3 + Three.js WebGL + OrbitControls + 3D 热点）
- 公开访问路径: \`/scene3d/${input.appId}/\`
- 自定义遥测接口前缀: \`${apiPrefix}/*\`

## 3D 场景需求
${prompt}

## 场景配置（两份必须同步）
- \`app/src/data/scene-config.json\`：前端打包初始配置
- \`data/scene-config.json\`：\`/config\` 接口返回的运行时配置（前端会覆盖打包配置）
- 热点坐标必须是有限数值：\`lat\`/\`lon\`（球体/地图类）或长度为 3 的 \`position\` 数组（舞台/展台类）

## 备注
${notes}
`,
  );

  writeFile(
    path.join(paths.docsDir, 'requirement.md'),
    `# 3D 交互展厅 / 数字孪生设计说明：${displayName}\n\n## 核心需求\n${prompt}\n\n## 基座内置能力\n- Three.js WebGL 渲染器 + OrbitControls 360° 阻尼交互（支持 PC 鼠标与手机双指触控）\n- 3D 热点实时屏幕投影 + 点击平滑镜头飞向聚焦 + 遥测详情面板\n- 支持「爆炸拆解」「自动巡航」「多相机视角预设」「全屏展示」\n- 核心场景建模位于 \`app/src/scene/buildScene.js\`\n\n## 场景配置（必须两份同步修改）\n- \`app/src/data/scene-config.json\`：随前端打包的初始配置\n- \`data/scene-config.json\`：\`server/index.js\` 的 \`/config\` 接口返回的**运行时配置**；前端加载后会用它覆盖打包配置\n\n> ⚠️ 只改其中一份会导致线上与源码不一致。构建校验会拦截「热点坐标系不一致」（例如服务端仍是 \`position\` 世界坐标、前端已改为 \`lat\`/\`lon\` 经纬度）并直接判定构建失败。两份都可用 \`loomcraft_miniprogram\` 的 \`read_file\` / \`write_file\` 直接读写，请成对修改。\n>\n> 每个热点必须提供可用坐标：有限数值的 \`lat\` + \`lon\`（球体/地图类场景），或长度为 3 的有限数值 \`position\` 数组（舞台/展台类场景）。坐标缺失会让 3D 场景装配抛出 \`createRadialGradient non-finite\` 并整场景失败。\n`,
  );

  writeFile(path.join(paths.dataDir, 'scene-config.json'), serializedConfig);
  writeFile(path.join(paths.appDir, 'src', 'data', 'scene-config.json'), serializedConfig);

  writeFile(
    path.join(paths.serverDir, 'package.json'),
    JSON.stringify(
      {
        name: `${input.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}-server`,
        private: true,
        version: '0.1.0',
        type: 'module',
        dependencies: {},
      },
      null,
      2,
    ),
  );
  writeFile(path.join(paths.serverDir, 'loomcraft.server.json'), JSON.stringify({ enabled: true }, null, 2));
  writeFile(
    path.join(paths.serverDir, 'index.js'),
    `import fs from 'node:fs';
import path from 'node:path';

export async function handle(req, ctx) {
  const reqPath = req.path || '/';
  if (reqPath === '/health') {
    return { status: 200, body: { ok: true, kind: 'scene3d', appId: ctx.appId } };
  }
  if (reqPath === '/config' && req.method === 'GET') {
    const filePath = path.join(ctx.dataDir, 'scene-config.json');
    if (fs.existsSync(filePath)) {
      return { status: 200, body: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
    return { status: 404, body: { error: 'scene-config.json not found' } };
  }
  if (reqPath === '/telemetry' && req.method === 'GET') {
    const t = Math.floor(Date.now() / 1000);
    return {
      status: 200,
      body: {
        ok: true,
        timestamp: Date.now(),
        loadPct: 68 + (t % 15),
        tempC: 40 + (t % 6),
        latencyMs: 9 + (t % 5),
        onlineNodes: 8,
      },
    };
  }
  return { status: 404, body: { error: 'Not found', path: reqPath } };
}
`,
  );

  writeFile(
    path.join(paths.appDir, 'package.json'),
    JSON.stringify(
      {
        name: input.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
        private: true,
        version: '0.1.0',
        type: 'module',
        scripts: {
          dev: 'vite',
          build: 'vite build',
        },
        dependencies: {
          vue: '^3.5.13',
          three: '^0.172.0',
        },
        devDependencies: {
          '@vitejs/plugin-vue': '^5.2.1',
          vite: '^6.0.0',
        },
      },
      null,
      2,
    ),
  );

  writeFile(
    path.join(paths.appDir, 'vite.config.js'),
    `import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
`,
  );

  writeFile(
    path.join(paths.appDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(displayName)} · 织机智造 3D 展厅</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'main.js'),
    `import { createApp } from 'vue';
import App from './App.vue';

createApp(App).mount('#app');
`,
  );

  // Modular 3D scene builder so the agent can cleanly customize geometry/materials without touching UI shell
  writeFile(
    path.join(paths.appDir, 'src', 'scene', 'buildScene.js'),
    `import * as THREE from 'three';

/**
 * Builds the interactive 3D showroom / digital twin objects.
 * Returns { explodeParts, update(elapsed, dt) } for animation & explode transitions.
 */
export function buildCustom3DScene(scene) {
  const explodeParts = [];
  const registerExplode = (obj, offset) => {
    explodeParts.push({
      obj,
      base: obj.position.clone(),
      offset: new THREE.Vector3(offset[0], offset[1], offset[2]),
    });
  };

  // Floor stage & luminous cyber grid
  const platformGeo = new THREE.CylinderGeometry(5.6, 6.0, 0.28, 64);
  const platformMat = new THREE.MeshStandardMaterial({
    color: 0x0b142a,
    metalness: 0.72,
    roughness: 0.28,
  });
  const platform = new THREE.Mesh(platformGeo, platformMat);
  platform.position.y = -0.14;
  platform.receiveShadow = true;
  scene.add(platform);

  const grid = new THREE.GridHelper(28, 28, 0x38bdf8, 0x1e293b);
  grid.position.y = -0.27;
  scene.add(grid);

  // Outer luminous ring
  const ringGeo = new THREE.TorusGeometry(4.4, 0.045, 16, 120);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const outerRing = new THREE.Mesh(ringGeo, ringMat);
  outerRing.rotation.x = Math.PI / 2;
  outerRing.position.y = 0.06;
  scene.add(outerRing);
  registerExplode(outerRing, [0, -0.6, 0]);

  // Central holographic core assembly
  const coreGroup = new THREE.Group();
  coreGroup.position.set(0, 1.85, 0);

  const coreMesh = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.95, 1),
    new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.65,
      metalness: 0.45,
      roughness: 0.18,
      wireframe: false,
    }),
  );
  coreGroup.add(coreMesh);

  const wireShell = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.25, 1),
    new THREE.MeshBasicMaterial({ color: 0x818cf8, wireframe: true, transparent: true, opacity: 0.42 }),
  );
  coreGroup.add(wireShell);

  const gyro1 = new THREE.Mesh(
    new THREE.TorusGeometry(1.55, 0.04, 16, 80),
    new THREE.MeshStandardMaterial({ color: 0x6366f1, emissive: 0x4f46e5, emissiveIntensity: 0.5, metalness: 0.8, roughness: 0.2 }),
  );
  coreGroup.add(gyro1);

  const gyro2 = new THREE.Mesh(
    new THREE.TorusGeometry(1.82, 0.032, 16, 80),
    new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x06b6d4, emissiveIntensity: 0.5, metalness: 0.8, roughness: 0.2 }),
  );
  gyro2.rotation.x = Math.PI / 3;
  coreGroup.add(gyro2);

  scene.add(coreGroup);
  registerExplode(coreGroup, [0, 1.35, 0]);

  // Left Wing: AI Compute Rack Cluster
  const rackGroup = new THREE.Group();
  rackGroup.position.set(-2.8, 0, 0.2);
  for (let i = 0; i < 3; i++) {
    const rack = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 2.1, 0.82),
      new THREE.MeshStandardMaterial({ color: 0x16223e, metalness: 0.78, roughness: 0.26 }),
    );
    rack.position.set(0, 1.05, (i - 1) * 1.15);
    rackGroup.add(rack);

    for (let led = 0; led < 4; led++) {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, 0.07, 0.55),
        new THREE.MeshBasicMaterial({ color: led === 0 ? 0x34d399 : 0x38bdf8 }),
      );
      strip.position.set(0.02, 0.48 + led * 0.42, (i - 1) * 1.15);
      rackGroup.add(strip);
    }
  }
  scene.add(rackGroup);
  registerExplode(rackGroup, [-1.5, 0.3, 0.4]);

  // Right Wing: Edge Gateway & Telemetry Tower
  const towerGroup = new THREE.Group();
  towerGroup.position.set(2.8, 0, -0.3);
  const towerBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.65, 0.9, 2.4, 8),
    new THREE.MeshStandardMaterial({ color: 0x172544, metalness: 0.75, roughness: 0.25 }),
  );
  towerBase.position.y = 1.2;
  towerGroup.add(towerBase);

  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 24, 24),
    new THREE.MeshStandardMaterial({ color: 0x34d399, emissive: 0x10b981, emissiveIntensity: 0.9 }),
  );
  beacon.position.y = 2.65;
  towerGroup.add(beacon);
  scene.add(towerGroup);
  registerExplode(towerGroup, [1.5, 0.45, -0.4]);

  // Floating Ambient Starfield Particles
  const count = 260;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * 28;
    positions[i * 3 + 1] = Math.random() * 14 + 0.4;
    positions[i * 3 + 2] = (Math.random() - 0.5) * 28;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const stars = new THREE.Points(
    pGeo,
    new THREE.PointsMaterial({ color: 0x7dd3fc, size: 0.08, transparent: true, opacity: 0.65 }),
  );
  scene.add(stars);

  return {
    explodeParts,
    update(elapsed) {
      coreMesh.rotation.y = elapsed * 0.65;
      coreMesh.rotation.x = Math.sin(elapsed * 0.5) * 0.25;
      wireShell.rotation.y = -elapsed * 0.35;
      gyro1.rotation.z = elapsed * 0.8;
      gyro1.rotation.x = Math.PI / 2 + Math.sin(elapsed * 0.6) * 0.35;
      gyro2.rotation.y = -elapsed * 0.7;
      beacon.scale.setScalar(1 + Math.sin(elapsed * 3.2) * 0.12);
      stars.rotation.y = elapsed * 0.03;
    },
  };
}
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'App.vue'),
    `<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import starterConfig from './data/scene-config.json';
import { buildCustom3DScene } from './scene/buildScene.js';

const API_PREFIX = '${apiPrefix}';
const config = ref(starterConfig);
const mountRef = ref(null);
const autoRotate = ref(true);
const exploded = ref(false);
const showHotspots = ref(true);
const activeHotspot = ref(null);
const activePresetId = ref(starterConfig.cameraPresets?.[0]?.id || 'overview');
const telemetry = ref(null);
const projectedHotspots = ref([]);

let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let animId = 0;
let explodeFactor = 0;
let flyAnim = null;
let resizeObs = null;
let telemetryTimer = null;

const hotspots = computed(() => config.value?.hotspots || []);
const presets = computed(() => config.value?.cameraPresets || []);

function flyTo(posArr, targetArr) {
  if (!camera || !controls) return;
  flyAnim = {
    startTime: performance.now(),
    duration: 750,
    fromPos: camera.position.clone(),
    toPos: new THREE.Vector3(posArr[0], posArr[1], posArr[2]),
    fromTarget: controls.target.clone(),
    toTarget: new THREE.Vector3(targetArr[0], targetArr[1], targetArr[2]),
  };
}

function selectPreset(p) {
  activePresetId.value = p.id;
  activeHotspot.value = null;
  flyTo(p.pos, p.target);
}

function selectHotspot(h) {
  activeHotspot.value = h;
  autoRotate.value = false;
  if (h.cameraPos && h.targetPos) {
    flyTo(h.cameraPos, h.targetPos);
  }
}

function resetCamera() {
  const first = presets.value[0];
  if (first) selectPreset(first);
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

async function fetchTelemetry() {
  try {
    const res = await fetch(API_PREFIX + '/telemetry');
    if (res.ok) telemetry.value = await res.json();
  } catch {
    // ignore
  }
}

onMounted(() => {
  const container = mountRef.value;
  if (!container) return;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050a18);
  scene.fog = new THREE.FogExp2(0x050a18, 0.032);

  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight;
  camera = new THREE.PerspectiveCamera(46, w / h, 0.1, 120);
  const initPreset = presets.value[0] || { pos: [8.5, 6.2, 9.5], target: [0, 1.3, 0] };
  camera.position.set(...initPreset.pos);

  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  container.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.maxPolarAngle = Math.PI / 2 - 0.04;
  controls.minDistance = 2.6;
  controls.maxDistance = 26;
  controls.target.set(...initPreset.target);

  // Studio 3-point cinematic lighting
  scene.add(new THREE.AmbientLight(0x94a3b8, 0.75));
  const keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.6);
  keyLight.position.set(8, 12, 8);
  scene.add(keyLight);
  const rimLight = new THREE.PointLight(0x38bdf8, 2.4, 24);
  rimLight.position.set(-6, 5, -5);
  scene.add(rimLight);
  const accentLight = new THREE.PointLight(0x818cf8, 2.0, 22);
  accentLight.position.set(6, 4, 6);
  scene.add(accentLight);

  const built = buildCustom3DScene(scene);
  const clock = new THREE.Clock();
  const tempVec = new THREE.Vector3();

  const animate = () => {
    animId = requestAnimationFrame(animate);
    const dt = clock.getDelta();
    const elapsed = clock.elapsedTime;

    controls.autoRotate = autoRotate.value && !flyAnim;
    controls.autoRotateSpeed = 0.9;

    // Smooth camera fly-to interpolation
    if (flyAnim) {
      const p = Math.min(1, (performance.now() - flyAnim.startTime) / flyAnim.duration);
      const ease = 1 - Math.pow(1 - p, 3);
      camera.position.lerpVectors(flyAnim.fromPos, flyAnim.toPos, ease);
      controls.target.lerpVectors(flyAnim.fromTarget, flyAnim.toTarget, ease);
      if (p >= 1) flyAnim = null;
    }

    // Smooth explode animation
    const targetExplode = exploded.value ? 1 : 0;
    explodeFactor += (targetExplode - explodeFactor) * Math.min(1, dt * 6);
    for (const part of built.explodeParts || []) {
      part.obj.position.copy(part.base).addScaledVector(part.offset, explodeFactor);
    }

    built.update?.(elapsed, dt);
    controls.update();
    renderer.render(scene, camera);

    // Project 3D hotspot anchors into 2D screen space
    if (showHotspots.value) {
      const cw = container.clientWidth || 1;
      const ch = container.clientHeight || 1;
      projectedHotspots.value = hotspots.value.map((hs) => {
        tempVec.set(hs.position[0], hs.position[1], hs.position[2]);
        tempVec.project(camera);
        const visible = tempVec.z < 1 && tempVec.x >= -1.1 && tempVec.x <= 1.1 && tempVec.y >= -1.1 && tempVec.y <= 1.1;
        return {
          ...hs,
          visible,
          x: (tempVec.x * 0.5 + 0.5) * cw,
          y: (-tempVec.y * 0.5 + 0.5) * ch,
        };
      });
    } else {
      projectedHotspots.value = [];
    }
  };
  animate();

  resizeObs = new ResizeObserver(() => {
    if (!container || !renderer || !camera) return;
    const nw = container.clientWidth || 1;
    const nh = container.clientHeight || 1;
    camera.aspect = nw / nh;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, nh);
  });
  resizeObs.observe(container);

  void fetchTelemetry();
  telemetryTimer = window.setInterval(fetchTelemetry, 4000);
});

onUnmounted(() => {
  cancelAnimationFrame(animId);
  resizeObs?.disconnect();
  if (telemetryTimer) clearInterval(telemetryTimer);
  controls?.dispose();
  renderer?.dispose();
});
</script>

<template>
  <div class="scene-root">
    <div ref="mountRef" class="webgl-stage"></div>

    <!-- Projected 3D Hotspot Markers -->
    <button
      v-for="hs in projectedHotspots"
      v-show="hs.visible"
      :key="hs.id"
      class="hotspot-pin"
      :class="[hs.status, { active: activeHotspot?.id === hs.id }]"
      :style="{ left: hs.x + 'px', top: hs.y + 'px' }"
      @click="selectHotspot(hs)"
    >
      <span class="pin-dot"></span>
      <span class="pin-label">{{ hs.title }}</span>
    </button>

    <!-- Top Floating HUD -->
    <header class="hud-top">
      <div class="hud-brand">
        <span class="hud-badge">LOOM3D · 数字孪生</span>
        <h1>{{ config.title }}</h1>
        <span v-if="telemetry" class="hud-telem">
          负载 {{ telemetry.loadPct }}% · {{ telemetry.tempC }}°C · {{ telemetry.latencyMs }}ms
        </span>
      </div>
      <div class="hud-tools">
        <button class="hud-btn" :class="{ active: autoRotate }" @click="autoRotate = !autoRotate">自动巡航</button>
        <button class="hud-btn" :class="{ active: exploded }" @click="exploded = !exploded">爆炸拆解</button>
        <button class="hud-btn" :class="{ active: showHotspots }" @click="showHotspots = !showHotspots">3D 热点</button>
        <button class="hud-btn" @click="resetCamera">重置视角</button>
        <button class="hud-btn" @click="toggleFullscreen">全屏</button>
      </div>
    </header>

    <!-- Right Selected Hotspot Detail Drawer -->
    <aside v-if="activeHotspot" class="detail-card">
      <div class="detail-head">
        <span class="detail-cat">{{ activeHotspot.category || '3D 节点' }}</span>
        <button class="detail-close" @click="activeHotspot = null">×</button>
      </div>
      <h3>{{ activeHotspot.title }}</h3>
      <div class="detail-metric">{{ activeHotspot.metric }}</div>
      <p class="detail-desc">{{ activeHotspot.description }}</p>
    </aside>

    <!-- Bottom Camera Preset Switcher -->
    <footer class="hud-bottom">
      <button
        v-for="p in presets"
        :key="p.id"
        class="preset-btn"
        :class="{ active: activePresetId === p.id }"
        @click="selectPreset(p)"
      >
        {{ p.label }}
      </button>
    </footer>
  </div>
</template>

<style>
* { box-sizing: border-box; }
html, body, #app { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #050a18; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
.scene-root { position: relative; width: 100%; height: 100%; overflow: hidden; }
.webgl-stage { width: 100%; height: 100%; }
.hud-top { position: absolute; left: 16px; right: 16px; top: 14px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; pointer-events: none; z-index: 20; }
.hud-brand, .hud-tools { pointer-events: auto; display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-radius: 14px; background: rgba(7,14,32,0.78); border: 1px solid rgba(56,189,248,0.32); backdrop-filter: blur(12px); }
.hud-brand h1 { margin: 0; font-size: 16px; font-weight: 800; }
.hud-badge { padding: 2px 9px; border-radius: 999px; background: rgba(56,189,248,0.18); color: #38bdf8; font-size: 11px; font-weight: 800; }
.hud-telem { font-size: 12px; color: #6ee7b7; font-family: ui-monospace, Menlo, monospace; }
.hud-btn { padding: 6px 11px; border-radius: 8px; border: 1px solid rgba(148,163,184,0.28); background: rgba(15,23,42,0.72); color: #e2e8f0; font-size: 12px; font-weight: 600; cursor: pointer; }
.hud-btn.active { border-color: #38bdf8; background: linear-gradient(135deg, #4f46e5, #0284c7); color: #fff; }
.hotspot-pin { position: absolute; transform: translate(-50%, -100%); display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 999px; border: 1px solid rgba(56,189,248,0.65); background: rgba(7,14,32,0.88); color: #f8fafc; font-size: 12px; font-weight: 700; cursor: pointer; z-index: 15; box-shadow: 0 8px 24px rgba(0,0,0,0.5); backdrop-filter: blur(8px); white-space: nowrap; }
.hotspot-pin.active { border-color: #a5b4fc; background: linear-gradient(135deg, rgba(79,70,229,0.92), rgba(2,132,199,0.92)); }
.pin-dot { width: 8px; height: 8px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 10px #38bdf8; }
.hotspot-pin.warning .pin-dot { background: #f59e0b; box-shadow: 0 0 10px #f59e0b; }
.hotspot-pin.active .pin-dot { background: #34d399; box-shadow: 0 0 10px #34d399; }
.detail-card { position: absolute; right: 18px; top: 76px; width: 310px; max-width: calc(100vw - 36px); padding: 18px; border-radius: 16px; background: rgba(7,14,32,0.9); border: 1px solid rgba(129,140,248,0.5); backdrop-filter: blur(14px); z-index: 25; box-shadow: 0 20px 50px rgba(0,0,0,0.55); }
.detail-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.detail-cat { padding: 2px 8px; border-radius: 999px; background: rgba(99,102,241,0.22); color: #a5b4fc; font-size: 11px; font-weight: 700; }
.detail-close { border: none; background: transparent; color: #94a3b8; font-size: 18px; cursor: pointer; }
.detail-card h3 { margin: 0 0 8px; font-size: 17px; }
.detail-metric { padding: 7px 10px; border-radius: 9px; background: rgba(16,185,129,0.14); border: 1px solid rgba(52,211,153,0.35); color: #6ee7b7; font-size: 12.5px; font-weight: 700; margin-bottom: 10px; }
.detail-desc { margin: 0; font-size: 13px; color: #cbd5e1; line-height: 1.65; }
.hud-bottom { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; gap: 8px; padding: 7px 10px; border-radius: 999px; background: rgba(7,14,32,0.82); border: 1px solid rgba(148,163,184,0.25); backdrop-filter: blur(12px); z-index: 20; }
.preset-btn { padding: 6px 14px; border-radius: 999px; border: 1px solid transparent; background: transparent; color: #cbd5e1; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.preset-btn.active { background: linear-gradient(135deg, #4f46e5, #0284c7); color: #fff; }
</style>
`,
  );

  writeFile(
    path.join(paths.distDir, 'index.html'),
    `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${escapeHtml(displayName)}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#050a18;color:#f8fafc;font-family:-apple-system,sans-serif}.box{max-width:520px;padding:32px;border-radius:20px;background:rgba(15,23,42,.88);border:1px solid rgba(56,189,248,.35);text-align:center}h1{margin:0 0 10px;font-size:26px}p{color:#94a3b8;line-height:1.6}</style></head><body><div class="box"><div style="color:#38bdf8;font-weight:800;font-size:12px;margin-bottom:8px">LOOM3D · Three.js 3D 数字孪生基座已就绪</div><h1>${escapeHtml(displayName)}</h1><p>智能体正在为您构建 3D 场景模型、电影级灯光与交互热点，构建完成后将自动刷新呈现。</p></div></body></html>`,
  );

  return paths;
}
