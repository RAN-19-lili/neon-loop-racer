// 地面点阵 · 片元着色器
// 图形学考点：片元程序化纹理（不用图片，直接算）、fract 网格、smoothstep 抗锯齿、
//            距离场画圆点、颜色混合。
// 对应 Sample.png 的深墨绿底 + 细密规则点阵。
precision highp float;

varying vec2 vWorldXZ;

uniform vec3 uBaseColor;   // 底色：白天青绿
uniform vec3 uDotColor;    // 点阵颜色：略亮的青灰
uniform float uSpacing;    // 点阵间距（米）
uniform float uDotRadius;  // 圆点半径（米）

// 2D 哈希与值噪声：给草地做程序化深浅变化，避免大片纯色
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

void main() {
  // 大尺度色块：草地自然的深浅块面（不是纯色平铺）
  float patches = fbm(vWorldXZ * 0.012);
  // 中尺度细碎颗粒：近看有草叶质感
  float grain = valueNoise(vWorldXZ * 1.7);
  vec3 base = uBaseColor * (0.82 + patches * 0.36); // 旧值 0.86 + 0.28：拉开深浅块面对比
  base *= 0.94 + grain * 0.12;

  // 点阵（原图形学考点）：fract 网格 + 距离场画圆 + smoothstep 抗锯齿
  vec2 cell = fract(vWorldXZ / uSpacing) - 0.5;
  float dist = length(cell) * uSpacing;
  float dot = 1.0 - smoothstep(uDotRadius - 0.12, uDotRadius + 0.12, dist);

  // 距离衰减：远处点阵淡出，避免密集网格产生摩尔纹/闪烁
  float viewDist = length(vWorldXZ - cameraPosition.xz);
  float fade = 1.0 - smoothstep(90.0, 240.0, viewDist);

  vec3 dotColor = uDotColor * (0.85 + patches * 0.30);
  vec3 color = mix(base, dotColor, dot * 0.55 * fade);
  // 路缘到草地的自然过渡带：中高 noise 区间偏亮一点，消除空平地的割裂感
  float transition = smoothstep(0.52, 0.78, patches) * (1.0 - smoothstep(0.88, 1.0, patches));
  color = mix(color, uDotColor * 0.72, transition * 0.12);
  gl_FragColor = vec4(color, 1.0);
}
