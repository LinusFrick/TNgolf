'use client';

import { Canvas, useFrame } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';

/* ------------------------------------------------------------------ */
/*  Konfiguration                                                      */
/* ------------------------------------------------------------------ */

const SECTION_IDS = ['section-1', 'section-2', 'section-3', 'section-4', 'section-5'];

// Bollens position per sektion.
// x/y = andel av halva skärmens bredd/höjd (-1..1), s = bollens radie som andel av halva skärmhöjden.
// Samma storlek överallt – bollen ska inte se ut att krympa när man scrollar
const SIZE_WIDE = 0.22;
const SIZE_NARROW = 0.16;

const KEYFRAMES_WIDE = [
  { x: 0, y: 0.4, s: SIZE_WIDE },      // Hem – centrerad ovanför rubriken
  { x: 0.62, y: -0.2, s: SIZE_WIDE },  // Om oss – höger
  { x: -0.52, y: 0.1, s: SIZE_WIDE },  // Tjänster – vänster (fri från sidomenyn)
  { x: 0.6, y: -0.35, s: SIZE_WIDE },  // Priser – höger
  { x: 0, y: -0.64, s: SIZE_WIDE },    // Kontakt – vilar längst ner
];

const KEYFRAMES_NARROW = [
  { x: 0, y: 0.42, s: SIZE_NARROW },
  { x: 0.55, y: 0.66, s: SIZE_NARROW },
  { x: -0.55, y: -0.68, s: SIZE_NARROW },
  { x: 0.55, y: -0.68, s: SIZE_NARROW },
  { x: 0, y: -0.72, s: SIZE_NARROW },
];

// Sidor utan sektioner (boka, login, ...)
const FALLBACK_WIDE = { x: 0.74, y: -0.58, s: SIZE_WIDE * 0.8 };
const FALLBACK_NARROW = { x: 0.62, y: -0.78, s: SIZE_NARROW * 0.8 };

const BALL = {
  dimples: 360,
  dimpleRadius: 0.096, // radianer
  dimpleDepth: 0.014, // andel av radien
  widthSegments: 352,
  heightSegments: 176,
  printText: 'golfmind',
  printNumber: '1',
};

// Rörelsen mellan två sektioner är ett "chip": bollen flyger i en båge, landar, studsar och rullar ut.
const PATH = {
  hold: 0.18, // andel i början/slutet av varje övergång där bollen ligger still
  flight: 0.6, // andel av förflyttningen som sker i luften (resten är rullning)
  rollShare: 0.32, // andel av den horisontella sträckan som rullas efter landning
  arcWide: 0.45, // bågens höjd (andel av halva skärmhöjden)
  arcNarrow: 0.28,
};

const MOTION = {
  springStiffness: 40, // mjuk nog att jämna ut hackiga mushjulssteg...
  springDamping: 12.65, // ...utan översväng (kritiskt dämpad: 2*sqrt(stiffness))
  scaleDamping: 6,
  gravity: 9, // halva skärmhöjder per s²
  restitution: 0.4, // hur mycket studsen behåller
  landingBounce: 0.16, // andel av landningsfarten som blir studs
};

/* ------------------------------------------------------------------ */
/*  Geometri: sfär med riktiga gropar                                  */
/* ------------------------------------------------------------------ */

