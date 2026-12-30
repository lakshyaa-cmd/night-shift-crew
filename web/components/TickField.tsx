"use client";

import { useEffect, useRef } from "react";
import { motionIsOff, onMotionChange } from "./MotionToggle";

const VERTEX = "attribute vec2 at; void main() { gl_Position = vec4(at, 0.0, 1.0); }";
/** A sky that brightens towards the bottom, under a drifting field of passing tests. A few are bugs. */
const FRAGMENT = `
precision highp float;
uniform vec2 uSize; uniform float uTime; uniform vec2 uPointer; uniform float uReach; uniform float uCell;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float stroke(vec2 p, vec2 a, vec2 b) { vec2 d = b - a; return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0)); }
vec3 sky(float down) {
  vec3 color = mix(vec3(0.004, 0.022, 0.085), vec3(0.035, 0.115, 0.265), smoothstep(0.12, 0.46, down));
  color = mix(color, vec3(0.255, 0.435, 0.735), smoothstep(0.42, 0.72, down));
  color = mix(color, vec3(0.475, 0.690, 1.0), smoothstep(0.66, 0.84, down));
  return mix(color, vec3(0.740, 0.985, 1.0), smoothstep(0.80, 1.02, down));
}
void main() {
  vec2 pixel = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y);
  vec2 at = pixel / uSize;
  float side = abs(at.x - 0.5);
  vec3 color = sky((at.y - side * side * 0.55 * at.y) * uReach);

  vec2 cell = floor(pixel / uCell);
  vec2 inside = fract(pixel / uCell) - 0.5;
  vec2 middle = (cell + 0.5) * uCell / uSize;
  // Two bands that bow outwards, like brackets around the words.
  float bow = 0.43 - 0.2 * pow(1.0 - middle.y, 3.2) - 0.05 * middle.y * middle.y;
  float away = abs(abs(middle.x - 0.5) - bow);
  float drift = noise(cell * 0.16 + vec2(0.0, uTime * 0.35));
  float band = exp(-away * away * 260.0) * (0.35 + drift);
  float speck = step(0.93, hash(cell + 7.0)) * 0.22;
  float twinkle = 0.7 + 0.3 * sin(uTime * 1.6 + hash(cell) * 40.0);
  float near = exp(-pow(length((middle - uPointer) * uSize) / 120.0, 2.0));
  float bright = floor((band * (0.45 + 0.75 * hash(cell + 3.0)) * twinkle + speck + near * 0.75) * 6.0) / 6.0;

  // On a phone the bands sit behind the words, so they step back.
  bright *= mix(0.4, 1.0, smoothstep(0.6, 1.1, uSize.x / uSize.y));

  float bug = step(0.985, hash(cell + 11.0));
  float tick = min(stroke(inside, vec2(-0.26, 0.02), vec2(-0.08, 0.2)), stroke(inside, vec2(-0.08, 0.2), vec2(0.27, -0.2)));
  float cross = min(stroke(inside, vec2(-0.2), vec2(0.2)), stroke(inside, vec2(-0.2, 0.2), vec2(0.2, -0.2)));
  float line = 1.0 - smoothstep(0.06, 0.13, mix(tick, cross, bug));
  vec3 ink = mix(mix(vec3(0.16, 0.45, 0.78), vec3(0.93, 0.98, 1.0), smoothstep(0.1, 0.75, at.y * uReach)), vec3(1.0, 0.42, 0.42), bug * near);
  gl_FragColor = vec4(mix(color, ink, line * clamp(bright, 0.0, 0.95)), 1.0);
}`;

function compile(gl: WebGLRenderingContext): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "shader failed");
  return program;
}

function start(canvas: HTMLCanvasElement, reach: number): () => void {
  const gl = canvas.getContext("webgl", { antialias: false });
  if (!gl) return () => {};
  const program = compile(gl);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(gl.getAttribLocation(program, "at"), 2, gl.FLOAT, false, 0, 0);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const [size, time, pointer] = [uniform("uSize"), uniform("uTime"), uniform("uPointer")];
  gl.uniform1f(uniform("uReach"), reach);

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const events = new AbortController();
  const target = { x: -1, y: -1 };
  const eased = { x: -1, y: -1 };
  let [frame, visible, clock, last] = [0, true, 4, 0];
  const isStill = () => still.matches || motionIsOff();

  function draw(now: number) {
    // A long gap means it was paused or offscreen, so it carries on from where it stopped.
    clock += Math.min(now - last, 50) / 1000;
    last = now;
    eased.x += (target.x - eased.x) * 0.14;
    eased.y += (target.y - eased.y) * 0.14;
    gl!.uniform1f(time, clock);
    gl!.uniform2f(pointer, eased.x, eased.y);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    if (visible && !document.hidden && !isStill()) frame = requestAnimationFrame(draw);
  }
  function run() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  }
  const sizes = new ResizeObserver(() => {
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(canvas.clientWidth * scale);
    canvas.height = Math.round(canvas.clientHeight * scale);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(size, canvas.width, canvas.height);
    gl.uniform1f(uniform("uCell"), 17 * scale);
    run();
  });
  sizes.observe(canvas);
  const sight = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    run();
  });
  sight.observe(canvas);
  document.addEventListener("visibilitychange", run, { signal: events.signal });
  onMotionChange(run, events.signal);
  still.addEventListener("change", run, { signal: events.signal });
  addEventListener("pointermove", (event) => {
    if (isStill() || !visible) return;
    const box = canvas.getBoundingClientRect();
    const first = target.x < 0;
    target.x = (event.clientX - box.left) / box.width;
    target.y = (event.clientY - box.top) / box.height;
    if (first) Object.assign(eased, target);
  }, { signal: events.signal, passive: true });

  return () => {
    cancelAnimationFrame(frame);
    events.abort();
    sizes.disconnect();
    sight.disconnect();
  };
}

/** `reach` is how far down the sky goes: 1 ends in pale cyan, less stays dark. Without WebGL, the CSS gradient shows. */
export function TickField({ reach = 1 }: { reach?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    try {
      return start(canvas.current!, reach);
    } catch (error) {
      console.warn("The background animation could not start", error);
    }
  }, [reach]);
  return <canvas ref={canvas} className="tick-field" aria-hidden />;
}
