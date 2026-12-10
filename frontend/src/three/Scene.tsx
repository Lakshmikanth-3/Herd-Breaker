import { Canvas, useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import { useMemo, useRef } from "react";
import * as THREE from "three";

// One 3D world for the whole site, drawn in a grainy particle style.
// `mode` picks the story beat; everything eases toward it, so scrolling or
// changing chapters animates smoothly.
//
//   hero    a calm trading pool (particle water) with ADA / USDM coins
//   robots  AI trading robots stand around the pool
//   panic   a fire alarm; robots jump in one by one; the water (price) drops a lot
//   batch   robots gather in one glowing batch box, pass a gate (breaker)
//           together; the water drops a little; a helper robot refills it
//   chain   every batch becomes a block on the chain
//   trust   a slowly turning on-chain cube

export type Mode = "hero" | "robots" | "panic" | "batch" | "chain" | "trust";

const POOL_R = 2.1;
const ease = (cur: number, target: number, k: number, dt: number) => cur + (target - cur) * (1 - Math.exp(-k * dt));

// ------------------------------------------------------------ grain background

function Dust({ count = 1800 }) {
  const ref = useRef<THREE.Points>(null);
  const positions = useMemo(() => {
    const a = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      a[i * 3] = (Math.random() - 0.5) * 30;
      a[i * 3 + 1] = (Math.random() - 0.5) * 18;
      a[i * 3 + 2] = -Math.random() * 14 - 2;
    }
    return a;
  }, [count]);
  useFrame((_, dt) => {
    if (ref.current) ref.current.rotation.y += dt * 0.006;
  });
  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial size={0.025} color="#bdbac9" transparent opacity={0.55} depthWrite={false} />
    </points>
  );
}

// ------------------------------------------------------------ the pool

/** Particle water in a bowl. `level` 0..1 = how full (the pool price). */
function Pool({ level, agitation, tint }: { level: React.MutableRefObject<number>; agitation: React.MutableRefObject<number>; tint: string }) {
  const N = 7000;
  const ref = useRef<THREE.Points>(null);
  const base = useMemo(() => {
    const a = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const r = Math.sqrt(Math.random()) * POOL_R;
      const th = Math.random() * Math.PI * 2;
      a[i * 2] = r;
      a[i * 2 + 1] = th;
    }
    return a;
  }, []);
  const pos = useMemo(() => new Float32Array(N * 3), []);
  const rim = useMemo(() => {
    const pts: number[] = [];
    for (let i = 0; i < 1400; i++) {
      const th = Math.random() * Math.PI * 2;
      const y = -Math.random() * 0.9;
      const r = POOL_R + 0.08 - y * y * 0.25 + (Math.random() - 0.5) * 0.04;
      pts.push(Math.cos(th) * r, y, Math.sin(th) * r);
    }
    return new Float32Array(pts);
  }, []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const lv = level.current;
    const ag = agitation.current;
    const surface = -0.85 + lv * 0.85;
    for (let i = 0; i < N; i++) {
      const r = base[i * 2];
      const th = base[i * 2 + 1];
      const wave = Math.sin(r * 5 - t * 1.6 + th * 2) * 0.03 * (0.4 + ag) + Math.sin(r * 11 + t * 3) * 0.012 * ag;
      pos[i * 3] = Math.cos(th) * r;
      pos[i * 3 + 1] = surface + wave - (r / POOL_R) ** 4 * 0.05;
      pos[i * 3 + 2] = Math.sin(th) * r;
    }
    const g = ref.current?.geometry;
    if (g) (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  });
  return (
    <group>
      <points ref={ref}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[pos, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.028} color={tint} transparent opacity={0.85} depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>
      <points>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[rim, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.022} color="#d9d6e6" transparent opacity={0.6} depthWrite={false} />
      </points>
    </group>
  );
}

