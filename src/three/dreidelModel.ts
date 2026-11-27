import * as THREE from 'three';
import { DreidelLetter } from '../types/game';
import {
  createBrushedBrassPBR,
  createCalmDreidelWoodPBR,
  createHebrewPlaquePBR,
} from './pbrTextures';

export interface DreidelFaceInfo {
  letter: DreidelLetter;
  localNormal: THREE.Vector3;
}

export interface DreidelPhysicsProfile {
  mass: number;
  inertiaBody: THREE.Vector3; // Principal moments (Ix, Iy, Iz) about local origin (CoM)
  tipSphereCenterLocal: THREE.Vector3;
  tipSphereRadius: number;
  hullPointsLocal: THREE.Vector3[];
  faces: DreidelFaceInfo[];
  restingHeightApprox: number;
}

/**
 * Computes exact volume, center of mass, and inertia tensor of a triangle mesh
 * relative to the parent Group origin using exact signed tetrahedron integration.
 */
function computeMeshMassProperties(
  mesh: THREE.Mesh,
  density: number
): {
  mass: number;
  com: THREE.Vector3;
  inertiaAboutOrigin: THREE.Matrix3;
} {
  const geom = mesh.geometry;
  const posAttr = geom.attributes.position;
  const indexAttr = geom.index;

  mesh.updateMatrix();
  const mat = mesh.matrix;

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let totalVol = 0;
  const weightedCom = new THREE.Vector3();

  let ixx = 0;
  let iyy = 0;
  let izz = 0;
  let ixy = 0;
  let ixz = 0;
  let iyz = 0;

  const triCount = indexAttr ? indexAttr.count / 3 : posAttr.count / 3;

  for (let t = 0; t < triCount; t++) {
    const a = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const b = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const c = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(posAttr, a).applyMatrix4(mat);
    v1.fromBufferAttribute(posAttr, b).applyMatrix4(mat);
    v2.fromBufferAttribute(posAttr, c).applyMatrix4(mat);

    cross.crossVectors(v1, v2);
    const det6 = v0.dot(cross);
    totalVol += det6 / 6;

    weightedCom.x += (det6 / 24) * (v0.x + v1.x + v2.x);
    weightedCom.y += (det6 / 24) * (v0.y + v1.y + v2.y);
    weightedCom.z += (det6 / 24) * (v0.z + v1.z + v2.z);

    const x0 = v0.x, y0 = v0.y, z0 = v0.z;
    const x1 = v1.x, y1 = v1.y, z1 = v1.z;
    const x2 = v2.x, y2 = v2.y, z2 = v2.z;

    const intX2 = (det6 / 60) * (x0 * x0 + x1 * x1 + x2 * x2 + x0 * x1 + x0 * x2 + x1 * x2);
    const intY2 = (det6 / 60) * (y0 * y0 + y1 * y1 + y2 * y2 + y0 * y1 + y0 * y2 + y1 * y2);
    const intZ2 = (det6 / 60) * (z0 * z0 + z1 * z1 + z2 * z2 + z0 * z1 + z0 * z2 + z1 * z2);

    const intXY = (det6 / 120) * (2 * (x0 * y0 + x1 * y1 + x2 * y2) + x0 * y1 + x1 * y0 + x0 * y2 + x2 * y0 + x1 * y2 + x2 * y1);
    const intXZ = (det6 / 120) * (2 * (x0 * z0 + x1 * z1 + x2 * z2) + x0 * z1 + x1 * z0 + x0 * z2 + x2 * z0 + x1 * z2 + x2 * z1);
    const intYZ = (det6 / 120) * (2 * (y0 * z0 + y1 * z1 + y2 * z2) + y0 * z1 + y1 * z0 + y0 * z2 + y2 * z0 + y1 * z2 + y2 * z1);

    ixx += intY2 + intZ2;
    iyy += intX2 + intZ2;
    izz += intX2 + intY2;
    ixy -= intXY;
    ixz -= intXZ;
    iyz -= intYZ;
  }

  const absVol = Math.abs(totalVol);
  const sign = totalVol >= 0 ? 1 : -1;
  const mass = absVol * density;
  const com = absVol > 1e-9 ? weightedCom.divideScalar(totalVol) : new THREE.Vector3();

  const inertiaAboutOrigin = new THREE.Matrix3().set(
    sign * density * ixx, sign * density * ixy, sign * density * ixz,
    sign * density * ixy, sign * density * iyy, sign * density * iyz,
    sign * density * ixz, sign * density * iyz, sign * density * izz
  );

  return { mass, com, inertiaAboutOrigin };
}

