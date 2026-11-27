import * as THREE from 'three';
import { DreidelLetter, SpinLaunchPayload } from '../types/game';
import { DreidelPhysicsProfile } from '../three/dreidelModel';

/**
 * Deterministic seeded PRNG (Mulberry32) so all peers run the exact same
 * wood-grain micro-perturbations and arrive at identical settling faces.
 */
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PhysicsStepEvents {
  impactIntensity: number; // > 0 when hull strikes tabletop
  spinRate: number;
  tipSpeed: number;
  tiltAngle: number;
  isTipTouching: boolean;
  isSettled: boolean;
  settledLetter: DreidelLetter | null;
}

const GRAVITY = 9.81;
const SUBSTEP_DT = 1 / 120;
const ARENA_RADIUS = 1.48;

/**
 * Geometry-driven rigid-body top simulator.
 * Zero allocations inside step() to preserve battery and eliminate GC stutter on mobile.
 */
export class DreidelRigidBodyEngine {
  private readonly profile: DreidelPhysicsProfile;
  private readonly invMass: number;
  private readonly inertia: THREE.Vector3;
  private readonly invInertia: THREE.Vector3;

  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public readonly orientation = new THREE.Quaternion();
  public readonly angularVelocityBody = new THREE.Vector3();

  public isSettled = true;
  public settledLetter: DreidelLetter | null = null;

  private accumulator = 0;
  private settleTimer = 0;
  private tipOffTimer = 0;
  private spinAge = 0;
  private rng: () => number = mulberry32(1);

  // Pre-allocated scratch math objects (zero GC in loop)
  private readonly _qConj = new THREE.Quaternion();
  private readonly _qDelta = new THREE.Quaternion();
  private readonly _upWorld = new THREE.Vector3(0, 1, 0);
  private readonly _axisWorld = new THREE.Vector3();
  private readonly _vWorld = new THREE.Vector3();
  private readonly _rArm = new THREE.Vector3();
  private readonly _rArmBody = new THREE.Vector3();
  private readonly _omegaWorld = new THREE.Vector3();
  private readonly _vContact = new THREE.Vector3();
  private readonly _vTan = new THREE.Vector3();
  private readonly _impulseWorld = new THREE.Vector3();
  private readonly _torqueWorld = new THREE.Vector3();
  private readonly _torqueBody = new THREE.Vector3();
  private readonly _angCrossI = new THREE.Vector3();
  private readonly _iOmega = new THREE.Vector3();
  private readonly _faceNormalWorld = new THREE.Vector3();

  constructor(profile: DreidelPhysicsProfile) {
    this.profile = profile;
    this.invMass = 1 / Math.max(1e-4, profile.mass);
    this.inertia = profile.inertiaBody.clone();
    this.invInertia = new THREE.Vector3(
      1 / Math.max(1e-5, profile.inertiaBody.x),
      1 / Math.max(1e-5, profile.inertiaBody.y),
      1 / Math.max(1e-5, profile.inertiaBody.z)
    );
    this.resetIdle();
  }

  public resetIdle(): void {
    const tipBottomY = -this.profile.tipSphereCenterLocal.y + this.profile.tipSphereRadius;
    this.position.set(0, tipBottomY, 0);
    this.velocity.set(0, 0, 0);
    this.orientation.identity();
    this.angularVelocityBody.set(0, 0, 0);
    this.isSettled = true;
    this.settledLetter = null;
    this.accumulator = 0;
    this.settleTimer = 0;
    this.tipOffTimer = 0;
    this.spinAge = 0;
  }

