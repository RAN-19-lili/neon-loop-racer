// 氮气尾焰 · 片元着色器
// 图形学考点：程序化火焰颜色渐变（白热芯→橙黄→炽红→透明尾），
// 噪声打断边缘让火焰不规则，AdditiveBlending 叠加出高温发光感。
precision highp float;

uniform float uTime;
uniform float uHot;      // 0=橙红外焰，1=白热内芯

varying float vHeight;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  float h = vHeight;

  // 三层火焰色：根部白热 → 中段橙黄 → 尖端炽红
  vec3 white = vec3(1.0, 0.96, 0.82);
  vec3 orange = vec3(1.0, 0.62, 0.14);
  vec3 red = vec3(0.95, 0.12, 0.04);
  vec3 color = mix(white, orange, smoothstep(0.05, 0.45, h));
  color = mix(color, red, smoothstep(0.45, 0.95, h));

  // uHot=1（内芯）整体更白更亮
  color = mix(color, white, uHot * 0.7);

  // 噪声扰动透明度：沿高度和角度切碎边缘，形成跳动的火舌
  float n = hash21(vec2(floor(h * 14.0), floor(uTime * 18.0)));
  float edge = smoothstep(0.0, 0.18, h) * (1.0 - smoothstep(0.72, 1.0, h));
  float alpha = edge * (0.72 + n * 0.28);

  gl_FragColor = vec4(color, alpha);
}