/** ADA (blue) and USDM (green) coins bobbing on the water. */
function Coins({ level }: { level: React.MutableRefObject<number> }) {
  const group = useRef<THREE.Group>(null);
  const coins = useMemo(
    () => Array.from({ length: 12 }, (_, i) => ({
      r: 0.5 + Math.random() * 1.3,
      th: (i / 12) * Math.PI * 2 + Math.random() * 0.4,
      ada: i % 2 === 0,
      ph: Math.random() * 6,
    })),
    [],
  );
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const surface = -0.85 + level.current * 0.85;
    group.current?.children.forEach((c, i) => {
      const k = coins[i];
      const th = k.th + t * 0.08;
      c.position.set(Math.cos(th) * k.r, surface + 0.07 + Math.sin(t * 1.4 + k.ph) * 0.04, Math.sin(th) * k.r);
      c.rotation.set(0.3 + Math.sin(t + k.ph) * 0.2, t * 0.6 + k.ph, 0);
    });
  });
  return (
    <group ref={group}>
      {coins.map((k, i) => (
        <mesh key={i}>
          <cylinderGeometry args={[0.13, 0.13, 0.035, 28]} />
          <meshStandardMaterial
            color={k.ada ? "#3a7bff" : "#2fbf8a"} metalness={0.6} roughness={0.3}
            emissive={k.ada ? "#1a3d99" : "#145c41"} emissiveIntensity={0.6}
          />
        </mesh>
      ))}
    </group>
  );
}

// ------------------------------------------------------------ robots

type RobotState = { x: number; y: number; z: number; ry: number; tx: number; ty: number; tz: number; hop: number };

function RobotMesh({ eye = "#9fd2ff" }: { eye?: string }) {
  return (
    <group scale={0.34}>
      <RoundedBox args={[0.9, 1, 0.7]} radius={0.18} position={[0, 0.7, 0]}>
        <meshStandardMaterial color="#d8d6e0" roughness={0.45} metalness={0.25} />
      </RoundedBox>
      <RoundedBox args={[0.8, 0.62, 0.66]} radius={0.2} position={[0, 1.55, 0]}>
        <meshStandardMaterial color="#ecebf2" roughness={0.4} metalness={0.2} />
      </RoundedBox>
      <mesh position={[-0.18, 1.58, 0.34]}><sphereGeometry args={[0.08, 16, 16]} /><meshBasicMaterial color={eye} /></mesh>
      <mesh position={[0.18, 1.58, 0.34]}><sphereGeometry args={[0.08, 16, 16]} /><meshBasicMaterial color={eye} /></mesh>
      <mesh position={[0, 2.0, 0]}><cylinderGeometry args={[0.025, 0.025, 0.3]} /><meshStandardMaterial color="#aaa" /></mesh>
      <mesh position={[0, 2.18, 0]}><sphereGeometry args={[0.07, 12, 12]} /><meshBasicMaterial color={eye} /></mesh>
      <mesh position={[-0.22, 0.08, 0]}><boxGeometry args={[0.22, 0.3, 0.3]} /><meshStandardMaterial color="#9a98a6" /></mesh>
      <mesh position={[0.22, 0.08, 0]}><boxGeometry args={[0.22, 0.3, 0.3]} /><meshStandardMaterial color="#9a98a6" /></mesh>
    </group>
  );
}

