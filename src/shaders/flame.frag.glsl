// 氮气尾焰 · 片元着色器（科技青蓝焰）
// 图形学考点：程序化火焰颜色渐变（白青芯 → 中青 → 蓝紫外焰）、
// 噪声打断边缘让火焰不规则，AdditiveBlending 叠加出高温发光感。
precision highp float;

uniform float uTime;
uniform float uHot;      // 0=外焰，1=白青内芯
uniform float uPower;    // 氮气 1.0 / 加速带 0.7
uniform vec3 uInnerColor;
uniform vec3 uMidColor;
uniform vec3 uOuterColor;

varying float vHeight;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  float h = vHeight;

  // 三层青蓝焰：根部白青 → 中段青 → 尖端蓝紫（旧版为白热→橙→红）
  vec3 color = mix(uInnerColor, uMidColor, smoothstep(0.04, 0.42, h));
  color = mix(color, uOuterColor, smoothstep(0.42, 0.98, h));

  // uHot=1（内芯）整体更白更亮；uPower 区分强焰/弱焰
  color = mix(color, uInnerColor, uHot * 0.72) * uPower;

  // 噪声扰动透明度：沿高度和角度切碎边缘，形成跳动的火舌
  float n = hash21(vec2(floor(h * 14.0), floor(uTime * 18.0)));
  float edge = smoothstep(0.0, 0.16, h) * (1.0 - smoothstep(0.74, 1.0, h));
  float alpha = edge * (0.70 + n * 0.30) * uPower;

  gl_FragColor = vec4(color, alpha);
}
