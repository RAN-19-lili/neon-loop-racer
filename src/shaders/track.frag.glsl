// 赛道表面 · 片元着色器
// 图形学考点：片元插值、程序化纹理、视线夹角（菲涅尔）、简化光照
uniform float uTime;
uniform float uRepeat;
uniform vec3 uBaseColor;
uniform vec3 uFlowColor;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormal;

void main() {
  // 流光：静态纵向纹理带。白天沥青为视觉主体，底层不随时间流动，
  // 避免拼块贴合处透出时出现"道路闪烁"（uTime 仍保留在 uniforms 作考点）。
  float flow = sin(vUv.y * uRepeat * 3.0) * 0.5 + 0.5;
  flow = pow(flow, 8.0);

  // 车道中线：uv.x 为横向 0~1
  float centerLine = smoothstep(0.018, 0.0, abs(vUv.x - 0.5));

  // 菲涅尔边缘光：视线与法线夹角越大越亮
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 normal = normalize(vNormal);
  float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);

  // 简化方向光漫反射
  float diffuse = max(dot(normal, normalize(vec3(0.4, 1.0, 0.3))), 0.0);

  vec3 color = uBaseColor;
  color += uFlowColor * flow * 0.15;
  color += vec3(0.25, 0.9, 1.0) * fresnel * 0.25;
  color += vec3(0.7, 0.8, 1.0) * centerLine * 0.12;
  color *= 0.75 + diffuse * 0.35;

  gl_FragColor = vec4(color, 1.0);
}