function Robots({ mode, onSplash }: { mode: React.MutableRefObject<Mode>; onSplash: (n: number) => void }) {
  const COUNT = 8;
  const refs = useRef<(THREE.Group | null)[]>([]);
  const st = useRef<RobotState[]>(
    Array.from({ length: COUNT }, (_, i) => {
      const a = (i / COUNT) * Math.PI * 2;
      return { x: Math.cos(a) * 3.4, y: 0, z: Math.sin(a) * 3.4, ry: 0, tx: 0, ty: 0, tz: 0, hop: 0 };
    }),
  );
  const timer = useRef(0);
  const last = useRef<Mode>("hero");
  useFrame((_, dt) => {
    const m = mode.current;
    if (m !== last.current) { timer.current = 0; last.current = m; }
    timer.current += dt;
    const t = timer.current;
    let splashed = 0;
    st.current.forEach((s, i) => {
      const ring = (i / COUNT) * Math.PI * 2 + 0.3;
      let visible = true;
      if (m === "hero" || m === "chain" || m === "trust") {
        visible = false;
      } else if (m === "robots") {
        s.tx = Math.cos(ring) * 3.1; s.tz = Math.sin(ring) * 3.1; s.ty = -0.05;
      } else if (m === "panic") {
        // one by one into the pool, every 0.7 s
        const go = t > 1 + i * 0.7;
        if (go) { s.tx = Math.cos(ring) * 0.9; s.tz = Math.sin(ring) * 0.9; s.ty = -0.6; splashed++; }
        else { s.tx = Math.cos(ring) * 3.1; s.tz = Math.sin(ring) * 3.1; s.ty = -0.05; }
      } else if (m === "batch") {
        // gather in the batch box at the front, then go in together
        const row = i % 4, col = Math.floor(i / 4);
        const inside = t > 3.2;
        s.tx = -0.75 + row * 0.5;
        s.tz = inside ? 0.2 + col * 0.45 : 3.1 + col * 0.45;
        s.ty = inside ? -0.35 : -0.05;
        if (inside) splashed = COUNT;
      }
      s.x = ease(s.x, s.tx, m === "panic" ? 4 : 2.4, dt);
      s.y = ease(s.y, s.ty, 3, dt);
      s.z = ease(s.z, s.tz, m === "panic" ? 4 : 2.4, dt);
      const moving = Math.hypot(s.tx - s.x, s.tz - s.z) > 0.05;
      s.hop += dt * (moving ? 14 : 3);
      const g = refs.current[i];
      if (g) {
        g.visible = visible;
        g.position.set(s.x, s.y + Math.abs(Math.sin(s.hop)) * (moving ? 0.12 : 0.02), s.z);
        g.lookAt(m === "batch" && t < 3.2 ? new THREE.Vector3(s.x, s.y, 0) : new THREE.Vector3(0, s.y, 0));
      }
    });
    onSplash(splashed);
  });
  return (
    <group>
      {Array.from({ length: COUNT }, (_, i) => (
        <group key={i} ref={(el) => { refs.current[i] = el; }}>
          <RobotMesh eye={i % 3 === 0 ? "#ffd27a" : "#9fd2ff"} />
        </group>
      ))}
    </group>
  );
}