  public launch(payload: SpinLaunchPayload): void {
    this.rng = mulberry32(payload.seed);
    this.accumulator = 0;
    this.settleTimer = 0;
    this.tipOffTimer = 0;
    this.spinAge = 0;
    this.isSettled = false;
    this.settledLetter = null;

    // Start slightly raised as if released from thumb & forefinger
    const tipBottomDist = -this.profile.tipSphereCenterLocal.y + this.profile.tipSphereRadius;
    this.position.set(0, tipBottomDist + 0.055, 0);

    // Orient with slight natural release tilt
    const tiltAxis = new THREE.Vector3(
      Math.cos(payload.tiltAzimuth),
      0,
      Math.sin(payload.tiltAzimuth)
    ).normalize();
    this.orientation.setFromAxisAngle(tiltAxis, payload.tiltAngle);

    // Initial spin velocity along dreidel symmetry axis (+Y in body space)
    this.angularVelocityBody.set(
      (this.rng() - 0.5) * 0.8,
      payload.spinSpeed,
      (this.rng() - 0.5) * 0.8
    );

    this.velocity.set(payload.linearVx, -0.18, payload.linearVz);
  }

  public step(frameDt: number): PhysicsStepEvents {
    const events: PhysicsStepEvents = {
      impactIntensity: 0,
      spinRate: Math.abs(this.angularVelocityBody.y),
      tipSpeed: 0,
      tiltAngle: 0,
      isTipTouching: false,
      isSettled: this.isSettled,
      settledLetter: this.settledLetter,
    };

    if (this.isSettled) {
      return events;
    }

    // Clamp frame delta to prevent spiral of death when switching tabs
    const clampedDt = Math.min(frameDt, 0.05);
    this.accumulator += clampedDt;

    while (this.accumulator >= SUBSTEP_DT) {
      this.stepSubstep(SUBSTEP_DT, events);
      this.accumulator -= SUBSTEP_DT;
      if (this.isSettled) break;
    }

    // Compute live tilt & tip telemetry for audio
    this._axisWorld.set(0, 1, 0).applyQuaternion(this.orientation).normalize();
    events.tiltAngle = Math.acos(THREE.MathUtils.clamp(this._axisWorld.y, -1, 1));
    events.spinRate = Math.abs(this.angularVelocityBody.y);
    events.isSettled = this.isSettled;
    events.settledLetter = this.settledLetter;

    return events;
  }