function extractContactHullFromGroup(group: THREE.Group): THREE.Vector3[] {
  const directions: THREE.Vector3[] = [];
  const N = 42;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    directions.push(new THREE.Vector3(Math.cos(theta) * radius, y, Math.sin(theta) * radius));
  }
  for (const sx of [-1, 0, 1]) {
    for (const sy of [-1, -0.35, 0.35, 1]) {
      for (const sz of [-1, 0, 1]) {
        if (sx !== 0 || sy !== 0 || sz !== 0) {
          directions.push(new THREE.Vector3(sx, sy, sz).normalize());
        }
      }
    }
  }

  const allWorldVerts: THREE.Vector3[] = [];
  const tmp = new THREE.Vector3();

  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.excludeFromHull) return;
    obj.updateMatrix();
    const pos = obj.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(obj.matrix);
      allWorldVerts.push(tmp.clone());
    }
  });

  const hullSet: THREE.Vector3[] = [];
  const epsSq = 0.014 * 0.014;

  for (const dir of directions) {
    let bestDot = -Infinity;
    let bestVert: THREE.Vector3 | null = null;
    for (let i = 0; i < allWorldVerts.length; i++) {
      const d = allWorldVerts[i].dot(dir);
      if (d > bestDot) {
        bestDot = d;
        bestVert = allWorldVerts[i];
      }
    }
    if (bestVert) {
      let duplicate = false;
      for (let j = 0; j < hullSet.length; j++) {
        if (hullSet[j].distanceToSquared(bestVert) < epsSq) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) {
        hullSet.push(bestVert.clone());
      }
    }
  }

  return hullSet;
}

