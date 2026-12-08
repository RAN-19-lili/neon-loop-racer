// 赛道表面 · 片元着色器
// 图形学考点：片元插值、程序化纹理、视线夹角（菲涅尔）、简化光照
uniform float uTime;
uniform float uRepeat;
uniform vec3 uBaseColor;
uniform vec3 uFlowColor;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormal;

// 轻量哈希：程序化沥青颗粒，不用 fbm 避免片元开销
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  // 流光：静态纵向纹理带。白天沥青为视觉主体，底层不随时间流动，
  // 避免拼块贴合处透出时出现"道路闪烁"（uTime 仍保留在 uniforms 作考点）。
  float flow = sin(vUv.y * uRepeat * 3.0) * 0.5 + 0.5;
  flow = pow(flow, 8.0);

  // 车道中线：uv.x 为横向 0~1
  float centerLine = 1.0 - smoothstep(0.0, 0.026, abs(vUv.x - 0.5));

  // 菲涅尔边缘光：视线与法线夹角越大越亮
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 normal = normalize(vNormal);
  float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);

  // 简化方向光漫反射
  float diffuse = max(dot(normal, normalize(vec3(0.4, 1.0, 0.3))), 0.0);

  vec3 color = uBaseColor;
  // 沥青颗粒：近景细颗粒 + 远景粗颗粒，按距离混合，避免近看平、远看闪
  float viewDist = length(vWorldPos - cameraPosition);
  float nearMix = 1.0 - smoothstep(20.0, 90.0, viewDist);
  float grainNear = hash21(floor(vWorldPos.xz * 4.0)) - 0.5;
  float grainFar = hash21(floor(vWorldPos.xz * 0.8)) - 0.5;
  float grain = mix(grainFar, grainNear, nearMix);
  color *= 1.0 + grain * 0.11;
  // 车辙：加宽加深，并随噪声深浅起伏
  float rut = exp(-pow((vUv.x - 0.32) * 10.0, 2.0)) + exp(-pow((vUv.x - 0.68) * 10.0, 2.0));
  color *= 1.0 - rut * (0.09 + grainFar * 0.03);
  color += uFlowColor * flow * 0.15;
  color += vec3(0.25, 0.9, 1.0) * fresnel * 0.25;
  color += vec3(0.7, 0.8, 1.0) * centerLine * 0.12;
  color *= 0.75 + diffuse * 0.35;

  gl_FragColor = vec4(color, 1.0);
}