function smoothstep(a, b, x) {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// Djup som funktion av normaliserat avstånd från gropens mitt (0..1).
// Skålformad med mjukt rundad kant.
function dimpleProfile(s) {
  if (s >= 1) return 0;
  return (1 - s * s) * (1 - smoothstep(0.8, 1, s));
}

function createGolfBallGeometry() {
  const { dimples, dimpleRadius: R, dimpleDepth: depth } = BALL;

  // Jämnt fördelade gropar (Fibonacci-sfär)
  const centers = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < dimples; i++) {
    const y = 1 - (2 * (i + 0.5)) / dimples;
    const r = Math.sqrt(1 - y * y);
    const phi = i * golden;
    centers.push(new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r));
  }

  // Rumslig hash så varje punkt bara jämförs med närliggande gropar
  const cellSize = 2 * Math.sin(R / 2);
  const cellKey = (ix, iy, iz) => ((ix + 64) * 128 + (iy + 64)) * 128 + (iz + 64);
  const grid = new Map();
  centers.forEach((c) => {
    const k = cellKey(Math.floor(c.x / cellSize), Math.floor(c.y / cellSize), Math.floor(c.z / cellSize));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(c);
  });

  const geometry = new THREE.SphereGeometry(1, BALL.widthSegments, BALL.heightSegments);
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const u = new THREE.Vector3();
  const t = new THREE.Vector3();
  const h = 0.002;

  for (let i = 0; i < pos.count; i++) {
    u.fromBufferAttribute(pos, i).normalize();

    // Närmaste gropmitt
    let best = null;
    let bestDot = Math.cos(R);
    const cx = Math.floor(u.x / cellSize);
    const cy = Math.floor(u.y / cellSize);
    const cz = Math.floor(u.z / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(cellKey(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const c of bucket) {
            const d = u.dot(c);
            if (d > bestDot) {
              bestDot = d;
              best = c;
            }
          }
        }
      }
    }

    let radius = 1;
    let nx = u.x;
    let ny = u.y;
    let nz = u.z;

    if (best) {
      const theta = Math.acos(Math.min(1, bestDot));
      radius = 1 - depth * dimpleProfile(theta / R);

      // Analytisk normal: luta normalen mot gropens mitt enligt lutningen på ytan
      if (theta > 1e-5) {
        const dDepth = (depth * (dimpleProfile((theta + h) / R) - dimpleProfile(Math.max(0, theta - h) / R))) / (2 * h);
        const slope = -dDepth / radius; // dr/dθ / r
        t.copy(u).multiplyScalar(bestDot).sub(best).normalize(); // pekar bort från gropens mitt
        nx = u.x - slope * t.x;
        ny = u.y - slope * t.y;
        nz = u.z - slope * t.z;
        const len = Math.hypot(nx, ny, nz);
        nx /= len;
        ny /= len;
        nz /= len;
      }
    }

    pos.setXYZ(i, u.x * radius, u.y * radius, u.z * radius);
    nor.setXYZ(i, nx, ny, nz);
  }

  pos.needsUpdate = true;
  nor.needsUpdate = true;
  geometry.computeBoundingSphere();
  return geometry;
}

/* ------------------------------------------------------------------ */
/*  Texturer                                                           */
/* ------------------------------------------------------------------ */

function createPrintTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#f5f4ef';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Framsidan (u = 0.25 vetter mot kameran)
  ctx.fillStyle = '#14324a';
  ctx.font = '800 56px "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(BALL.printText, 512, 512);

  // Spelnummer på andra sidan
  ctx.fillStyle = '#c8102e';
  ctx.font = '800 104px "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(BALL.printNumber, 1536, 512);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function createShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  return texture;
}

/* ------------------------------------------------------------------ */
/*  Scroll → mål-position                                              */
/* ------------------------------------------------------------------ */

// Returnerar ett kontinuerligt värde 0..(antal sektioner - 1), eller null om sidan saknar sektioner.
function readSectionProgress() {
  const mid = window.innerHeight / 2;
  const centers = [];
  for (const id of SECTION_IDS) {
    const el = document.getElementById(id);
    if (!el) break;
    const rect = el.getBoundingClientRect();
    centers.push(rect.top + rect.height / 2);
  }
  if (centers.length < 2) return null;
  if (mid <= centers[0]) return 0;
  for (let i = 0; i < centers.length - 1; i++) {
    if (mid <= centers[i + 1]) {
      return i + (mid - centers[i]) / (centers[i + 1] - centers[i]);
    }
  }
  return centers.length - 1;
}

// Returnerar { x, y, ground, s, phase } där ground är markens höjd under bollen (utan båge)
// och phase är 'rest' | 'fly' | 'roll'.
function targetFor(progress, narrow) {
  const lerp = THREE.MathUtils.lerp;
  const rest = (k) => ({ x: k.x, y: k.y, ground: k.y, s: k.s, phase: 'rest' });

  if (progress === null) return rest(narrow ? FALLBACK_NARROW : FALLBACK_WIDE);

  const frames = narrow ? KEYFRAMES_NARROW : KEYFRAMES_WIDE;
  const p = THREE.MathUtils.clamp(progress, 0, frames.length - 1);
  const i = Math.min(Math.floor(p), frames.length - 2);
  const a = frames[i];
  const b = frames[i + 1];
  const f = THREE.MathUtils.clamp((p - i - PATH.hold) / (1 - 2 * PATH.hold), 0, 1);

  if (f <= 0) return rest(a);
  if (f >= 1) return rest(b);

  const landX = b.x - (b.x - a.x) * PATH.rollShare;

  if (f < PATH.flight) {
    // Kastbana: x linjärt, y linjärt + parabel
    const t = f / PATH.flight;
    const arc = narrow ? PATH.arcNarrow : PATH.arcWide;
    const ground = lerp(a.y, b.y, t);
    return {
      x: lerp(a.x, landX, t),
      y: ground + arc * 4 * t * (1 - t),
      ground,
      s: lerp(a.s, b.s, smoothstep(0, 1, t)),
      phase: 'fly',
    };
  }

  // Utrullning som bromsar in
  const t = (f - PATH.flight) / (1 - PATH.flight);
  const e = 1 - (1 - t) * (1 - t);
  return { x: lerp(landX, b.x, e), y: b.y, ground: b.y, s: b.s, phase: 'roll' };
}

