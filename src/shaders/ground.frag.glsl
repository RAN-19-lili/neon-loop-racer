// 地面点阵 · 片元着色器
// 图形学考点：片元程序化纹理（不用图片，直接算）、fract 网格、smoothstep 抗锯齿、
//            距离场画圆点、颜色混合。
// 对应 Sample.png 的深墨绿底 + 细密规则点阵。
precision highp float;

varying vec2 vWorldXZ;

uniform vec3 uBaseColor;   // 底色：深墨绿
uniform vec3 uDotColor;    // 点阵颜色：略亮的青灰
uniform float uSpacing;    // 点阵间距（米）
uniform float uDotRadius;  // 圆点半径（米）

void main() {
  // 把世界坐标按间距切成网格单元，取单元内相对坐标 [-0.5, 0.5]
  vec2 cell = fract(vWorldXZ / uSpacing) - 0.5;
  // 到单元中心的距离（米）
  float dist = length(cell) * uSpacing;

  // smoothstep 做抗锯齿：圆点内部为 1，边缘平滑过渡，外部为 0
  float dot = 1.0 - smoothstep(uDotRadius - 0.12, uDotRadius + 0.12, dist);

  // 混合底色与点色：点阵只占很小比例，形成 Sample.png 的细密网点质感
  vec3 color = mix(uBaseColor, uDotColor, dot * 0.55);
  gl_FragColor = vec4(color, 1.0);
}
