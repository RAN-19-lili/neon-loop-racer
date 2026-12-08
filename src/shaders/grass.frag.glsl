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
  // 每株草的色相扰动：deep green ~ yellow-green 之间浮动，范围再拉开一点
  vec3 root = uRootColor * (0.78 + vHue * 0.44);
  vec3 tip = mix(uTipColor, vec3(0.82, 0.90, 0.40), vHue * 0.55);
  vec3 color = mix(root, tip, pow(vHeight, 0.8)) * vFacing;
  // 近景草尖受光高光：只在叶尖且朝光面出现
  color += vec3(0.10, 0.14, 0.05) * pow(vHeight, 3.0) * max(vFacing - 0.78, 0.0);

  // 与场景雾同色系：远处草叶渐隐进雾里，避免硬边
  float depth = gl_FragCoord.z / gl_FragCoord.w;
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * depth * depth);
  color = mix(color, uFogColor, clamp(fog, 0.0, 0.85));

  gl_FragColor = vec4(color, 1.0);
}