/* ------------------------------------------------------------------ */
/*  Bollen                                                             */
/* ------------------------------------------------------------------ */

// Rullar man åt höger på ett golv snurrar bollen medurs sett framifrån = kring -Z
const ROLL_AXIS = new THREE.Vector3(0, 0, -1);

function Ball({ theme, reducedMotion }) {
  const groupRef = useRef();
  const ballRef = useRef();
  const shadowRef = useRef();
  const isLight = theme === 'light';

  const { geometry, material, shadowMaterial } = useMemo(() => {
    const geometry = createGolfBallGeometry();
    const material = new THREE.MeshPhysicalMaterial({
      map: createPrintTexture(),
      roughness: 0.45,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
    });
    const shadowMaterial = new THREE.MeshBasicMaterial({
      map: createShadowTexture(),
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      color: '#000000',
    });
    return { geometry, material, shadowMaterial };
  }, []);

  useEffect(() => () => {
    geometry.dispose();
    material.map?.dispose();
    material.dispose();
    shadowMaterial.map?.dispose();
    shadowMaterial.dispose();
  }, [geometry, material, shadowMaterial]);

  const shadowBaseOpacity = isLight ? 0.22 : 0.45;

  // Simuleringstillstånd – lever i refs så att scroll aldrig orsakar React-renderingar
  const sim = useRef({
    initialized: false,
    pos: new THREE.Vector3(), // bollens bana (utan studs)
    vel: new THREE.Vector3(),
    prevX: 0,
    ground: 0,
    scale: 0,
    phase: 'rest',
    intro: false, // fritt fall vid sidladdning
    bounce: 0, // studs ovanpå banan
    bounceVel: 0,
    q: new THREE.Quaternion(),
  });

  useFrame((state, rawDelta) => {
    const group = groupRef.current;
    const ball = ballRef.current;
    if (!group || !ball) return;

    const s = sim.current;
    const dt = Math.min(rawDelta, 1 / 30);
    const halfW = state.viewport.width / 2;
    const halfH = state.viewport.height / 2;
    const narrow = state.size.width < 640;

    // Mål-position från scroll
    const target = targetFor(readSectionProgress(), narrow);
    const tx = target.x * halfW;
    const ty = target.y * halfH;
    const groundY = target.ground * halfH;
    const targetRadius = target.s * halfH;
    const g = MOTION.gravity * halfH;

    if (!s.initialized) {
      s.pos.set(tx, reducedMotion ? ty : halfH + targetRadius * 2.5, 0);
      s.prevX = s.pos.x;
      s.ground = groundY;
      s.scale = targetRadius;
      s.phase = target.phase;
      s.intro = !reducedMotion; // bollen faller in ovanifrån när sidan laddas
      s.initialized = true;
      // Trycket sitter mitt fram på ekvatorn; med ortografisk kamera vetter det då rakt mot betraktaren.
      ball.quaternion.identity();
    }

    if (reducedMotion) {
      s.pos.set(tx, ty, 0);
    } else if (s.intro) {
      // Fritt fall med studsar ner på sin plats
      s.pos.x = tx;
      s.vel.y -= g * dt;
      s.pos.y += s.vel.y * dt;
      if (s.pos.y <= ty) {
        s.pos.y = ty;
        s.vel.y = -s.vel.y * MOTION.restitution;
        if (s.vel.y < 0.5 * halfH) {
          s.vel.set(0, 0, 0);
          s.intro = false;
        }
      }
    } else {
      // Kritiskt dämpad fjäder som följer banan tätt
      const ax = MOTION.springStiffness * (tx - s.pos.x) - MOTION.springDamping * s.vel.x;
      const ay = MOTION.springStiffness * (ty - s.pos.y) - MOTION.springDamping * s.vel.y;
      s.vel.x += ax * dt;
      s.vel.y += ay * dt;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;

      // Landning efter flygfasen → liten studs
      if (s.phase === 'fly' && target.phase === 'roll' && s.vel.y < 0) {
        s.bounceVel = Math.min(-s.vel.y * MOTION.landingBounce, 1.2 * halfH);
      }
    }
    s.phase = target.phase;

    // Studsen lever ovanpå banan så att fjädern inte dämpar bort den
    if (s.bounce > 0 || s.bounceVel > 0) {
      s.bounceVel -= g * dt;
      s.bounce += s.bounceVel * dt;
      if (s.bounce <= 0) {
        s.bounce = 0;
        s.bounceVel = -s.bounceVel * MOTION.restitution;
        if (s.bounceVel < 0.25 * halfH) s.bounceVel = 0;
      }
    }

    s.scale = THREE.MathUtils.damp(s.scale, targetRadius, MOTION.scaleDamping, dt);
    s.ground = reducedMotion ? groundY : THREE.MathUtils.damp(s.ground, groundY, 12, dt);
    const r = Math.max(s.scale, 1e-3);

    group.position.set(s.pos.x, s.pos.y + s.bounce, 0);
    group.scale.setScalar(r);

    // Skuggan ligger kvar på marken och bleknar/sprids när bollen är i luften
    if (shadowRef.current) {
      const height = Math.max(0, s.pos.y + s.bounce - Math.min(s.ground, ty));
      const lift = THREE.MathUtils.clamp(height / (0.6 * halfH), 0, 1);
      shadowRef.current.position.set(s.pos.x + r * 0.22, Math.min(s.ground, ty) - r * 0.38, -1.5);
      shadowRef.current.scale.setScalar(r * 2.8 * (1 + lift * 0.6));
      shadowMaterial.opacity = shadowBaseOpacity * (1 - lift * 0.7);
    }

    // Rullning: vinkel = horisontell sträcka / radie – bollen snurrar exakt så mycket som den rör sig
    const dx = s.pos.x - s.prevX;
    s.prevX = s.pos.x;
    if (!reducedMotion && Math.abs(dx) > 1e-6) {
      s.q.setFromAxisAngle(ROLL_AXIS, dx / r);
      ball.quaternion.premultiply(s.q);
    }
  });

  return (
    <>
      <mesh ref={shadowRef} material={shadowMaterial} renderOrder={-1}>
        <planeGeometry args={[1, 1]} />
      </mesh>
      <group ref={groupRef}>
        <mesh ref={ballRef} geometry={geometry} material={material} />
      </group>
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  Ljus                                                               */
/* ------------------------------------------------------------------ */

function StudioLighting({ theme }) {
  const isLight = theme === 'light';
  return (
    <>
      <ambientLight intensity={isLight ? 0.45 : 0.25} />
      {/* Huvudljus snett ovanifrån – ger skuggor i groparna */}
      <directionalLight position={[4, 5, 5]} intensity={isLight ? 2.4 : 2.0} />
      {/* Kantljus bakifrån – separerar bollen från bakgrunden */}
      <directionalLight position={[-5, 2, -4]} intensity={isLight ? 0.8 : 1.4} color="#dfe8ff" />
      {/* Reflektioner i lacken */}
      <Environment resolution={256} environmentIntensity={isLight ? 0.9 : 0.7}>
        {/* Grå "studio" i stället för svart – annars blir kanten mörk av reflektionen */}
        <color attach="background" args={[isLight ? '#5d636b' : '#3c424a']} />
        <Lightformer form="rect" intensity={3} position={[0, 5, 2]} rotation-x={Math.PI / 2} scale={[8, 3, 1]} />
        <Lightformer form="rect" intensity={1.5} position={[-5, 1, 1]} rotation-y={Math.PI / 2} scale={[4, 6, 1]} />
        <Lightformer form="rect" intensity={1.2} position={[5, 0, -2]} rotation-y={-Math.PI / 2} scale={[4, 6, 1]} />
        <Lightformer form="ring" intensity={2} position={[2, 2, 6]} scale={1.5} />
      </Environment>
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  Export                                                             */
/* ------------------------------------------------------------------ */

export default function GolfBall({ theme = 'dark' }) {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  return (
    <Canvas
      dpr={[1, 2]}
      // Ortografisk kamera: ingen perspektivförvrängning, bollen är alltid rund och trycket rakt,
      // var på skärmen den än befinner sig. Positioner räknas i andelar av viewporten, så zoom spelar ingen roll.
      orthographic
      camera={{ position: [0, 0, 10], zoom: 100 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      style={{ width: '100%', height: '100%' }}
    >
      <StudioLighting theme={theme} />
      <Ball theme={theme} reducedMotion={reducedMotion} />
    </Canvas>
  );
}
