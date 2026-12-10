/**
 * Lazy-loaded utility to export the live Three.js maquette (`SceneView.content`)
 * into a 1:1 binary glTF (.glb) + camera/bounds metadata JSON for offline Blender
 * Cycles VFX cutscene rendering.
 *
 * Key fidelity guarantees:
 * - Expands InstancedMesh instances with exact world transforms.
 * - Bakes `useWorldUv` world-space box-projected UVs directly into vertex UV attributes
 *   so roof tiles, plaster, stone quoins, sandstone base, and grass keep identical texel density in Blender.
 * - Converts MeshPhongMaterial (e.g. ez-tree leaves) to MeshStandardMaterial so GLTFExporter preserves alpha cutouts.
 * - Skips invisible pick colliders and wireframe LineSegments.
 */
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import type { GoldRevealBounds, GoldRevealSeed } from "./goldReveal.js";

export interface BlenderSceneMeta {
  camera: {
    position: [number, number, number];
    target: [number, number, number];
    fov: number;
    aspect: number;
    near: number;
    far: number;
  };
  sun: {
    position: [number, number, number];
    target: [number, number, number];
    intensity: number;
  };
  buildingBounds: GoldRevealBounds;
  seeds: GoldRevealSeed[];
  viewport: { width: number; height: number };
}

export interface BlenderSceneExport {
  glbBase64: string;
  byteLength: number;
  meta: BlenderSceneMeta;
}

function isExportableMaterial(mat: THREE.Material): boolean {
  if (!mat.visible) return false;
  const anyMat = mat as THREE.MeshBasicMaterial;
  if (anyMat.colorWrite === false) return false;
  if (anyMat.transparent && typeof anyMat.opacity === "number" && anyMat.opacity <= 0.01) return false;
  return true;
}

function cloneTextureUnitRepeat(tex: THREE.Texture | null | undefined): THREE.Texture | null {
  if (!tex) return null;
  const c = tex.clone();
  c.image = tex.image;
  c.repeat.set(1, 1);
  c.offset.set(0, 0);
  c.rotation = 0;
  c.needsUpdate = true;
  return c;
}

function bakeWorldUvs(
  geom: THREE.BufferGeometry,
  worldMat: THREE.Matrix4,
  repeat: THREE.Vector2,
  offset: THREE.Vector2,
): THREE.BufferGeometry {
  const g = geom.index ? geom.toNonIndexed() : geom.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  const pos = g.attributes.position as THREE.BufferAttribute;
  const norm = g.attributes.normal as THREE.BufferAttribute;
  const normalMat = new THREE.Matrix3().getNormalMatrix(worldMat);
  const wp = new THREE.Vector3();
  const wn = new THREE.Vector3();
  const uvs = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i++) {
    wp.fromBufferAttribute(pos, i).applyMatrix4(worldMat);
    wn.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
    const ax = Math.abs(wn.x);
    const ay = Math.abs(wn.y);
    const az = Math.abs(wn.z);
    let u = 0;
    let v = 0;
    if (ay > Math.max(ax, az)) {
      u = wp.x;
      v = wp.z;
    } else if (ax > az) {
      u = wp.z;
      v = wp.y;
    } else {
      u = wp.x;
      v = wp.y;
    }
    uvs[i * 2] = u * repeat.x + offset.x;
    uvs[i * 2 + 1] = v * repeat.y + offset.y;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  return g;
}

function convertMaterial(
  src: THREE.Material,
  cache: Map<THREE.Material, THREE.Material>,
  bakeWorld: boolean,
): THREE.Material {
  const existing = cache.get(src);
  if (existing) return existing;

  const std = src as THREE.MeshStandardMaterial;
  const phong = src as THREE.MeshPhongMaterial;
  const basic = src as THREE.MeshBasicMaterial;

  const out = new THREE.MeshStandardMaterial({
    name: src.name || undefined,
    color: std.color ? std.color.clone() : new THREE.Color(0xffffff),
    roughness: typeof std.roughness === "number" ? std.roughness : (src instanceof THREE.MeshPhongMaterial ? 0.72 : 0.85),
    metalness: typeof std.metalness === "number" ? std.metalness : 0.0,
    transparent: src.transparent,
    opacity: src.opacity,
    alphaTest: src.alphaTest,
    side: src.side,
  });

  const srcMap = std.map || phong.map || basic.map || null;
  if (srcMap) {
    out.map = bakeWorld ? cloneTextureUnitRepeat(srcMap) : srcMap;
  }
  const srcNormal = std.normalMap || phong.normalMap || null;
  if (srcNormal) {
    out.normalMap = bakeWorld ? cloneTextureUnitRepeat(srcNormal) : srcNormal;
    if (std.normalScale) out.normalScale.copy(std.normalScale);
  }
  if (std.emissive) {
    out.emissive.copy(std.emissive);
    out.emissiveIntensity = std.emissiveIntensity ?? 1;
  }

  cache.set(src, out);
  return out;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(""));
}