  private stepSubstep(dt: number, events: PhysicsStepEvents): void {
    this.spinAge += dt;

    // 1. Gravity
    this.velocity.y -= GRAVITY * dt;

    // 2. Aerodynamic & internal spin decay (causes top to naturally lose energy over ~5-7s)
    const spinDrag = 0.24;
    this.angularVelocityBody.y *= Math.exp(-spinDrag * dt);
    this.angularVelocityBody.x *= Math.exp(-0.18 * dt);
    this.angularVelocityBody.z *= Math.exp(-0.18 * dt);

    // 3. Euler rigid-body gyroscopic equation in body frame:
    // I * d(omega)/dt = - omega x (I * omega)
    this._iOmega.set(
      this.inertia.x * this.angularVelocityBody.x,
      this.inertia.y * this.angularVelocityBody.y,
      this.inertia.z * this.angularVelocityBody.z
    );
    this._angCrossI.crossVectors(this.angularVelocityBody, this._iOmega);
    this.angularVelocityBody.x -= this._angCrossI.x * this.invInertia.x * dt;
    this.angularVelocityBody.y -= this._angCrossI.y * this.invInertia.y * dt;
    this.angularVelocityBody.z -= this._angCrossI.z * this.invInertia.z * dt;

    // 4. Integrate position & orientation
    this.position.addScaledVector(this.velocity, dt);

    this._omegaWorld.copy(this.angularVelocityBody).applyQuaternion(this.orientation);
    const omegaMag = this._omegaWorld.length();
    if (omegaMag > 1e-6) {
      const halfAngle = 0.5 * omegaMag * dt;
      const s = Math.sin(halfAngle) / omegaMag;
      this._qDelta.set(
        this._omegaWorld.x * s,
        this._omegaWorld.y * s,
        this._omegaWorld.z * s,
        Math.cos(halfAngle)
      );
      this.orientation.premultiply(this._qDelta).normalize();
    }

    // 5. Spherical Brass Tip Contact with Wooden Table (y = 0)
    this._rArm
      .copy(this.profile.tipSphereCenterLocal)
      .applyQuaternion(this.orientation);
    const tipSphereY = this.position.y + this._rArm.y;
    const tipPenetration = this.profile.tipSphereRadius - tipSphereY;

    if (tipPenetration > 0) {
      events.isTipTouching = true;

      // Exact contact lever arm from CoM to bottom of brass sphere
      this._rArm.y -= this.profile.tipSphereRadius;
      this.position.y += tipPenetration;

      // Contact velocity v_c = v_cm + omega x r_arm
      this._omegaWorld.copy(this.angularVelocityBody).applyQuaternion(this.orientation);
      this._vContact.crossVectors(this._omegaWorld, this._rArm).add(this.velocity);

      const vn = this._vContact.y;
      if (vn < 0) {
        const restitution = vn < -0.55 ? 0.34 : 0.0;
        const jn = this.computeNormalImpulse(this._rArm, vn, restitution);
        if (jn > 0) {
          this.applyWorldImpulse(0, jn, 0, this._rArm);
          if (-vn > 0.35) {
            events.impactIntensity = Math.max(events.impactIntensity, Math.min(0.85, -vn * 0.45));
          }
        }
      }

      // Coulomb friction + subtle wood-grain micro-perturbation causing natural spiral wander
      this._omegaWorld.copy(this.angularVelocityBody).applyQuaternion(this.orientation);
      this._vContact.crossVectors(this._omegaWorld, this._rArm).add(this.velocity);
      this._vTan.set(this._vContact.x, 0, this._vContact.z);
      const tanSpeed = this._vTan.length();
      events.tipSpeed = tanSpeed;

      if (tanSpeed > 1e-4) {
        const normalForce = this.profile.mass * GRAVITY;
        const muTip = 0.22;
        const maxJt = muTip * normalForce * dt;
        const kTan = this.computeTangentEffMass(this._rArm, this._vTan);
        const jt = Math.min(maxJt, tanSpeed * kTan);
        this._vTan.divideScalar(tanSpeed);
        this.applyWorldImpulse(-this._vTan.x * jt, 0, -this._vTan.z * jt, this._rArm);
      }

      // Pivoting wood-tip torsional friction (scales down spin realistically)
      const spinSign = Math.sign(this.angularVelocityBody.y);
      if (spinSign !== 0) {
        const pivotFrictionTorque = 0.0022 * this.profile.mass * GRAVITY;
        const dOmegaY = (pivotFrictionTorque * this.invInertia.y) * dt;
        if (Math.abs(this.angularVelocityBody.y) <= dOmegaY) {
          this.angularVelocityBody.y = 0;
        } else {
          this.angularVelocityBody.y -= spinSign * dOmegaY;
        }
      }

      // Tiny organic wood-grain lateral nudge while spinning fast so path is never robotic
      if (Math.abs(this.angularVelocityBody.y) > 8) {
        this.velocity.x += (this.rng() - 0.5) * 0.045 * dt;
        this.velocity.z += (this.rng() - 0.5) * 0.045 * dt;
      }
    }

    // 6. Geometry-Derived Hull Vertex Contacts (base pyramid, square body corners, collar, finial)
    const hull = this.profile.hullPointsLocal;
    let deepestPenetration = 0;
    let contactCount = 0;

    for (let i = 0; i < hull.length; i++) {
      this._rArm.copy(hull[i]).applyQuaternion(this.orientation);
      const worldY = this.position.y + this._rArm.y;
      if (worldY < 0) {
        const pen = -worldY;
        if (pen > deepestPenetration) deepestPenetration = pen;
        contactCount++;

        this._omegaWorld.copy(this.angularVelocityBody).applyQuaternion(this.orientation);
        this._vContact.crossVectors(this._omegaWorld, this._rArm).add(this.velocity);

        const vn = this._vContact.y;
        if (vn < -0.005) {
          const restitution = vn < -0.45 ? 0.24 : 0.0;
          const jn = this.computeNormalImpulse(this._rArm, vn, restitution);
          if (jn > 0) {
            // Divide impulse share when multiple points are already penetrating so resting edges don't seesaw
            const impulseScale = contactCount > 1 ? 0.65 : 1.0;
            this.applyWorldImpulse(0, jn * impulseScale, 0, this._rArm);
            if (-vn > 0.25) {
              events.impactIntensity = Math.max(
                events.impactIntensity,
                Math.min(1.0, (-vn - 0.18) * 0.52)
              );
            }
          }

          // Wood-on-wood sliding friction at hull corner
          this._vTan.set(this._vContact.x, 0, this._vContact.z);
          const tanLen = this._vTan.length();
          if (tanLen > 1e-4) {
            const muWood = 0.55;
            const jt = Math.min(muWood * jn, tanLen * this.computeTangentEffMass(this._rArm, this._vTan));
            this._vTan.divideScalar(tanLen);
            this.applyWorldImpulse(-this._vTan.x * jt, 0, -this._vTan.z * jt, this._rArm);
          }
        }
      }
    }

    if (deepestPenetration > 0) {
      this.position.y += deepestPenetration;
      if (this.velocity.y < 0) {
        this.velocity.y = 0;
      }
    }

    this._axisWorld.set(0, 1, 0).applyQuaternion(this.orientation);
    const isLyingOnSide = Math.abs(this._axisWorld.y) < 0.45;

    // Strong contact-patch damping when resting/rocking on body faces
    if (contactCount >= 2) {
      const linDamp = isLyingOnSide ? 11.0 : 5.5;
      const angDamp = isLyingOnSide ? 12.5 : 4.5;
      this.velocity.x *= Math.exp(-linDamp * dt);
      this.velocity.z *= Math.exp(-linDamp * dt);
      this.angularVelocityBody.multiplyScalar(Math.exp(-angDamp * dt));
    }

    // 7. Gentle arena rim bumper so the dreidel never slides off the wooden table
    const radialDist = Math.hypot(this.position.x, this.position.z);
    if (radialDist > ARENA_RADIUS) {
      const nx = this.position.x / radialDist;
      const nz = this.position.z / radialDist;
      this.position.x = nx * ARENA_RADIUS;
      this.position.z = nz * ARENA_RADIUS;
      const vRad = this.velocity.x * nx + this.velocity.z * nz;
      if (vRad > 0) {
        this.velocity.x -= 1.45 * vRad * nx;
        this.velocity.z -= 1.45 * vRad * nz;
        events.impactIntensity = Math.max(events.impactIntensity, Math.min(0.6, vRad * 0.5));
      }
    }

    // 8. Check for true side-resting settlement
    const linSpeedSq = this.velocity.lengthSq();
    const angSpeedSq = this.angularVelocityBody.lengthSq();

    if (this.spinAge > 0.8 && Math.abs(this.angularVelocityBody.y) < 4.5 && Math.abs(this._axisWorld.y) > 0.94) {
      this.angularVelocityBody.x += (this.rng() > 0.5 ? 1 : -1) * 0.65 * dt;
      this.angularVelocityBody.z += (this.rng() > 0.5 ? 1 : -1) * 0.65 * dt;
    }

    // Track how long the dreidel has been lying on its side with the tip off the wood
    if (this.spinAge > 0.6 && !events.isTipTouching && isLyingOnSide && contactCount >= 1) {
      this.tipOffTimer += dt;
    } else {
      this.tipOffTimer = 0;
    }

    if (this.spinAge > 0.6 && isLyingOnSide && linSpeedSq < 0.015 && angSpeedSq < 0.14 && contactCount >= 1) {
      this.settleTimer += dt;
    } else {
      this.settleTimer = 0;
    }

    // Settle cleanly once slow on its side, or guaranteed after tip has been off the table for 1.15s
    if (this.settleTimer >= 0.24 || this.tipOffTimer >= 1.15) {
      const result = this.readTopFace();
      // If somehow balanced on a 45-degree edge before tipOff timeout, give one quick roll nudge
      if (result.alignment < 0.82 && this.tipOffTimer < 1.15) {
        this.angularVelocityBody.y += (this.rng() > 0.5 ? 1 : -1) * 1.8;
        this.settleTimer = 0;
      } else {
        // Align winning face flush with tabletop (+Y) while preserving yaw
        const winningFace = this.profile.faces.find((f) => f.letter === result.letter);
        if (winningFace) {
          this._faceNormalWorld
            .copy(winningFace.localNormal)
            .applyQuaternion(this.orientation)
            .normalize();
          this._qDelta.setFromUnitVectors(this._faceNormalWorld, this._upWorld);
          this.orientation.premultiply(this._qDelta).normalize();

          let minY = Infinity;
          for (let i = 0; i < hull.length; i++) {
            this._rArm.copy(hull[i]).applyQuaternion(this.orientation);
            if (this._rArm.y < minY) minY = this._rArm.y;
          }
          if (Number.isFinite(minY)) {
            this.position.y = -minY;
          }
        }
        this.velocity.set(0, 0, 0);
        this.angularVelocityBody.set(0, 0, 0);
        this.isSettled = true;
        this.settledLetter = result.letter;
      }
    }
  }

