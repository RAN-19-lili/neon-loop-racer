// 程序化草叶 · 片元着色器
// 图形学考点：程序化颜色渐变（草根深绿→草尖浅黄绿）、
//            每株色相扰动、距离雾衔接，避免大面积纯色。
precision highp float;

uniform vec3 uRootColor;
uniform vec3 uTipColor;
uniform vec3 uFogColor;
uniform float uFogDensity;

varying float vHeight;
varying float vHue;
varying float vFacing;

void main() {
  // 每株草的色相扰动：deep green ~ yellow-green 之间浮动
  vec3 root = uRootColor * (0.82 + vHue * 0.36);
  vec3 tip = mix(uTipColor, vec3(0.78, 0.86, 0.42), vHue * 0.45);
  vec3 color = mix(root, tip, pow(vHeight, 0.8)) * vFacing;

  // 与场景雾同色系：远处草叶渐隐进雾里，避免硬边
  float depth = gl_FragCoord.z / gl_FragCoord.w;
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * depth * depth);
  color = mix(color, uFogColor, clamp(fog, 0.0, 0.85));

  gl_FragColor = vec4(color, 1.0);
}
