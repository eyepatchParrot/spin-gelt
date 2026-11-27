import * as THREE from 'three';

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
  metalnessMap?: THREE.CanvasTexture;
  dispose: () => void;
}

function hash2(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileableNoise2D(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2(ix, iy, period, seed);
  const b = hash2(ix + 1, iy, period, seed);
  const c = hash2(ix, iy + 1, period, seed);
  const d = hash2(ix + 1, iy + 1, period, seed);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbmTileable(u: number, v: number, baseFreq: number, seed: number): number {
  let sum = 0;
  let amp = 0.58;
  let freq = baseFreq;
  for (let o = 0; o < 3; o++) {
    sum += amp * tileableNoise2D(u * freq, v * freq, freq, seed + o * 31);
    freq *= 2;
    amp *= 0.45;
  }
  return sum;
}

/**
 * Converts a scalar heightfield [0..1] into a tangent-space RGB normalMap
 * using a 3x3 Sobel operator, plus a local-cavity AO map.
 */
function buildNormalAndAoFromHeight(
  height: Float32Array,
  size: number,
  strength: number,
  aoStrength: number,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1
): { normalMap: THREE.CanvasTexture; aoMap: THREE.CanvasTexture } {
  const normalCanvas = document.createElement('canvas');
  const aoCanvas = document.createElement('canvas');
  normalCanvas.width = aoCanvas.width = size;
  normalCanvas.height = aoCanvas.height = size;

  const nctx = normalCanvas.getContext('2d')!;
  const actx = aoCanvas.getContext('2d')!;
  const nImg = nctx.createImageData(size, size);
  const aImg = actx.createImageData(size, size);

  const at = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = at(x - 1, y - 1);
      const t = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const l = at(x - 1, y);
      const c = at(x, y);
      const r = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const b = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const dx = tr + 2 * r + br - (tl + 2 * l + bl);
      const dy = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      nImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      // Local concavity + depth drives ambient occlusion
      const avgNeighbor = (tl + t + tr + l + r + bl + b + br) * 0.125;
      const cavity = Math.max(0, avgNeighbor - c);
      const depthDark = Math.max(0, 0.52 - c) * 0.55;
      const ao = THREE.MathUtils.clamp(1.0 - (cavity * 3.8 + depthDark) * aoStrength, 0.28, 1.0);
      const aov = Math.round(ao * 255);
      aImg.data[idx] = aov;
      aImg.data[idx + 1] = aov;
      aImg.data[idx + 2] = aov;
      aImg.data[idx + 3] = 255;
    }
  }

  nctx.putImageData(nImg, 0, 0);
  actx.putImageData(aImg, 0, 0);

  const normalMap = new THREE.CanvasTexture(normalCanvas);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(repeatX, repeatY);
  normalMap.anisotropy = maxAnisotropy;

  const aoMap = new THREE.CanvasTexture(aoCanvas);
  aoMap.wrapS = aoMap.wrapT = THREE.RepeatWrapping;
  aoMap.repeat.set(repeatX, repeatY);
  aoMap.anisotropy = maxAnisotropy;
  aoMap.channel = 0;

  return { normalMap, aoMap };
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Calm, fine-grained hand-rubbed walnut/mahogany for the dreidel and bowl (low-contrast, elegant, zero zebra stripes).
 */
export function createCalmDreidelWoodPBR(maxAnisotropy: number): PBRTextureSet {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  colorCanvas.width = roughCanvas.width = size;
  colorCanvas.height = roughCanvas.height = size;
  const cctx = colorCanvas.getContext('2d')!;
  const rctx = roughCanvas.getContext('2d')!;

  const cImg = cctx.createImageData(size, size);
  const rImg = rctx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const idx = p * 4;

      // Very gentle, straight-to-ribbon mahogany/walnut grain (2.2 soft bands, mild warp)
      const gentleWarp = fbmTileable(u, v * 0.5, 2, 17) * 0.28;
      const broadTone = fbmTileable(u * 0.5, v * 0.5, 2, 71);
      const band = 0.5 + 0.5 * Math.sin((u * 2.4 + gentleWarp) * Math.PI * 2);
      const grain = Math.pow(band, 1.35) * 0.65 + broadTone * 0.35;

      // Fine vertical vessel micro-pores (delicate, sparse)
      const poreNoise = tileableNoise2D(u * 72, v * 14, 72, 131);
      const pore = poreNoise > 0.88 ? (poreNoise - 0.88) / 0.12 : 0;

      // Subtle silky fiber micro-streaks
      const micro = tileableNoise2D(u * 48, v * 8, 48, 43) - 0.5;

      // Calm walnut-mahogany palette (#693722 -> #4c2515, smooth low contrast)
      const r = 104 - grain * 24 + micro * 7 - pore * 22;
      const g = 55 - grain * 14 + micro * 4 - pore * 13;
      const b = 34 - grain * 9 + micro * 3 - pore * 8;

      cImg.data[idx] = THREE.MathUtils.clamp(r, 20, 140);
      cImg.data[idx + 1] = THREE.MathUtils.clamp(g, 10, 82);
      cImg.data[idx + 2] = THREE.MathUtils.clamp(b, 6, 54);
      cImg.data[idx + 3] = 255;

      // Heightfield: subtle smooth fiber undulation + crisp recessed pores
      height[p] = THREE.MathUtils.clamp(0.68 - grain * 0.08 + micro * 0.04 - pore * 0.42, 0, 1);

      // Roughness: smooth satin oil (0.42..0.54) on wood fibers, matte (0.80) inside pores
      const rv = THREE.MathUtils.clamp(112 + grain * 24 + micro * 10 + pore * 82, 95, 215);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }

  cctx.putImageData(cImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  const map = finalizeTexture(colorCanvas, true, maxAnisotropy);
  const roughnessMap = finalizeTexture(roughCanvas, false, maxAnisotropy);
  const { normalMap, aoMap } = buildNormalAndAoFromHeight(height, size, 1.85, 0.95, maxAnisotropy);

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Calm, wide-plank dining table mahogany with subtle chamfered plank seams, gentle long grain,
 * full normalMap + roughnessMap + aoMap (1x1 non-tiling across tabletop so zero repetition).
 */
export function createTabletopWoodPBR(maxAnisotropy: number): PBRTextureSet {
  const size = 1024;
  const colorCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  colorCanvas.width = roughCanvas.width = size;
  colorCanvas.height = roughCanvas.height = size;
  const cctx = colorCanvas.getContext('2d')!;
  const rctx = roughCanvas.getContext('2d')!;

  const cImg = cctx.createImageData(size, size);
  const rImg = rctx.createImageData(size, size);
  const height = new Float32Array(size * size);

  const plankCount = 5;
  const plankH = size / plankCount;

  for (let y = 0; y < size; y++) {
    const plankIdx = Math.floor(y / plankH);
    const localY = y - plankIdx * plankH;
    const edgeDist = Math.min(localY, plankH - 1 - localY);
    const plankSeed = plankIdx * 47;
    const plankTone = ((plankIdx * 17) % 11) - 5;
    const v = y / size;

    // Subtle 4px V-groove chamfer at each plank seam
    const bevelProfile = edgeDist < 4 ? edgeDist / 4 : 1.0;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const idx = p * 4;

      // Calm horizontal plank grain with gentle long-wave cathedral contour
      const warp = fbmTileable(u * 0.8 + plankIdx * 0.31, v * 1.1, 2, 19 + plankSeed) * 0.25;
      const broadTone = fbmTileable(u + plankIdx * 0.23, v, 2, 83 + plankSeed);
      const ribbon = 0.5 + 0.5 * Math.sin((v * 5.5 + warp * 1.4 + plankIdx * 0.4) * Math.PI * 2);
      const grain = Math.pow(ribbon, 1.3) * 0.55 + broadTone * 0.45;

      // Delicate fine open grain pores along horizontal axis
      const poreNoise = tileableNoise2D(u * 18, v * 96, 96, 151 + plankSeed);
      const pore = poreNoise > 0.885 ? (poreNoise - 0.885) / 0.115 : 0;

      const micro = tileableNoise2D(u * 12, v * 64, 64, 59 + plankSeed) - 0.5;

      // Deep, quiet satin mahogany/walnut (#5c2d1b -> #432013)
      const seamDark = 0.45 + 0.55 * bevelProfile;
      const r = (92 - grain * 20 + plankTone + micro * 5 - pore * 16) * seamDark;
      const g = (45 - grain * 11 + plankTone * 0.5 + micro * 3 - pore * 9) * seamDark;
      const b = (28 - grain * 7 + plankTone * 0.35 + micro * 2 - pore * 6) * seamDark;

      cImg.data[idx] = THREE.MathUtils.clamp(r, 12, 128);
      cImg.data[idx + 1] = THREE.MathUtils.clamp(g, 6, 68);
      cImg.data[idx + 2] = THREE.MathUtils.clamp(b, 4, 44);
      cImg.data[idx + 3] = 255;

      // Smooth heightfield with chamfered plank V-grooves & delicate recessed pores
      const baseH = 0.72 - grain * 0.06 + micro * 0.03 - pore * 0.32;
      height[p] = THREE.MathUtils.clamp(baseH * (0.28 + 0.72 * bevelProfile), 0, 1);

      // Hand-rubbed satin table (0.48..0.62) on wood, matte (0.85) in seams & pores
      const rv = THREE.MathUtils.clamp(
        126 + grain * 22 + pore * 65 + (1 - bevelProfile) * 90,
        112,
        232
      );
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }

  cctx.putImageData(cImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  const map = finalizeTexture(colorCanvas, true, maxAnisotropy);
  const roughnessMap = finalizeTexture(roughCanvas, false, maxAnisotropy);
  const { normalMap, aoMap } = buildNormalAndAoFromHeight(height, size, 2.2, 1.0, maxAnisotropy);

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Brushed / lathe-turned antique brass PBR maps.
 */
export function createBrushedBrassPBR(maxAnisotropy: number): Omit<PBRTextureSet, 'map'> {
  const size = 256;
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d')!;
  const rImg = rctx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const latheLine = hash2(y, 7, 256, 37) - 0.5;
    const band = Math.sin((y / size) * Math.PI * 16) * 0.15;
    for (let x = 0; x < size; x++) {
      const p = y * size + x;
      const idx = p * 4;
      const streak = (tileableNoise2D((x / size) * 4, (y / size) * 48, 48, 91) - 0.5) * 0.25;
      height[p] = THREE.MathUtils.clamp(0.55 + latheLine * 0.22 + band * 0.08 + streak * 0.14, 0, 1);

      const rv = THREE.MathUtils.clamp(78 + latheLine * 24 + streak * 18, 54, 118);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }
  rctx.putImageData(rImg, 0, 0);

  const roughnessMap = finalizeTexture(roughCanvas, false, maxAnisotropy);
  const { normalMap, aoMap } = buildNormalAndAoFromHeight(height, size, 1.4, 0.65, maxAnisotropy);

  return {
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Heavy woven oatmeal-flax linen runner PBR maps.
 */
export function createLinenPBR(maxAnisotropy: number): PBRTextureSet {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  colorCanvas.width = roughCanvas.width = size;
  colorCanvas.height = roughCanvas.height = size;
  const cctx = colorCanvas.getContext('2d')!;
  const rctx = roughCanvas.getContext('2d')!;
  const cImg = cctx.createImageData(size, size);
  const rImg = rctx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = y * size + x;
      const idx = p * 4;
      const cellX = Math.floor(x / 4);
      const cellY = Math.floor(y / 4);
      const warpPhase = Math.sin(((x % 4) / 4) * Math.PI);
      const weftPhase = Math.sin(((y % 4) / 4) * Math.PI);
      const isWarpOver = (cellX + cellY) % 2 === 0;
      const threadH = isWarpOver ? warpPhase * (0.65 + 0.35 * weftPhase) : weftPhase * (0.65 + 0.35 * warpPhase);
      const slub = (tileableNoise2D(x * 0.06, y * 0.06, 24, 33) - 0.5) * 0.14;

      height[p] = THREE.MathUtils.clamp(0.25 + threadH * 0.65 + slub, 0, 1);

      const tone = 166 + threadH * 30 + slub * 45;
      cImg.data[idx] = THREE.MathUtils.clamp(tone * 1.06, 110, 218);
      cImg.data[idx + 1] = THREE.MathUtils.clamp(tone * 0.96, 100, 200);
      cImg.data[idx + 2] = THREE.MathUtils.clamp(tone * 0.81, 82, 174);
      cImg.data[idx + 3] = 255;

      const rv = THREE.MathUtils.clamp(238 - threadH * 18, 208, 248);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }
  cctx.putImageData(cImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  const map = finalizeTexture(colorCanvas, true, maxAnisotropy, 9, 2.5);
  const roughnessMap = finalizeTexture(roughCanvas, false, maxAnisotropy, 9, 2.5);
  const { normalMap, aoMap } = buildNormalAndAoFromHeight(height, size, 2.4, 1.0, maxAnisotropy, 9, 2.5);

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Embossed gold-foil chocolate gelt coin PBR maps (true heightfield -> Sobel normal + AO + roughness).
 */
export function createGeltCoinPBR(maxAnisotropy: number): PBRTextureSet {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  const hCanvas = document.createElement('canvas');
  colorCanvas.width = roughCanvas.width = hCanvas.width = size;
  colorCanvas.height = roughCanvas.height = hCanvas.height = size;

  const cctx = colorCanvas.getContext('2d')!;
  const rctx = roughCanvas.getContext('2d')!;
  const hctx = hCanvas.getContext('2d')!;

  const cx = size / 2;
  const cy = size / 2;

  cctx.fillStyle = '#c89234';
  cctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#6c6c6c';
  rctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#707070';
  hctx.fillRect(0, 0, size, size);

  // Subtle foil sheen variation
  for (let i = 0; i < 240; i++) {
    const x = hash2(i, 1, 512, 13) * size;
    const y = hash2(i, 2, 512, 29) * size;
    const len = 8 + (i % 16);
    const ang = hash2(i, 3, 512, 47) * Math.PI * 2;
    cctx.strokeStyle = i % 2 === 0 ? 'rgba(244,210,120,0.12)' : 'rgba(130,84,18,0.12)';
    cctx.lineWidth = 1;
    cctx.beginPath();
    cctx.moveTo(x, y);
    cctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    cctx.stroke();

    hctx.strokeStyle = i % 2 === 0 ? 'rgba(138,138,138,0.22)' : 'rgba(96,96,96,0.22)';
    hctx.beginPath();
    hctx.moveTo(x, y);
    hctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    hctx.stroke();
  }

  const drawCoinRelief = (ctx: CanvasRenderingContext2D, stroke: string, blurPx = 0) => {
    ctx.save();
    if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 3.5;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.lineWidth = 5;
    for (let rot = 0; rot < 2; rot++) {
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + rot * (Math.PI / 3) - Math.PI / 2;
        const px = cx + Math.cos(a) * size * 0.23;
        const py = cy + Math.sin(a) * size * 0.23;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  };

  drawCoinRelief(cctx, '#e2b658');
  drawCoinRelief(rctx, '#484848');
  // Softly blurred height strokes give smooth beveled metallic relief in the Sobel normalMap
  drawCoinRelief(hctx, '#dadada', 1.4);

  const hData = hctx.getImageData(0, 0, size, size).data;
  const height = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    height[i] = hData[i * 4] / 255;
  }

  const map = finalizeTexture(colorCanvas, true, maxAnisotropy);
  const roughnessMap = finalizeTexture(roughCanvas, false, maxAnisotropy);
  const { normalMap, aoMap } = buildNormalAndAoFromHeight(height, size, 2.6, 0.9, maxAnisotropy);

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Carved dark ebonized wood & beveled burnished gold-leaf Hebrew plaque PBR maps.
 */
export function createHebrewPlaquePBR(hebrewChar: string, maxAnisotropy: number): PBRTextureSet {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  const metalCanvas = document.createElement('canvas');
  const hCanvas = document.createElement('canvas');

  colorCanvas.width = roughCanvas.width = metalCanvas.width = hCanvas.width = size;
  colorCanvas.height = roughCanvas.height = metalCanvas.height = hCanvas.height = size;

  const cctx = colorCanvas.getContext('2d')!;
  const rctx = roughCanvas.getContext('2d')!;
  const mctx = metalCanvas.getContext('2d')!;
  const hctx = hCanvas.getContext('2d')!;

  // Matte dark ebonized wood background
  cctx.fillStyle = '#22140e';
  cctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#c4c4c4';
  rctx.fillRect(0, 0, size, size);
  mctx.fillStyle = '#080808';
  mctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#787878';
  hctx.fillRect(0, 0, size, size);

  // Subtle calm vertical grain in ebonized wood
  for (let x = 0; x < size; x += 2) {
    const n = tileableNoise2D(x * 0.04, 1.2, 64, 71) - 0.5;
    const tone = Math.round(n * 12);
    cctx.fillStyle = `rgb(${34 + tone},${20 + Math.round(tone * 0.6)},${14 + Math.round(tone * 0.4)})`;
    cctx.fillRect(x, 0, 2, size);
    const hv = 118 + tone;
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, 0, 2, size);
  }

  // Thin recessed inlay groove & raised brass frame
  const drawFrame = (ctx: CanvasRenderingContext2D, stroke: string, width: number, blur = 0) => {
    ctx.save();
    if (blur > 0) ctx.filter = `blur(${blur}px)`;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.strokeRect(28, 28, size - 56, size - 56);
    ctx.restore();
  };
  drawFrame(hctx, '#383838', 14, 1.5);
  drawFrame(hctx, '#c6c6c6', 7, 1.2);
  drawFrame(cctx, '#b9862d', 8);
  drawFrame(rctx, '#565656', 8);
  drawFrame(mctx, '#dcdcdc', 8);

  const drawGlyph = (
    ctx: CanvasRenderingContext2D,
    fill: string | CanvasGradient,
    ox = 0,
    oy = 0,
    blur = 0
  ) => {
    ctx.save();
    if (blur > 0) ctx.filter = `blur(${blur}px)`;
    ctx.translate(size / 2 + ox, size / 2 + 16 + oy);
    ctx.font = 'bold 302px "Times New Roman", "Frank Ruhl Libre", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = fill;
    ctx.fillText(hebrewChar, 0, 0);
    ctx.restore();
  };

  // Carved recess trough around glyph for crisp ambient occlusion & beveled normal edge
  drawGlyph(hctx, '#282828', 0, 0, 5.5);
  drawGlyph(cctx, 'rgba(8, 4, 2, 0.8)', 4, 6);

  const goldGrad = cctx.createLinearGradient(90, 90, size - 90, size - 90);
  goldGrad.addColorStop(0, '#ead07f');
  goldGrad.addColorStop(0.5, '#cb9631');
  goldGrad.addColorStop(1, '#9d6b18');
  drawGlyph(cctx, goldGrad);
  drawGlyph(hctx, '#e2e2e2', 0, 0, 1.8);
  drawGlyph(rctx, '#464646');
  drawGlyph(mctx, '#e2e2e2');

  const hData = hctx.getImageData(0, 0, size, size).data;
  const height = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    height[i] = hData[i * 4] / 255;
  }

  const map = finalizeTexture(colorCanvas, true, maxAnisotropy);
  const roughnessMap = finalizeTexture(roughCanvas, false, maxAnisotropy);
  const metalnessMap = finalizeTexture(metalCanvas, false, maxAnisotropy);
  const { normalMap, aoMap } = buildNormalAndAoFromHeight(height, size, 2.8, 1.0, maxAnisotropy);

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    metalnessMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
      metalnessMap.dispose();
    },
  };
}