  private computeNormalImpulse(rArm: THREE.Vector3, vn: number, restitution: number): number {
    // r x n where n = (0, 1, 0) -> ( -r.z, 0, r.x )
    this._vWorld.set(-rArm.z, 0, rArm.x);
    this._qConj.copy(this.orientation).invert();
    this._rArmBody.copy(this._vWorld).applyQuaternion(this._qConj);

    const rotTerm =
      this._rArmBody.x * this._rArmBody.x * this.invInertia.x +
      this._rArmBody.y * this._rArmBody.y * this.invInertia.y +
      this._rArmBody.z * this._rArmBody.z * this.invInertia.z;

    const effMassInv = this.invMass + rotTerm;
    return Math.max(0, (-(1 + restitution) * vn) / Math.max(1e-6, effMassInv));
  }

  private computeTangentEffMass(rArm: THREE.Vector3, dirNonNorm: THREE.Vector3): number {
    const len = dirNonNorm.length();
    if (len < 1e-6) return this.profile.mass;
    const tx = dirNonNorm.x / len;
    const tz = dirNonNorm.z / len;

    // r x t
    this._vWorld.set(rArm.y * tz, rArm.z * tx - rArm.x * tz, -rArm.y * tx);
    this._qConj.copy(this.orientation).invert();
    this._rArmBody.copy(this._vWorld).applyQuaternion(this._qConj);

    const rotTerm =
      this._rArmBody.x * this._rArmBody.x * this.invInertia.x +
      this._rArmBody.y * this._rArmBody.y * this.invInertia.y +
      this._rArmBody.z * this._rArmBody.z * this.invInertia.z;

    return 1 / Math.max(1e-6, this.invMass + rotTerm);
  }

  private applyWorldImpulse(jx: number, jy: number, jz: number, rArm: THREE.Vector3): void {
    this._impulseWorld.set(jx, jy, jz);
    this.velocity.addScaledVector(this._impulseWorld, this.invMass);

    this._torqueWorld.crossVectors(rArm, this._impulseWorld);
    this._qConj.copy(this.orientation).invert();
    this._torqueBody.copy(this._torqueWorld).applyQuaternion(this._qConj);

    this.angularVelocityBody.x += this._torqueBody.x * this.invInertia.x;
    this.angularVelocityBody.y += this._torqueBody.y * this.invInertia.y;
    this.angularVelocityBody.z += this._torqueBody.z * this.invInertia.z;
  }

  public readTopFace(): { letter: DreidelLetter; alignment: number } {
    let bestLetter: DreidelLetter = 'N';
    let bestDot = -Infinity;

    for (const face of this.profile.faces) {
      this._faceNormalWorld.copy(face.localNormal).applyQuaternion(this.orientation).normalize();
      const dot = this._faceNormalWorld.dot(this._upWorld);
      if (dot > bestDot) {
        bestDot = dot;
        bestLetter = face.letter;
      }
    }

    return { letter: bestLetter, alignment: bestDot };
  }
}
