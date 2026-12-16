precision mediump float;

// suit.frag - nanotech particle fragment shader
// Soft round energy sprite: bright core + additive glow halo + gentle
// per-particle twinkle. Red / blue / white palettes arrive via vColor.

varying vec3 vColor;
varying float vAlpha;

uniform float uTime;

void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv);

  float core = smoothstep(0.5, 0.06, d);
  float halo = smoothstep(0.5, 0.0, d) * 0.55;
  float twinkle = 0.82 + 0.18 * sin(uTime * 5.0 + vColor.r * 37.0 + vColor.b * 21.0);

  float a = (core + halo) * vAlpha * twinkle;
  if (a < 0.012) discard;

  vec3 col = vColor * (0.8 + halo * 0.9);
  gl_FragColor = vec4(col, a);
}
