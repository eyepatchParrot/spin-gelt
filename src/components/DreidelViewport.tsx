import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { WoodSpinAudioEngine } from '../audio/woodAudio';
import { DreidelRigidBodyEngine } from '../physics/dreidelPhysics';
import { buildDreidelModelAndProfile } from '../three/dreidelModel';
import {
  createBrushedBrassPBR,
  createCalmDreidelWoodPBR,
  createGeltCoinPBR,
  createLinenPBR,
  createTabletopWoodPBR,
  PBRTextureSet,
} from '../three/pbrTextures';
import { DreidelLetter, SpinLaunchPayload } from '../types/game';

interface DreidelViewportProps {
  canSpin: boolean;
  activeSpin: SpinLaunchPayload | null;
  potCount: number;
  audioEngine: WoodSpinAudioEngine;
  onSwipeSpin: (payload: SpinLaunchPayload) => void;
  onSpinSettled: (turnId: string, letter: DreidelLetter) => void;
  resetSignal: number;
}

function createRoomBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#18120f');
  grad.addColorStop(0.42, '#241a15');
  grad.addColorStop(0.68, '#2f211a');
  grad.addColorStop(1.0, '#16100d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 8, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(8, 4, 2, 0.78)');
  grad.addColorStop(0.45, 'rgba(8, 4, 2, 0.35)');
  grad.addColorStop(1, 'rgba(8, 4, 2, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const DreidelViewport: React.FC<DreidelViewportProps> = ({
  canSpin,
  activeSpin,
  potCount,
  audioEngine,
  onSwipeSpin,
  onSpinSettled,
  resetSignal,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const canSpinRef = useRef(canSpin);
  const onSwipeSpinRef = useRef(onSwipeSpin);
  const onSpinSettledRef = useRef(onSpinSettled);
  const audioRef = useRef(audioEngine);

  canSpinRef.current = canSpin;
  onSwipeSpinRef.current = onSwipeSpin;
  onSpinSettledRef.current = onSpinSettled;
  audioRef.current = audioEngine;

  const [webglLost, setWebglLost] = useState(false);
  const [swipeFeedback, setSwipeFeedback] = useState<{
    active: boolean;
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  }>({ active: false, startX: 0, startY: 0, currX: 0, currY: 0 });

  // Imperative scene refs
  const sceneControllerRef = useRef<{
    launchSpin: (payload: SpinLaunchPayload) => void;
    resetIdle: () => void;
    updatePotCoins: (count: number) => void;
    setControlsEnabled: (enabled: boolean) => void;
    requestRender: () => void;
  } | null>(null);

  const activeTurnIdRef = useRef<string | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglLost(true);
    };
    const onContextRestored = () => setWebglLost(false);
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x211713);
    scene.fog = new THREE.FogExp2(0x211713, 0.042);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 45);
    camera.position.set(0, 1.95, 2.35);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.enablePan = false;
    controls.minDistance = 1.55;
    controls.maxDistance = 3.75;
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = 1.15;
    controls.target.set(0, 0.12, 0);
    controls.update();

    // Balanced warm interior table-lamp & cool window-fill lighting rig
    const hemiLight = new THREE.HemisphereLight(0xf3dfc6, 0x2b1810, 0.68);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffead2, 2.15);
    keyLight.position.set(2.9, 4.3, 2.5);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 14;
    keyLight.shadow.camera.left = -2.25;
    keyLight.shadow.camera.right = 2.25;
    keyLight.shadow.camera.top = 2.25;
    keyLight.shadow.camera.bottom = -2.25;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.015;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xc2d4ed, 0.65);
    rimLight.position.set(-2.8, 2.7, -2.4);
    scene.add(rimLight);

    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();

    // Track disposable scene resources
    const extraGeoms: THREE.BufferGeometry[] = [];
    const extraMats: THREE.Material[] = [];
    const extraTexs: THREE.Texture[] = [];
    const pbrSets: Array<Pick<PBRTextureSet, 'dispose'>> = [];

    // Warm ambient dining-room backdrop dome (replaces empty black void)
    const roomTex = createRoomBackdropTexture();
    extraTexs.push(roomTex);
    const roomDomeGeom = new THREE.SphereGeometry(22, 32, 20);
    const roomDomeMat = new THREE.MeshBasicMaterial({
      map: roomTex,
      side: THREE.BackSide,
      fog: false,
    });
    extraGeoms.push(roomDomeGeom);
    extraMats.push(roomDomeMat);
    scene.add(new THREE.Mesh(roomDomeGeom, roomDomeMat));

    // Grounded dining-room floor well below the table
    const floorGeom = new THREE.CircleGeometry(18, 48);
    floorGeom.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x241610,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.15,
    });
    extraGeoms.push(floorGeom);
    extraMats.push(floorMat);
    const floorMesh = new THREE.Mesh(floorGeom, floorMat);
    floorMesh.position.y = -0.95;
    scene.add(floorMesh);

    // Calm Hand-Rubbed Mahogany Round Dining Tabletop with full PBR maps (map, normalMap, roughnessMap, aoMap)
    const tablePBR = createTabletopWoodPBR(maxAnisotropy);
    const bowlWoodPBR = createCalmDreidelWoodPBR(maxAnisotropy);
    const brassPBR = createBrushedBrassPBR(maxAnisotropy);
    pbrSets.push(tablePBR, bowlWoodPBR, brassPBR);

    const tableGeom = new THREE.CircleGeometry(2.48, 72);
    tableGeom.rotateX(-Math.PI / 2);
    const tableMat = new THREE.MeshStandardMaterial({
      map: tablePBR.map,
      normalMap: tablePBR.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: tablePBR.roughnessMap,
      roughness: 1.0,
      aoMap: tablePBR.aoMap,
      aoMapIntensity: 0.85,
      metalness: 0.0,
      envMapIntensity: 0.24,
    });
    const tableMesh = new THREE.Mesh(tableGeom, tableMat);
    tableMesh.position.y = 0;
    tableMesh.receiveShadow = true;
    scene.add(tableMesh);

    // Molded solid-wood bullnose perimeter rim with matching calm wood grain & PBR maps
    const bullnosePts = [
      new THREE.Vector2(2.47, 0.0),
      new THREE.Vector2(2.53, -0.005),
      new THREE.Vector2(2.56, -0.032),
      new THREE.Vector2(2.55, -0.072),
      new THREE.Vector2(2.48, -0.105),
      new THREE.Vector2(2.36, -0.105),
    ];
    const rimGeom = new THREE.LatheGeometry(bullnosePts, 72);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x8d5840,
      map: bowlWoodPBR.map,
      normalMap: bowlWoodPBR.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: bowlWoodPBR.roughnessMap,
      roughness: 1.0,
      aoMap: bowlWoodPBR.aoMap,
      aoMapIntensity: 0.75,
      metalness: 0.0,
      envMapIntensity: 0.22,
    });
    extraGeoms.push(rimGeom);
    extraMats.push(rimMat);
    scene.add(new THREE.Mesh(rimGeom, rimMat));

    // Solid mahogany under-apron
    const apronGeom = new THREE.CylinderGeometry(2.28, 2.24, 0.16, 48);
    const apronMat = new THREE.MeshStandardMaterial({
      color: 0x6b402c,
      map: bowlWoodPBR.map,
      normalMap: bowlWoodPBR.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: bowlWoodPBR.roughnessMap,
      roughness: 1.0,
      aoMap: bowlWoodPBR.aoMap,
      aoMapIntensity: 0.8,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });
    extraGeoms.push(apronGeom);
    extraMats.push(apronMat);
    const apronMesh = new THREE.Mesh(apronGeom, apronMat);
    apronMesh.position.y = -0.185;
    scene.add(apronMesh);

    // Subtle inlaid aged-brass boundary ring around the spinning zone
    const ringGeom = new THREE.RingGeometry(1.53, 1.552, 72);
    ringGeom.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xb88635,
      normalMap: brassPBR.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: brassPBR.roughnessMap,
      roughness: 1.0,
      aoMap: brassPBR.aoMap,
      aoMapIntensity: 0.55,
      metalness: 0.88,
      envMapIntensity: 0.75,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const ringMesh = new THREE.Mesh(ringGeom, ringMat);
    ringMesh.position.y = 0.002;
    ringMesh.receiveShadow = true;
    scene.add(ringMesh);

    // Woven oatmeal-flax linen table runner along the far table edge
    const linenPBR = createLinenPBR(maxAnisotropy);
    pbrSets.push(linenPBR);
    const runnerGeom = new THREE.BoxGeometry(3.35, 0.007, 0.54);
    const runnerMat = new THREE.MeshStandardMaterial({
      map: linenPBR.map,
      normalMap: linenPBR.normalMap,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: linenPBR.roughnessMap,
      roughness: 1.0,
      aoMap: linenPBR.aoMap,
      aoMapIntensity: 0.85,
      metalness: 0.0,
      envMapIntensity: 0.12,
    });
    extraGeoms.push(runnerGeom);
    extraMats.push(runnerMat);
    const runnerMesh = new THREE.Mesh(runnerGeom, runnerMat);
    runnerMesh.position.set(0, 0.0035, -1.9);
    runnerMesh.receiveShadow = true;
    scene.add(runnerMesh);

    // Turned Dark Walnut Gelt Bowl with Brushed Brass Rim
    const dishPoints = [
      new THREE.Vector2(0.001, 0.0),
      new THREE.Vector2(0.27, 0.0),
      new THREE.Vector2(0.355, 0.034),
      new THREE.Vector2(0.375, 0.068),
      new THREE.Vector2(0.348, 0.072),
      new THREE.Vector2(0.275, 0.022),
      new THREE.Vector2(0.001, 0.02),
    ];
    const dishGeom = new THREE.LatheGeometry(dishPoints, 36);
    const dishMat = new THREE.MeshStandardMaterial({
      color: 0x6f4330,
      map: bowlWoodPBR.map,
      normalMap: bowlWoodPBR.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: bowlWoodPBR.roughnessMap,
      roughness: 1.0,
      aoMap: bowlWoodPBR.aoMap,
      aoMapIntensity: 0.8,
      metalness: 0.0,
      envMapIntensity: 0.24,
    });
    const dishRimGeom = new THREE.TorusGeometry(0.364, 0.011, 12, 48);
    dishRimGeom.rotateX(Math.PI / 2);
    const dishRimMat = new THREE.MeshStandardMaterial({
      color: 0xc28f38,
      normalMap: brassPBR.normalMap,
      normalScale: new THREE.Vector2(0.4, 0.4),
      roughnessMap: brassPBR.roughnessMap,
      roughness: 1.0,
      aoMap: brassPBR.aoMap,
      aoMapIntensity: 0.6,
      metalness: 0.9,
      envMapIntensity: 0.82,
    });
    extraGeoms.push(dishGeom, dishRimGeom);
    extraMats.push(dishMat, dishRimMat);
    const dishMesh = new THREE.Mesh(dishGeom, dishMat);
    dishMesh.position.set(-1.58, 0, -0.94);
    dishMesh.castShadow = !isSoftwareGl;
    dishMesh.receiveShadow = true;
    const dishRimMesh = new THREE.Mesh(dishRimGeom, dishRimMat);
    dishRimMesh.position.set(-1.58, 0.069, -0.94);
    scene.add(dishMesh, dishRimMesh);

    // Soft radial contact shadow under the dreidel
    const contactShadowTex = createContactShadowTexture();
    const shadowPlaneGeom = new THREE.PlaneGeometry(0.9, 0.9);
    shadowPlaneGeom.rotateX(-Math.PI / 2);
    const shadowPlaneMat = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
    });
    const shadowPlane = new THREE.Mesh(shadowPlaneGeom, shadowPlaneMat);
    shadowPlane.position.y = 0.003;
    scene.add(shadowPlane);

    // Instanced Embossed Gold-Foil Gelt Coins stacked neatly inside the Gelt Bowl
    const MAX_COINS = 64;
    const coinPBR = createGeltCoinPBR(maxAnisotropy);
    pbrSets.push(coinPBR);
    const coinGeom = new THREE.CylinderGeometry(0.072, 0.072, 0.016, 28);
    const coinMat = new THREE.MeshStandardMaterial({
      map: coinPBR.map,
      normalMap: coinPBR.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: coinPBR.roughnessMap,
      roughness: 1.0,
      aoMap: coinPBR.aoMap,
      aoMapIntensity: 0.85,
      metalness: 0.92,
      envMapIntensity: 0.9,
    });
    const coinInstanced = new THREE.InstancedMesh(coinGeom, coinMat, MAX_COINS);
    coinInstanced.castShadow = !isSoftwareGl;
    coinInstanced.receiveShadow = true;
    coinInstanced.count = 0;
    coinInstanced.frustumCulled = false;
    scene.add(coinInstanced);

    const coinDummy = new THREE.Object3D();
    const updatePotCoins = (count: number) => {
      const visible = Math.max(0, Math.min(MAX_COINS, count));
      coinInstanced.count = visible;
      const dishX = -1.58;
      const dishZ = -0.94;
      for (let i = 0; i < visible; i++) {
        const stackIdx = i % 5;
        const level = Math.floor(i / 5);
        const angle = (stackIdx / 5) * Math.PI * 2 + 0.4;
        const r = stackIdx === 0 ? 0.0 : 0.145;
        const jitterX = Math.sin(i * 12.9898) * 0.01;
        const jitterZ = Math.cos(i * 78.233) * 0.01;
        coinDummy.position.set(
          dishX + Math.cos(angle) * r + jitterX,
          0.029 + level * 0.017,
          dishZ + Math.sin(angle) * r + jitterZ
        );
        coinDummy.rotation.set(0, (i * 1.1) % Math.PI, 0);
        coinDummy.updateMatrix();
        coinInstanced.setMatrixAt(i, coinDummy.matrix);
      }
      coinInstanced.instanceMatrix.needsUpdate = true;
    };

    // Build 3D Dreidel & Geometry-Driven Rigid Body Engine
    const dreidel = buildDreidelModelAndProfile(maxAnisotropy);
    scene.add(dreidel.group);
    const physics = new DreidelRigidBodyEngine(dreidel.profile);

    const syncDreidelTransform = () => {
      dreidel.group.position.copy(physics.position);
      dreidel.group.quaternion.copy(physics.orientation);
      shadowPlane.position.x = physics.position.x;
      shadowPlane.position.z = physics.position.z;
      const heightFactor = THREE.MathUtils.clamp(1 - physics.position.y * 0.45, 0.45, 1);
      shadowPlane.scale.setScalar(0.85 + (1 - heightFactor) * 0.5);
      shadowPlaneMat.opacity = 0.58 * heightFactor;
    };
    syncDreidelTransform();

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Battery-friendly render pacing: continuous only while spinning or camera damping
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let continuousActive = false;
    let lastTime = performance.now();
    let settledNotifiedTurnId: string | null = null;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function requestRender() {
      if (continuousActive) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        renderDirty = false;
        controls.update();
        renderer.render(scene, camera);
        const done = () => {
          renderBusy = false;
          if (renderDirty) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    function tick() {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      let keepLooping = false;

      if (!physics.isSettled) {
        keepLooping = true;
        const ev = physics.step(dt);
        syncDreidelTransform();

        if (ev.impactIntensity > 0) {
          audioRef.current.triggerWoodImpact(ev.impactIntensity, Math.random() - 0.5);
        }
        audioRef.current.updateFromPhysics({
          spinRate: ev.spinRate,
          tipSpeed: ev.tipSpeed,
          tiltAngle: ev.tiltAngle,
          isTipTouching: ev.isTipTouching,
          isSettled: ev.isSettled,
        });

        // Smoothly track dreidel wander without fighting user orbit
        controls.target.x = THREE.MathUtils.damp(controls.target.x, physics.position.x * 0.55, 4.5, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, physics.position.z * 0.55, 4.5, dt);

        if (ev.isSettled && ev.settledLetter && activeTurnIdRef.current) {
          audioRef.current.stopAll();
          if (settledNotifiedTurnId !== activeTurnIdRef.current) {
            settledNotifiedTurnId = activeTurnIdRef.current;
            onSpinSettledRef.current(activeTurnIdRef.current, ev.settledLetter);
          }
        }
      }

      controls.update();
      renderer.render(scene, camera);

      if (keepLooping) {
        if (isSoftwareGl) afterDraw(tick);
        else frameId = requestAnimationFrame(tick);
      } else {
        continuousActive = false;
      }
    }

    const startLoop = () => {
      if (continuousActive) return;
      continuousActive = true;
      lastTime = performance.now();
      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    };

    const onControlsChange = () => {
      if (!continuousActive) requestRender();
    };
    controls.addEventListener('change', onControlsChange);

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    };
    window.addEventListener('resize', onResize);

    sceneControllerRef.current = {
      launchSpin: (payload: SpinLaunchPayload) => {
        activeTurnIdRef.current = payload.turnId;
        settledNotifiedTurnId = null;
        physics.launch(payload);
        syncDreidelTransform();
        audioRef.current.startSpin();
        startLoop();
      },
      resetIdle: () => {
        activeTurnIdRef.current = null;
        settledNotifiedTurnId = null;
        physics.resetIdle();
        controls.target.set(0, 0.12, 0);
        syncDreidelTransform();
        audioRef.current.stopAll();
        requestRender();
      },
      updatePotCoins,
      setControlsEnabled: (enabled: boolean) => {
        controls.enabled = enabled;
      },
      requestRender,
    };

    // Initial frame
    updatePotCoins(potCount);
    requestRender();

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      controls.removeEventListener('change', onControlsChange);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      dreidel.dispose();
      tableGeom.dispose();
      tableMat.dispose();
      ringGeom.dispose();
      ringMat.dispose();
      shadowPlaneGeom.dispose();
      shadowPlaneMat.dispose();
      contactShadowTex.dispose();
      coinGeom.dispose();
      coinMat.dispose();
      extraGeoms.forEach((g) => g.dispose());
      extraMats.forEach((m) => m.dispose());
      extraTexs.forEach((t) => t.dispose());
      pbrSets.forEach((s) => s.dispose());
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
      sceneControllerRef.current = null;
    };
  }, []);

  // Sync pot coins whenever potCount updates
  useEffect(() => {
    sceneControllerRef.current?.updatePotCoins(potCount);
    sceneControllerRef.current?.requestRender();
  }, [potCount]);

  // Disable OrbitControls during active turn so horizontal swipes cleanly spin the dreidel
  useEffect(() => {
    sceneControllerRef.current?.setControlsEnabled(!canSpin);
  }, [canSpin]);

  // Launch deterministic physics when activeSpin changes
  useEffect(() => {
    if (activeSpin) {
      sceneControllerRef.current?.launchSpin(activeSpin);
    }
  }, [activeSpin]);

  // Reset dreidel upright between turns
  useEffect(() => {
    if (resetSignal > 0) {
      sceneControllerRef.current?.resetIdle();
    }
  }, [resetSignal]);

  // Horizontal Swipe Gesture Tracking
  const gestureRef = useRef<{
    pointerId: number | null;
    samples: { x: number; y: number; t: number }[];
    startX: number;
    startY: number;
  }>({ pointerId: null, samples: [], startX: 0, startY: 0 });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canSpinRef.current) return;
    audioRef.current.unlock();

    gestureRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      samples: [{ x: e.clientX, y: e.clientY, t: performance.now() }],
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSwipeFeedback({
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      currX: e.clientX,
      currY: e.clientY,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!canSpinRef.current || g.pointerId !== e.pointerId) return;

    const now = performance.now();
    g.samples.push({ x: e.clientX, y: e.clientY, t: now });
    // Keep last 100ms of samples for crisp flick velocity
    while (g.samples.length > 2 && now - g.samples[0].t > 100) {
      g.samples.shift();
    }
    setSwipeFeedback((prev) => (prev.active ? { ...prev, currX: e.clientX, currY: e.clientY } : prev));
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (g.pointerId !== e.pointerId) return;
    g.pointerId = null;

    setSwipeFeedback({ active: false, startX: 0, startY: 0, currX: 0, currY: 0 });
    if (!canSpinRef.current) return;

    const samples = g.samples;
    const totalDx = e.clientX - g.startX;
    const first = samples[0] ?? { x: g.startX, y: g.startY, t: performance.now() - 30 };
    const last = samples[samples.length - 1] ?? { x: e.clientX, y: e.clientY, t: performance.now() };
    const dtSec = Math.max(0.016, (last.t - first.t) / 1000);
    const vx = (last.x - first.x) / dtSec;
    const vy = (last.y - first.y) / dtSec;

    // Require intentional horizontal swipe
    if (Math.abs(totalDx) >= 26 || Math.abs(vx) >= 180) {
      const dir = Math.sign(vx || totalDx) || 1;
      const speedNorm = THREE.MathUtils.clamp((Math.abs(vx) - 120) / 1600, 0, 1);
      const spinSpeed = dir * (31 + speedNorm * 32);

      const launch: SpinLaunchPayload = {
        turnId: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        playerId: '', // filled by caller
        spinSpeed,
        tiltAngle: 0.035 + Math.min(0.065, Math.abs(vy) / 3800),
        tiltAzimuth: Math.random() * Math.PI * 2,
        linearVx: THREE.MathUtils.clamp(vx / 3500, -0.25, 0.25),
        linearVz: THREE.MathUtils.clamp(vy / 4200, -0.22, 0.22),
        seed: Math.floor(Math.random() * 0xffffffff) >>> 0,
      };
      onSwipeSpinRef.current(launch);
    }
  };

  return (
    <div
      className="relative w-full h-full select-none"
      style={{ touchAction: canSpin ? 'none' : 'pan-y' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
    >
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Subtle Horizontal Swipe Gesture Line */}
      {swipeFeedback.active && (
        <svg className="pointer-events-none fixed inset-0 z-20 w-full h-full">
          <defs>
            <linearGradient id="swipeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(217, 155, 38, 0.1)" />
              <stop offset="100%" stopColor="rgba(246, 206, 110, 0.9)" />
            </linearGradient>
          </defs>
          <line
            x1={swipeFeedback.startX}
            y1={swipeFeedback.startY}
            x2={swipeFeedback.currX}
            y2={swipeFeedback.startY + (swipeFeedback.currY - swipeFeedback.startY) * 0.22}
            stroke="url(#swipeGrad)"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <circle
            cx={swipeFeedback.currX}
            cy={swipeFeedback.startY + (swipeFeedback.currY - swipeFeedback.startY) * 0.22}
            r="9"
            fill="#F6CE6E"
            fillOpacity="0.85"
          />
        </svg>
      )}

      {webglLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#1A1410] p-6 text-center">
          <div className="max-w-sm rounded-2xl border border-[#F4E8D3]/15 bg-[#241B15] p-6">
            <h3 className="font-display text-xl font-semibold text-[#F7F1E5]">3D View Paused</h3>
            <p className="mt-2 text-sm text-[#D6C9B4]">
              Graphics context was suspended by your device. Tap below or reload to resume the tabletop.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
