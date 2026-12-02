import * as THREE from 'three';

export const MAX_WAKE_NODES = 16;
export const WAKE_DURATION = 1.65;

export interface WakeSampleInput {
  pos: [number, number, number];
  vel: [number, number, number];
  age: number;
  strength: number;
}

export interface WakeUniformPayload {
  positions: THREE.Vector4[]; // xyz = world pos, w = age (-1 when inactive)
  velocities: THREE.Vector4[]; // xyz = swipe dir, w = strength (0..1)
}

export class PointerWakeController {
  private readonly positions: THREE.Vector4[];
  private readonly velocities: THREE.Vector4[];
  private readonly payload: WakeUniformPayload;

  private readonly lastWorldPos = new THREE.Vector3();
  private readonly smoothedVel = new THREE.Vector3();
  private readonly deltaVec = new THREE.Vector3();
  private readonly interpPos = new THREE.Vector3();
  private readonly dirVec = new THREE.Vector3();

  private hasLastPointer = false;
  private lastMoveTime = 0;
  private nextSlot = 0;

  constructor() {
    this.positions = Array.from(
      { length: MAX_WAKE_NODES },
      () => new THREE.Vector4(0, 1, 0, -1),
    );
    this.velocities = Array.from(
      { length: MAX_WAKE_NODES },
      () => new THREE.Vector4(0, 0, 0, 0),
    );
    this.payload = {
      positions: this.positions,
      velocities: this.velocities,
    };
  }

  public addSample(worldPos: THREE.Vector3, nowMs: number, weight = 1.0): void {
    if (!this.hasLastPointer || nowMs - this.lastMoveTime > 180) {
      this.lastWorldPos.copy(worldPos);
      this.lastMoveTime = nowMs;
      this.hasLastPointer = true;

      const slot = this.nextSlot;
      this.positions[slot].set(worldPos.x, worldPos.y, worldPos.z, 0);
      this.velocities[slot].set(
        0,
        0.35,
        0,
        THREE.MathUtils.clamp(0.36 * weight, 0.1, 1.0),
      );
      this.nextSlot = (this.nextSlot + 1) % MAX_WAKE_NODES;
      this.smoothedVel.set(0, 0, 0);
      return;
    }

    this.deltaVec.subVectors(worldPos, this.lastWorldPos);
    const dist = this.deltaVec.length();
    if (dist < 0.08) {
      return;
    }

    const dtSec = Math.max((nowMs - this.lastMoveTime) * 0.001, 0.004);
    const speed = dist / dtSec;
    const speedNorm = THREE.MathUtils.clamp(speed / 26.0, 0.22, 1.0);

    this.dirVec.copy(this.deltaVec).divideScalar(dist);
    if (this.smoothedVel.lengthSq() < 0.0001) {
      this.smoothedVel.copy(this.dirVec);
    } else {
      this.smoothedVel.lerp(this.dirVec, 0.55);
      if (this.smoothedVel.lengthSq() < 0.0001) {
        this.smoothedVel.copy(this.dirVec);
      } else {
        this.smoothedVel.normalize();
      }
    }

    const steps = Math.min(4, Math.max(1, Math.ceil(dist / 1.25)));
    const strength = THREE.MathUtils.clamp((0.40 + 0.60 * speedNorm) * weight, 0.16, 1.0);

    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      this.interpPos.lerpVectors(this.lastWorldPos, worldPos, t);
      const slot = this.nextSlot;
      this.positions[slot].set(this.interpPos.x, this.interpPos.y, this.interpPos.z, 0);
      this.velocities[slot].set(
        this.smoothedVel.x,
        this.smoothedVel.y,
        this.smoothedVel.z,
        strength,
      );
      this.nextSlot = (this.nextSlot + 1) % MAX_WAKE_NODES;
    }

    this.lastWorldPos.copy(worldPos);
    this.lastMoveTime = nowMs;
  }

  public endStroke(): void {
    this.hasLastPointer = false;
  }

  public setDeterministicTrail(samples: WakeSampleInput[]): void {
    this.clear();

    const count = Math.min(samples.length, MAX_WAKE_NODES);
    for (let i = 0; i < count; i++) {
      const sample = samples[i];
      if (sample.age >= 0 && sample.age < WAKE_DURATION) {
        this.positions[i].set(sample.pos[0], sample.pos[1], sample.pos[2], sample.age);
        this.dirVec.set(sample.vel[0], sample.vel[1], sample.vel[2]);
        if (this.dirVec.lengthSq() > 1e-8) {
          this.dirVec.normalize();
        } else {
          this.dirVec.set(0, 0, 0);
        }
        const strength = THREE.MathUtils.clamp(sample.strength, 0, 1.2);
        this.velocities[i].set(this.dirVec.x, this.dirVec.y, this.dirVec.z, strength);
      }
    }

    this.nextSlot = count % MAX_WAKE_NODES;
  }

  public clear(): void {
    for (let i = 0; i < MAX_WAKE_NODES; i++) {
      this.positions[i].w = -1;
      this.velocities[i].set(0, 0, 0, 0);
    }
    this.hasLastPointer = false;
    this.nextSlot = 0;
    this.smoothedVel.set(0, 0, 0);
  }

  public update(dt: number): void {
    const safeDt = Math.max(0, dt);
    for (let i = 0; i < MAX_WAKE_NODES; i++) {
      const age = this.positions[i].w;
      if (age >= 0) {
        const nextAge = age + safeDt;
        if (nextAge >= WAKE_DURATION) {
          this.positions[i].w = -1;
          this.velocities[i].w = 0;
        } else {
          this.positions[i].w = nextAge;
        }
      }
    }
  }

  public get activeCount(): number {
    let count = 0;
    for (let i = 0; i < MAX_WAKE_NODES; i++) {
      const age = this.positions[i].w;
      if (age >= 0 && age < WAKE_DURATION) {
        count += 1;
      }
    }
    return count;
  }

  public get wakeEnergy(): number {
    let total = 0;
    for (let i = 0; i < MAX_WAKE_NODES; i++) {
      const age = this.positions[i].w;
      if (age >= 0 && age < WAKE_DURATION) {
        const strength = this.velocities[i].w;
        const rise = Math.min(1, age / 0.07);
        const decay = Math.pow(1 - age / WAKE_DURATION, 2);
        total += rise * decay * strength;
      }
    }
    return THREE.MathUtils.clamp(total / 3.2, 0, 1);
  }

  public get uniformPayload(): WakeUniformPayload {
    return this.payload;
  }
}