/** Helper robot (arbitrage): brings water back during the cooldown. */
function Helper({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const ref = useRef<THREE.Group>(null);
  const timer = useRef(0);
  const last = useRef<Mode>("hero");
  useFrame((_, dt) => {
    if (mode.current !== last.current) { timer.current = 0; last.current = mode.current; }
    timer.current += dt;
    const g = ref.current;
    if (!g) return;
    const on = mode.current === "batch" && timer.current > 5;
    g.visible = on;
    const a = timer.current * 0.6;
    g.position.set(Math.cos(a) * 2.7, 0.05 + Math.abs(Math.sin(timer.current * 8)) * 0.05, Math.sin(a) * 2.7);
    g.lookAt(0, 0, 0);
  });
  return (
    <group ref={ref}>
      <RobotMesh eye="#7dffb0" />
      <mesh position={[0.22, 0.45, 0.15]}>
        <cylinderGeometry args={[0.1, 0.08, 0.2, 16]} />
        <meshStandardMaterial color="#7dffb0" emissive="#2a8a55" emissiveIntensity={0.8} />
      </mesh>
    </group>
  );
}

// ------------------------------------------------------------ fire alarm

function Fire({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const N = 900;
  const ref = useRef<THREE.Points>(null);
  const grp = useRef<THREE.Group>(null);
  const seed = useMemo(() => Array.from({ length: N }, () => [Math.random(), Math.random(), Math.random()]), []);
  const pos = useMemo(() => new Float32Array(N * 3), []);
  const col = useMemo(() => new Float32Array(N * 3), []);
  const scale = useRef(0);
  useFrame(({ clock }, dt) => {
    const on = mode.current === "panic";
    scale.current = ease(scale.current, on ? 1 : 0, 3, dt);
    if (grp.current) { grp.current.scale.setScalar(Math.max(0.001, scale.current)); grp.current.visible = scale.current > 0.02; }
    const t = clock.elapsedTime;
    for (let i = 0; i < N; i++) {
      const [a, b, c] = seed[i];
      const life = (t * (0.6 + a * 0.6) + b) % 1;
      const r = (1 - life) * (1 - life) * 0.7 * (0.35 + c) + Math.sin(t * 9 + a * 30) * 0.04 * life;
      const th = c * 40 + t;
      pos[i * 3] = Math.cos(th) * r;
      pos[i * 3 + 1] = life * (0.9 + 0.5 * a) + Math.sin(t * 13 + c * 20) * 0.03;
      pos[i * 3 + 2] = Math.sin(th) * r;
      col[i * 3] = 1; col[i * 3 + 1] = Math.max(0.05, 0.9 - life * 1.3); col[i * 3 + 2] = Math.max(0, 0.35 - life * 1.2);
    }
    const g = ref.current?.geometry;
    if (g) { (g.attributes.position as THREE.BufferAttribute).needsUpdate = true; (g.attributes.color as THREE.BufferAttribute).needsUpdate = true; }
  });
  return (
    <group ref={grp} position={[0, 0.9, -3.4]}>
      <points ref={ref}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[pos, 3]} />
          <bufferAttribute attach="attributes-color" args={[col, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.09} vertexColors transparent depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>
      <pointLight color="#ff7a2a" intensity={6} distance={6} position={[0, 0.6, 0]} />
    </group>
  );
}

// ------------------------------------------------------------ batch box + gate + clock

function BatchBox({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const ref = useRef<THREE.Group>(null);
  const timer = useRef(0);
  const last = useRef<Mode>("hero");
  useFrame((_, dt) => {
    if (mode.current !== last.current) { timer.current = 0; last.current = mode.current; }
    timer.current += dt;
    const g = ref.current;
    if (!g) return;
    const on = mode.current === "batch";
    g.visible = on;
    const inside = timer.current > 3.2;
    g.position.z = ease(g.position.z, inside ? 0.45 : 3.35, 2.4, dt);
    g.position.y = ease(g.position.y, inside ? -0.15 : 0.32, 3, dt);
  });
  return (
    <group ref={ref} position={[0, 0.32, 3.35]}>
      <mesh>
        <boxGeometry args={[2.3, 0.85, 1.3]} />
        <meshStandardMaterial color="#b9b4ff" transparent opacity={0.12} emissive="#6c63ff" emissiveIntensity={0.4} depthWrite={false} />
      </mesh>
      <lineSegments>
        <edgesGeometry args={[new THREE.BoxGeometry(2.3, 0.85, 1.3)]} />
        <lineBasicMaterial color="#cfcaff" />
      </lineSegments>
    </group>
  );
}

function Gate({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const ref = useRef<THREE.Group>(null);
  const bar = useRef<THREE.Mesh>(null);
  const timer = useRef(0);
  const last = useRef<Mode>("hero");
  useFrame((_, dt) => {
    if (mode.current !== last.current) { timer.current = 0; last.current = mode.current; }
    timer.current += dt;
    if (ref.current) ref.current.visible = mode.current === "batch";
    // the bar lifts for the batch, then drops again (cooldown)
    const open = timer.current > 2.6 && timer.current < 4.2;
    if (bar.current) bar.current.rotation.z = ease(bar.current.rotation.z, open ? 1.3 : 0, 4, dt);
  });
  return (
    <group ref={ref} position={[0, 0, 2.45]}>
      <mesh position={[-1.35, 0.4, 0]}><boxGeometry args={[0.12, 0.8, 0.12]} /><meshStandardMaterial color="#e8e6ef" /></mesh>
      <mesh position={[1.35, 0.4, 0]}><boxGeometry args={[0.12, 0.8, 0.12]} /><meshStandardMaterial color="#e8e6ef" /></mesh>
      <group position={[-1.35, 0.72, 0]}>
        <mesh ref={bar} position={[1.35, 0, 0]}>
          <boxGeometry args={[2.7, 0.08, 0.08]} />
          <meshStandardMaterial color="#ff9f43" emissive="#ff7a00" emissiveIntensity={0.6} />
        </mesh>
      </group>
    </group>
  );
}

function Clock({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const ref = useRef<THREE.Group>(null);
  const hand = useRef<THREE.Mesh>(null);
  const timer = useRef(0);
  const last = useRef<Mode>("hero");
  useFrame((_, dt) => {
    if (mode.current !== last.current) { timer.current = 0; last.current = mode.current; }
    timer.current += dt;
    if (ref.current) ref.current.visible = mode.current === "batch" && timer.current > 4.2;
    if (hand.current) hand.current.rotation.z = -timer.current * 2;
  });
  return (
    <group ref={ref} position={[2.6, 1.3, 0.6]}>
      <mesh><torusGeometry args={[0.38, 0.04, 12, 48]} /><meshStandardMaterial color="#ffd27a" emissive="#b07a10" emissiveIntensity={0.7} /></mesh>
      <mesh position={[0, 0, -0.02]}><circleGeometry args={[0.36, 40]} /><meshBasicMaterial color="#141218" /></mesh>
      <mesh ref={hand} position={[0, 0, 0.01]}>
        <boxGeometry args={[0.04, 0.3, 0.02]} />
        <meshBasicMaterial color="#ffd27a" />
      </mesh>
    </group>
  );
}

// ------------------------------------------------------------ blocks on chain

function Chain({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const ref = useRef<THREE.Group>(null);
  const grow = useRef(0);
  useFrame((_, dt) => {
    const on = mode.current === "chain";
    grow.current = on ? Math.min(5, grow.current + dt * 1.2) : 0;
    const g = ref.current;
    if (!g) return;
    g.visible = on;
    g.children.forEach((c, i) => {
      const s = Math.max(0.001, Math.min(1, grow.current - i));
      c.scale.setScalar(s);
      c.rotation.y += dt * 0.3;
    });
  });
  return (
    <group ref={ref} position={[-2.4, 1.2, 0]}>
      {Array.from({ length: 5 }, (_, i) => (
        <group key={i} position={[i * 1.2, Math.sin(i) * 0.15, 0]}>
          <mesh>
            <boxGeometry args={[0.7, 0.7, 0.7]} />
            <meshStandardMaterial color="#b9b4ff" transparent opacity={0.15} emissive="#5b52e0" emissiveIntensity={0.5} depthWrite={false} />
          </mesh>
          <lineSegments>
            <edgesGeometry args={[new THREE.BoxGeometry(0.7, 0.7, 0.7)]} />
            <lineBasicMaterial color="#e2dfff" />
          </lineSegments>
          {i < 4 && (
            <mesh position={[0.6, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.02, 0.02, 0.5]} />
              <meshBasicMaterial color="#8f89d9" />
            </mesh>
          )}
        </group>
      ))}
    </group>
  );
}

function TrustCube({ mode }: { mode: React.MutableRefObject<Mode> }) {
  const ref = useRef<THREE.Group>(null);
  const pts = useMemo(() => {
    const a: number[] = [];
    for (let i = 0; i < 2500; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = 0.55 + Math.random() * 0.05;
      a.push(Math.sqrt(1 - u * u) * Math.cos(th) * r, u * r, Math.sqrt(1 - u * u) * Math.sin(th) * r);
    }
    return new Float32Array(a);
  }, []);
  useFrame((_, dt) => {
    const g = ref.current;
    if (!g) return;
    g.visible = mode.current === "trust";
    g.rotation.y += dt * 0.25;
    g.rotation.x = 0.4;
  });
  return (
    <group ref={ref} position={[0, 0.6, 0]}>
      <lineSegments>
        <edgesGeometry args={[new THREE.BoxGeometry(2, 2, 2)]} />
        <lineBasicMaterial color="#d6d3ea" transparent opacity={0.7} />
      </lineSegments>
      <mesh>
        <boxGeometry args={[2, 2, 2]} />
        <meshStandardMaterial color="#8d88c9" transparent opacity={0.06} depthWrite={false} />
      </mesh>
      <points>
        <bufferGeometry><bufferAttribute attach="attributes-position" args={[pts, 3]} /></bufferGeometry>
        <pointsMaterial size={0.02} color="#efeaff" transparent opacity={0.9} depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>
    </group>
  );
}

// ------------------------------------------------------------ world

/** Pool price as a fraction (1 = start). Reported to the page for gauges. */
export type PriceListener = (poolPrice: number) => void;

function World({ mode, onPrice }: { mode: Mode; onPrice?: PriceListener }) {
  const modeRef = useRef<Mode>(mode);
  modeRef.current = mode;
  const level = useRef(0.7);
  const agitation = useRef(0.2);
  const splashed = useRef(0);
  const timer = useRef(0);
  const last = useRef<Mode>(mode);
  const cam = useRef(new THREE.Vector3(0, 3.2, 7.2));
  const sideX = useRef(0);
  const price = useRef(1);

  useFrame(({ camera }, dt) => {
    const m = modeRef.current;
    if (m !== last.current) { timer.current = 0; last.current = m; }
    timer.current += dt;
    // pool price: panic drops ~1.2% per robot (≈9% total); batch drops 3% once, then the helper refills
    let target = 1;
    if (m === "panic") target = 1 - splashed.current * 0.0116;
    if (m === "batch") target = timer.current < 3.2 ? 1 : timer.current < 5 ? 0.97 : 0.97 + Math.min(0.03, (timer.current - 5) * 0.006);
    price.current = ease(price.current, target, 2.5, dt);
    onPrice?.(price.current);
    level.current = 0.25 + (price.current - 0.88) / 0.12 * 0.5;
    agitation.current = ease(agitation.current, m === "panic" ? 1.4 : m === "batch" ? 0.6 : 0.25, 2, dt);

    const views: Record<Mode, [number, number, number]> = {
      hero: [0, 2.6, 6.6], robots: [0, 3.4, 7.4], panic: [0.6, 3.0, 7.6],
      batch: [3.2, 3.4, 6.6], chain: [0.4, 2.2, 7.4], trust: [0, 1.6, 9.5],
    };
    const v = views[m];
    const wide = (camera as THREE.PerspectiveCamera).aspect > 1.25;
    const side = !wide ? 0 : m === "robots" || m === "batch" ? -2.6 : m === "panic" || m === "chain" ? 2.6 : 0;
    sideX.current = ease(sideX.current, side, 1.6, dt);
    cam.current.set(
      ease(camera.position.x, v[0] + side, 1.6, dt),
      ease(camera.position.y, v[1], 1.6, dt),
      ease(camera.position.z, v[2], 1.6, dt),
    );
    camera.position.copy(cam.current);
    camera.lookAt(sideX.current, m === "hero" ? 0.7 : m === "chain" || m === "trust" ? 0.6 : -0.2, 0);
  });

  const showPool = mode !== "trust";
  return (
    <>
      <ambientLight intensity={0.5} />
      <directionalLight position={[3, 6, 4]} intensity={1.6} />
      <directionalLight position={[-4, 2, -3]} intensity={0.5} color="#9f9cff" />
      <Dust />
      <group visible={showPool}>
        <Pool level={level} agitation={agitation} tint={mode === "panic" ? "#ffb48a" : "#cfd8ff"} />
        <Coins level={level} />
      </group>
      <Robots mode={modeRef} onSplash={(n) => { splashed.current = n; }} />
      <Helper mode={modeRef} />
      <Fire mode={modeRef} />
      <BatchBox mode={modeRef} />
      <Gate mode={modeRef} />
      <Clock mode={modeRef} />
      <Chain mode={modeRef} />
      <TrustCube mode={modeRef} />
    </>
  );
}

export function Scene({ mode, onPrice, className }: { mode: Mode; onPrice?: PriceListener; className?: string }) {
  return (
    <div className={className}>
      <Canvas dpr={[1, 1.75]} camera={{ position: [0, 2.6, 6.6], fov: 42 }} gl={{ antialias: true, alpha: true }}>
        <World mode={mode} onPrice={onPrice} />
      </Canvas>
    </div>
  );
}