export async function exportSceneForBlender(
  contentRoot: THREE.Object3D,
  meta: BlenderSceneMeta,
): Promise<BlenderSceneExport> {
  contentRoot.updateMatrixWorld(true);
  const exportRoot = new THREE.Group();
  exportRoot.name = "ArchMaquetteRoot";

  const matCache = new Map<THREE.Material, THREE.Material>();
  const disposableGeos: THREE.BufferGeometry[] = [];
  const tempMat = new THREE.Matrix4();
  const instMat = new THREE.Matrix4();
  let meshIdx = 0;

  contentRoot.traverse((obj) => {
    if (!obj.visible) return;
    // Skip any object whose ancestor is invisible
    let p: THREE.Object3D | null = obj.parent;
    while (p && p !== contentRoot) {
      if (!p.visible) return;
      p = p.parent;
    }

    if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      const im = obj as THREE.InstancedMesh;
      const srcMat = Array.isArray(im.material) ? im.material[0] : im.material;
      if (!srcMat || !isExportableMaterial(srcMat)) return;
      const worldUv = Boolean(srcMat.userData?.worldUv);
      const repeat = ((srcMat as THREE.MeshStandardMaterial).map?.repeat ?? new THREE.Vector2(1, 1)).clone();
      const offset = ((srcMat as THREE.MeshStandardMaterial).map?.offset ?? new THREE.Vector2(0, 0)).clone();
      const outMat = convertMaterial(srcMat, matCache, worldUv);

      for (let i = 0; i < im.count; i++) {
        im.getMatrixAt(i, instMat);
        tempMat.multiplyMatrices(im.matrixWorld, instMat);
        const geo = worldUv
          ? bakeWorldUvs(im.geometry, tempMat, repeat, offset)
          : im.geometry.clone();
        geo.applyMatrix4(tempMat);
        disposableGeos.push(geo);
        const m = new THREE.Mesh(geo, outMat);
        m.name = `${obj.name || "inst"}_${meshIdx++}`;
        exportRoot.add(m);
      }
      return;
    }

    if ((obj as THREE.Mesh).isMesh && !(obj as THREE.LineSegments).isLineSegments) {
      const mesh = obj as THREE.Mesh;
      const srcMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (!srcMats.length || !srcMats.some((m) => m && isExportableMaterial(m))) return;

      const primaryMat = srcMats[0]!;
      const worldUv = Boolean(primaryMat.userData?.worldUv) && srcMats.length === 1;
      const repeat = ((primaryMat as THREE.MeshStandardMaterial).map?.repeat ?? new THREE.Vector2(1, 1)).clone();
      const offset = ((primaryMat as THREE.MeshStandardMaterial).map?.offset ?? new THREE.Vector2(0, 0)).clone();

      const geo = worldUv
        ? bakeWorldUvs(mesh.geometry, mesh.matrixWorld, repeat, offset)
        : mesh.geometry.clone();
      geo.applyMatrix4(mesh.matrixWorld);
      disposableGeos.push(geo);

      const outMat = srcMats.length === 1
        ? convertMaterial(primaryMat, matCache, worldUv)
        : srcMats.map((m) => convertMaterial(m, matCache, false));

      const cloned = new THREE.Mesh(geo, outMat);
      cloned.name = `${mesh.name || "mesh"}_${meshIdx++}`;
      // Tag trees/figures so Blender script knows not to treat foliage as solid fluid wall collider
      if (mesh.userData?.sharedTree) {
        cloned.name = `tree_${cloned.name}`;
      }
      exportRoot.add(cloned);
    }
  });

  const exporter = new GLTFExporter();
  const glb = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      exportRoot,
      (res) => {
        if (res instanceof ArrayBuffer) resolve(res);
        else reject(new Error("GLTFExporter did not return binary ArrayBuffer"));
      },
      (err) => reject(err),
      { binary: true, onlyVisible: true },
    );
  });

  // Clean up temporary geometries & converted materials
  for (const g of disposableGeos) g.dispose();
  for (const m of matCache.values()) m.dispose();

  return {
    glbBase64: arrayBufferToBase64(glb),
    byteLength: glb.byteLength,
    meta,
  };
}