export function buildDreidelModelAndProfile(maxAnisotropy: number): {
  group: THREE.Group;
  profile: DreidelPhysicsProfile;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const disposables: { dispose: () => void }[] = [];

  const woodPBR = createCalmDreidelWoodPBR(maxAnisotropy);
  const brassPBR = createBrushedBrassPBR(maxAnisotropy);
  disposables.push(woodPBR, brassPBR);

  const walnutMaterial = new THREE.MeshStandardMaterial({
    map: woodPBR.map,
    normalMap: woodPBR.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: woodPBR.roughnessMap,
    roughness: 1.0,
    aoMap: woodPBR.aoMap,
    aoMapIntensity: 0.75,
    metalness: 0.0,
    envMapIntensity: 0.24,
  });

  // Aged turned solid brass with normalMap + roughnessMap + aoMap
  const brassMaterial = new THREE.MeshStandardMaterial({
    color: 0xc9963b,
    metalness: 0.91,
    roughness: 1.0,
    roughnessMap: brassPBR.roughnessMap,
    normalMap: brassPBR.normalMap,
    normalScale: new THREE.Vector2(0.35, 0.35),
    aoMap: brassPBR.aoMap,
    aoMapIntensity: 0.6,
    envMapIntensity: 0.85,
  });

  materials.push(walnutMaterial, brassMaterial);

  // 1. Chamfered Square Body (ExtrudeGeometry with smooth bevels)
  const halfW = 0.19;
  const cornerR = 0.025;
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-halfW + cornerR, -halfW);
  bodyShape.lineTo(halfW - cornerR, -halfW);
  bodyShape.quadraticCurveTo(halfW, -halfW, halfW, -halfW + cornerR);
  bodyShape.lineTo(halfW, halfW - cornerR);
  bodyShape.quadraticCurveTo(halfW, halfW, halfW - cornerR, halfW);
  bodyShape.lineTo(-halfW + cornerR, halfW);
  bodyShape.quadraticCurveTo(-halfW, halfW, -halfW, halfW - cornerR);
  bodyShape.lineTo(-halfW, -halfW + cornerR);
  bodyShape.quadraticCurveTo(-halfW, -halfW, -halfW + cornerR, -halfW);

  const bodyGeom = new THREE.ExtrudeGeometry(bodyShape, {
    depth: 0.34,
    bevelEnabled: true,
    bevelThickness: 0.028,
    bevelSize: 0.024,
    bevelSegments: 4,
    curveSegments: 10,
  });
  bodyGeom.rotateX(Math.PI / 2);
  bodyGeom.center();

  // Scale body UVs so grain scale matches the turned lathe base & stem consistently
  const bodyUv = bodyGeom.attributes.uv;
  for (let i = 0; i < bodyUv.count; i++) {
    bodyUv.setXY(i, bodyUv.getX(i) * 2.1, bodyUv.getY(i) * 2.1);
  }
  bodyUv.needsUpdate = true;
  geometries.push(bodyGeom);

  const bodyMesh = new THREE.Mesh(bodyGeom, walnutMaterial);
  bodyMesh.position.set(0, 0.02, 0);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyMesh.userData.density = 0.8;
  group.add(bodyMesh);

  // 2. Turned Hardwood Tapered Base
  const basePoints: THREE.Vector2[] = [
    new THREE.Vector2(0.036, -0.405),
    new THREE.Vector2(0.058, -0.365),
    new THREE.Vector2(0.115, -0.285),
    new THREE.Vector2(0.185, -0.205),
    new THREE.Vector2(0.208, -0.172),
    new THREE.Vector2(0.001, -0.172),
  ];
  const baseGeom = new THREE.LatheGeometry(basePoints, 32);
  geometries.push(baseGeom);

  const baseMesh = new THREE.Mesh(baseGeom, walnutMaterial);
  baseMesh.castShadow = true;
  baseMesh.receiveShadow = true;
  baseMesh.userData.density = 0.8;
  group.add(baseMesh);

  // 3. Turned Brass Spinning Tip
  const tipRadius = 0.024;
  const tipCenterY = -0.435;
  const tipPoints: THREE.Vector2[] = [];
  for (let i = 0; i <= 10; i++) {
    const theta = (i / 10) * (Math.PI * 0.55);
    const r = Math.sin(theta) * tipRadius;
    const y = tipCenterY - Math.cos(theta) * tipRadius;
    tipPoints.push(new THREE.Vector2(Math.max(0.0005, r), y));
  }
  tipPoints.push(new THREE.Vector2(0.042, -0.405));
  tipPoints.push(new THREE.Vector2(0.0005, -0.405));

  const tipGeom = new THREE.LatheGeometry(tipPoints, 28);
  geometries.push(tipGeom);

  const tipMesh = new THREE.Mesh(tipGeom, brassMaterial);
  tipMesh.castShadow = true;
  tipMesh.userData.density = 8.4;
  tipMesh.userData.excludeFromHull = true;
  group.add(tipMesh);

  // 4. Octagonal Brass Shoulder Crown Collar
  const collarGeom = new THREE.CylinderGeometry(0.105, 0.175, 0.038, 8);
  geometries.push(collarGeom);
  const collarMesh = new THREE.Mesh(collarGeom, brassMaterial);
  collarMesh.position.set(0, 0.232, 0);
  collarMesh.rotation.y = Math.PI / 8;
  collarMesh.castShadow = true;
  collarMesh.userData.density = 8.4;
  group.add(collarMesh);

  // 5. Turned Hardwood Handle Stem
  const stemPoints: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0.25),
    new THREE.Vector2(0.068, 0.25),
    new THREE.Vector2(0.056, 0.305),
    new THREE.Vector2(0.048, 0.365),
    new THREE.Vector2(0.058, 0.425),
    new THREE.Vector2(0.046, 0.445),
    new THREE.Vector2(0.001, 0.445),
  ];
  const stemGeom = new THREE.LatheGeometry(stemPoints, 28);
  geometries.push(stemGeom);

  const stemMesh = new THREE.Mesh(stemGeom, walnutMaterial);
  stemMesh.castShadow = true;
  stemMesh.userData.density = 0.8;
  group.add(stemMesh);

  // 6. Brass Finial Cap
  const finialGeom = new THREE.SphereGeometry(0.052, 24, 16);
  finialGeom.scale(1, 0.72, 1);
  geometries.push(finialGeom);

  const finialMesh = new THREE.Mesh(finialGeom, brassMaterial);
  finialMesh.position.set(0, 0.465, 0);
  finialMesh.castShadow = true;
  finialMesh.userData.density = 8.4;
  group.add(finialMesh);

  // 7–10. Four Inlaid Ebonized-Wood & Gold-Leaf Plaques + Flush Brass Bezels
  const faceSpecs: { letter: DreidelLetter; hebrew: string; rotY: number; localNormal: THREE.Vector3 }[] = [
    { letter: 'N', hebrew: 'נ', rotY: 0, localNormal: new THREE.Vector3(0, 0, 1) },
    { letter: 'G', hebrew: 'ג', rotY: Math.PI / 2, localNormal: new THREE.Vector3(1, 0, 0) },
    { letter: 'H', hebrew: 'ה', rotY: Math.PI, localNormal: new THREE.Vector3(0, 0, -1) },
    { letter: 'S', hebrew: 'ש', rotY: -Math.PI / 2, localNormal: new THREE.Vector3(-1, 0, 0) },
  ];

  const plaqueGeom = new THREE.BoxGeometry(0.285, 0.285, 0.01);
  const bezelGeom = new THREE.BoxGeometry(0.304, 0.304, 0.006);
  geometries.push(plaqueGeom, bezelGeom);

  const faceOffset = halfW + 0.025;

  for (const spec of faceSpecs) {
    const plaquePBR = createHebrewPlaquePBR(spec.hebrew, maxAnisotropy);
    disposables.push(plaquePBR);
    const plaqueMat = new THREE.MeshStandardMaterial({
      map: plaquePBR.map,
      normalMap: plaquePBR.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: plaquePBR.roughnessMap,
      roughness: 1.0,
      aoMap: plaquePBR.aoMap,
      aoMapIntensity: 0.85,
      metalnessMap: plaquePBR.metalnessMap,
      metalness: 1.0,
      envMapIntensity: 0.58,
    });
    materials.push(plaqueMat);

    const bezelMesh = new THREE.Mesh(bezelGeom, brassMaterial);
    bezelMesh.position.set(
      spec.localNormal.x * (faceOffset - 0.002),
      0.02,
      spec.localNormal.z * (faceOffset - 0.002)
    );
    bezelMesh.rotation.y = spec.rotY;
    bezelMesh.castShadow = true;
    bezelMesh.userData.density = 8.4;
    bezelMesh.userData.excludeFromHull = true;
    group.add(bezelMesh);

    const plaqueMesh = new THREE.Mesh(plaqueGeom, plaqueMat);
    plaqueMesh.position.set(
      spec.localNormal.x * (faceOffset + 0.002),
      0.02,
      spec.localNormal.z * (faceOffset + 0.002)
    );
    plaqueMesh.rotation.y = spec.rotY;
    plaqueMesh.receiveShadow = true;
    plaqueMesh.userData.density = 1.2;
    plaqueMesh.userData.excludeFromHull = true;
    group.add(plaqueMesh);
  }

  // --- Derive Center of Mass & Inertia Tensor directly from the 3D Geometry ---
  let totalMass = 0;
  const totalWeightedCom = new THREE.Vector3();
  const partResults: { mass: number; com: THREE.Vector3; inertiaOrigin: THREE.Matrix3 }[] = [];

  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const density = Number(obj.userData.density) || 1.0;
    const props = computeMeshMassProperties(obj, density);
    partResults.push({
      mass: props.mass,
      com: props.com,
      inertiaOrigin: props.inertiaAboutOrigin,
    });
    totalMass += props.mass;
    totalWeightedCom.addScaledVector(props.com, props.mass);
  });

  const com = totalMass > 0 ? totalWeightedCom.divideScalar(totalMass) : new THREE.Vector3();

  const iOrigin = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of partResults) {
    const e = p.inertiaOrigin.elements;
    for (let k = 0; k < 9; k++) iOrigin[k] += e[k];
  }

  const cx = com.x;
  const cy = com.y;
  const cz = com.z;
  const c2 = cx * cx + cy * cy + cz * cz;

  const ix = Math.max(1e-4, iOrigin[0] - totalMass * (c2 - cx * cx));
  const iy = Math.max(1e-4, iOrigin[4] - totalMass * (c2 - cy * cy));
  const iz = Math.max(1e-4, iOrigin[8] - totalMass * (c2 - cz * cz));

  for (const child of group.children) {
    child.position.sub(com);
    child.updateMatrix();
  }

  const hullPointsLocal = extractContactHullFromGroup(group);
  const tipSphereCenterLocal = new THREE.Vector3(0, tipCenterY, 0).sub(com);
  const restingHeightApprox = faceOffset + 0.008;

  const profile: DreidelPhysicsProfile = {
    mass: totalMass,
    inertiaBody: new THREE.Vector3(ix, iy, iz),
    tipSphereCenterLocal,
    tipSphereRadius: tipRadius,
    hullPointsLocal,
    faces: faceSpecs.map((f) => ({ letter: f.letter, localNormal: f.localNormal })),
    restingHeightApprox,
  };

  const dispose = () => {
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    textures.forEach((t) => t.dispose());
    disposables.forEach((d) => d.dispose());
  };

  return { group, profile, dispose };
}
