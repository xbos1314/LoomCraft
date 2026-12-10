<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    class="brand-logo-svg"
    aria-label="织机智造 Logo"
  >
    <defs>
      <linearGradient :id="`${uid}-tile`" x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#171F48" />
        <stop offset="52%" stop-color="#111938" />
        <stop offset="100%" stop-color="#0B162E" />
      </linearGradient>

      <radialGradient :id="`${uid}-glow-tl`" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(14 12) rotate(45) scale(38)">
        <stop offset="0%" stop-color="#6366F1" stop-opacity="0.52" />
        <stop offset="100%" stop-color="#6366F1" stop-opacity="0" />
      </radialGradient>

      <radialGradient :id="`${uid}-glow-br`" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(52 52) rotate(-135) scale(36)">
        <stop offset="0%" stop-color="#06B6D4" stop-opacity="0.46" />
        <stop offset="100%" stop-color="#06B6D4" stop-opacity="0" />
      </radialGradient>

      <linearGradient :id="`${uid}-rim`" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#A5B4FC" stop-opacity="0.65" />
        <stop offset="50%" stop-color="#60A5FA" stop-opacity="0.22" />
        <stop offset="100%" stop-color="#22D3EE" stop-opacity="0.6" />
      </linearGradient>

      <linearGradient :id="`${uid}-warp`" x1="16" y1="22" x2="48" y2="42" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#E0E7FF" />
        <stop offset="45%" stop-color="#818CF8" />
        <stop offset="100%" stop-color="#6366F1" />
      </linearGradient>

      <linearGradient :id="`${uid}-weft`" x1="16" y1="22" x2="48" y2="42" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#A5F3FC" />
        <stop offset="48%" stop-color="#38BDF8" />
        <stop offset="100%" stop-color="#06B6D4" />
      </linearGradient>

      <radialGradient :id="`${uid}-spark-halo`" cx="32" cy="32" r="9.5" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.72" />
        <stop offset="45%" stop-color="#38BDF8" stop-opacity="0.32" />
        <stop offset="100%" stop-color="#38BDF8" stop-opacity="0" />
      </radialGradient>

      <clipPath :id="`${uid}-tile-clip`">
        <rect x="2" y="2" width="60" height="60" rx="16" />
      </clipPath>

      <!-- Tight shadow-gap clips at exact 90-deg crossing centers -->
      <clipPath :id="`${uid}-weft-cut`">
        <circle cx="42.61" cy="32" r="4.4" />
        <circle cx="21.39" cy="32" r="4.4" />
      </clipPath>
      <clipPath :id="`${uid}-warp-cut`">
        <circle cx="32" cy="21.39" r="4.4" />
        <circle cx="32" cy="42.61" r="4.4" />
      </clipPath>
      <clipPath :id="`${uid}-warp-over`">
        <circle cx="32" cy="21.39" r="5.8" />
        <circle cx="32" cy="42.61" r="5.8" />
      </clipPath>
    </defs>

    <!-- Flagship dark-glass squircle tile with subtle aurora depth -->
    <g :clip-path="`url(#${uid}-tile-clip)`">
      <rect x="2" y="2" width="60" height="60" rx="16" :fill="`url(#${uid}-tile)`" />
      <rect x="2" y="2" width="60" height="60" rx="16" :fill="`url(#${uid}-glow-tl)`" />
      <rect x="2" y="2" width="60" height="60" rx="16" :fill="`url(#${uid}-glow-br)`" />
      <ellipse cx="32" cy="5" rx="24" ry="8" fill="#FFFFFF" fill-opacity="0.08" />
    </g>

    <!-- Crisp luminous glass rim -->
    <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="15.25" :stroke="`url(#${uid}-rim)`" stroke-width="1.35" />

    <!-- Layer 1: Warp Ribbon (Indigo-Violet, -45deg) -->
    <g transform="rotate(-45 32 32)">
      <rect x="16" y="24.5" width="32" height="15" rx="7.5" :stroke="`url(#${uid}-warp)`" stroke-width="4.5" />
    </g>

    <!-- Layer 2: Shadow cut where Weft crosses OVER Warp (East & West) -->
    <g :clip-path="`url(#${uid}-weft-cut)`">
      <g transform="rotate(45 32 32)">
        <rect x="16" y="24.5" width="32" height="15" rx="7.5" stroke="#0F1836" stroke-width="7.8" />
      </g>
    </g>

    <!-- Layer 3: Weft Ribbon (Cyan-Sky, +45deg) -->
    <g transform="rotate(45 32 32)">
      <rect x="16" y="24.5" width="32" height="15" rx="7.5" :stroke="`url(#${uid}-weft)`" stroke-width="4.5" />
    </g>

    <!-- Layer 4: Shadow cut + Warp Ribbon crossing OVER Weft (North & South) -->
    <g :clip-path="`url(#${uid}-warp-cut)`">
      <g transform="rotate(-45 32 32)">
        <rect x="16" y="24.5" width="32" height="15" rx="7.5" stroke="#0F1836" stroke-width="7.8" />
      </g>
    </g>
    <g :clip-path="`url(#${uid}-warp-over)`">
      <g transform="rotate(-45 32 32)">
        <rect x="16" y="24.5" width="32" height="15" rx="7.5" :stroke="`url(#${uid}-warp)`" stroke-width="4.5" />
      </g>
    </g>

    <!-- Central AI Spark Core -->
    <circle cx="32" cy="32" r="9" :fill="`url(#${uid}-spark-halo)`" />
    <path
      d="M32 24.8C32.68 29.3 34.7 31.32 39.2 32C34.7 32.68 32.68 34.7 32 39.2C31.32 34.7 29.3 32.68 24.8 32C29.3 31.32 31.32 29.3 32 24.8Z"
      fill="#FFFFFF"
    />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 38 });
const uid = `lc-${Math.random().toString(36).slice(2, 8)}`;
</script>

<style scoped>
.brand-logo-svg {
  display: block;
  flex-shrink: 0;
  border-radius: 25%;
  filter: drop-shadow(0 8px 18px rgba(79, 70, 229, 0.34));
}
</style>
