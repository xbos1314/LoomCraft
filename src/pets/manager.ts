import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveChatClawStateDir } from "../auth/accounts.js";

const ACTIONS = new Set(["idle", "thinking", "reading", "editing", "viewing-image", "command", "waiting-approval", "reviewing", "success", "failure", "interact", "drag-left", "drag-right"]);
const PET_ROOT = () => path.join(resolveChatClawStateDir(), "pets");
const COMMON_PET_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../assets/pets");

export interface PetSummary { id: string; display_name: string; cover_url: string; resource_version: number; updated_at: number; shared?: boolean; }
interface Frame { src: string; duration?: number; }
interface Manifest { schemaVersion: number; version?: number; id: string; displayName?: string; facing?: "front" | "left" | "right"; canvas: { width: number; height: number }; states: Record<string, { frames?: Frame[]; alias?: string; loop?: boolean; repeat?: number; next?: string }>; fallbacks?: Record<string, string>; }
interface LoadedPet { root: string; scope: "account" | "common"; ownerId: string; manifest: Manifest; resourceVersion: number; updatedAt: number; }
interface PublicAsset { filePath: string; contentType: string; relativePath: string; }

function safeId(value: string): boolean { return /^[a-z0-9-]{3,48}$/.test(value); }
function safeAccountId(value: string): boolean { return /^[a-zA-Z0-9_-]{1,128}$/.test(value); }
function safePath(value: string): boolean { return !!value && !value.startsWith("/") && !value.includes("\\") && !value.split("/").includes("..") && !value.includes("://"); }
function contentType(file: string): string { const ext = path.extname(file).toLowerCase(); return ext === ".png" ? "image/png" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "application/octet-stream"; }
function hasFrames(config: Manifest["states"][string] | undefined): boolean { return Array.isArray(config?.frames) && config.frames.length > 0; }
function insideRoot(root: string, filePath: string): boolean { const relative = path.relative(root, filePath); return !!relative && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative); }
function resolvesToFrames(manifest: Manifest, action: string, seen = new Set<string>()): boolean {
  if (seen.has(action)) return false;
  seen.add(action);
  const config = manifest.states[action];
  if (hasFrames(config)) return true;
  const target = String(config?.alias ?? manifest.fallbacks?.[action] ?? "");
  return !!target && ACTIONS.has(target) && target !== action && resolvesToFrames(manifest, target, seen);
}
function dimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) && buffer.length >= 24) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  if (buffer.length >= 10 && (buffer.subarray(0, 6).toString("ascii") === "GIF89a" || buffer.subarray(0, 6).toString("ascii") === "GIF87a")) return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  if (buffer.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))) { for (let i = 2; i + 9 < buffer.length; i += 1) { if (buffer[i] !== 0xff) continue; const marker = buffer[i + 1]; const length = buffer.readUInt16BE(i + 2); if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }; i += Math.max(1, length - 1); } }
  if (buffer.length >= 30 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    const chunk = buffer.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X") return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
    if (chunk === "VP8L" && buffer[20] === 0x2f) { const bits = buffer.readUInt32LE(21); return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }; }
    if (chunk === "VP8 " && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  return null;
}
async function readManifest(packageDir: string): Promise<Manifest> {
  const raw = JSON.parse(await fsp.readFile(path.join(packageDir, "manifest.json"), "utf8")) as Manifest;
  const version = raw.version === undefined ? 1 : Number(raw.version);
  if (raw.schemaVersion !== 1 || !safeId(String(raw.id)) || raw.canvas?.width !== 192 || raw.canvas?.height !== 208 || !raw.states || typeof raw.states !== "object" || (raw.facing !== undefined && !["front", "left", "right"].includes(raw.facing))) throw new Error("宠物 manifest 无效");
  if (!Number.isInteger(version) || version < 1) throw new Error("宠物版本无效");
  raw.version = version;
  if (!raw.states.idle?.frames?.length) throw new Error("宠物必须包含 idle 帧");
  for (const [action, config] of Object.entries(raw.states)) {
    const alias = String(config?.alias ?? "");
    if (!ACTIONS.has(action) || (hasFrames(config) === !!alias) || (alias && (!ACTIONS.has(alias) || alias === action)) || (config?.repeat !== undefined && (!Number.isInteger(config.repeat) || config.repeat < 1))) throw new Error("宠物动作无效");
    for (const frame of config?.frames ?? []) if (!safePath(String(frame?.src ?? "")) || (frame.duration !== undefined && (!Number.isInteger(frame.duration) || frame.duration <= 0))) throw new Error("宠物帧路径无效");
  }
  for (const [action, target] of Object.entries(raw.fallbacks ?? {})) if (!ACTIONS.has(action) || action === target || !ACTIONS.has(String(target))) throw new Error("宠物动作回退无效");
  for (const action of Object.keys(raw.states)) if (!resolvesToFrames(raw, action)) throw new Error("宠物动作映射无效");
  for (const action of Object.keys(raw.fallbacks ?? {})) if (!resolvesToFrames(raw, action)) throw new Error("宠物动作回退无效");
  return raw;
}
async function validateFrames(root: string, manifest: Manifest): Promise<void> {
  for (const frame of Object.values(manifest.states).flatMap((state) => state.frames ?? [])) {
    const source = await fsp.realpath(path.join(root, frame.src));
    if (!insideRoot(root, source)) throw new Error("宠物帧路径无效");
    const size = dimensions(await fsp.readFile(source));
    if (!size || size.width !== 192 || size.height !== 208) throw new Error("宠物帧必须为 192×208");
  }
}
async function accountRoot(accountId: string): Promise<string | null> {
  if (!safeAccountId(accountId)) return null;
  try { return await fsp.realpath(path.join(PET_ROOT(), accountId)); } catch { return null; }
}
async function commonRoot(): Promise<string | null> {
  try { return await fsp.realpath(COMMON_PET_ROOT); } catch { return null; }
}
async function loadPetFromRoot(root: string | null, scope: LoadedPet["scope"], ownerId: string, petId: string, validate = true): Promise<LoadedPet | null> {
  if (!root || !safeId(petId)) return null;
  if (scope === "account" && !safeAccountId(ownerId)) return null;
  if (!root) return null;
  try {
    const petRoot = await fsp.realpath(path.join(root, petId));
    if (!insideRoot(root, petRoot)) return null;
    const manifest = await readManifest(petRoot);
    if (manifest.id !== petId) return null;
    if (validate) await validateFrames(petRoot, manifest);
    const stat = await fsp.stat(path.join(petRoot, "manifest.json"));
    return { root: petRoot, scope, ownerId, manifest, resourceVersion: manifest.version || 1, updatedAt: Math.floor(stat.mtimeMs) };
  } catch { return null; }
}
async function loadAccountPet(accountId: string, petId: string, validate = true): Promise<LoadedPet | null> {
  if (!safeAccountId(accountId)) return null;
  return loadPetFromRoot(await accountRoot(accountId), "account", accountId, petId, validate);
}
async function loadCommonPet(petId: string, validate = true): Promise<LoadedPet | null> {
  return loadPetFromRoot(await commonRoot(), "common", "common", petId, validate);
}
async function loadVisiblePet(accountId: string, petId: string, validate = true): Promise<LoadedPet | null> {
  return await loadAccountPet(accountId, petId, validate) || await loadCommonPet(petId, validate);
}
function assetRef(pet: LoadedPet, relativePath: string): string { return Buffer.from(JSON.stringify([pet.scope, pet.ownerId, pet.manifest.id, relativePath, pet.resourceVersion])).toString("base64url"); }
function parseAssetRef(value: string): { scope: LoadedPet["scope"]; ownerId: string; petId: string; relativePath: string; version: number } | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed)) return null;
    if (parsed.length === 4) {
      const [accountId, petId, relativePath, version] = parsed;
      return safeAccountId(String(accountId)) && safeId(String(petId)) && safePath(String(relativePath)) && Number.isInteger(Number(version)) && Number(version) > 0 ? { scope: "account", ownerId: String(accountId), petId: String(petId), relativePath: String(relativePath), version: Number(version) } : null;
    }
    const [scope, ownerId, petId, relativePath, version] = parsed;
    const normalizedScope = scope === "common" ? "common" : scope === "account" ? "account" : "";
    const validOwner = normalizedScope === "common" ? ownerId === "common" : safeAccountId(String(ownerId));
    return normalizedScope && validOwner && safeId(String(petId)) && safePath(String(relativePath)) && Number.isInteger(Number(version)) && Number(version) > 0 ? { scope: normalizedScope, ownerId: String(ownerId), petId: String(petId), relativePath: String(relativePath), version: Number(version) } : null;
  } catch { return null; }
}
function summary(pet: LoadedPet): PetSummary {
  const cover = pet.manifest.states.idle.frames?.[0];
  if (!cover) throw new Error("宠物必须包含 idle 帧");
  return { id: pet.manifest.id, display_name: pet.manifest.displayName || pet.manifest.id, cover_url: `/pets/assets/${assetRef(pet, cover.src)}`, resource_version: pet.resourceVersion, updated_at: pet.updatedAt, shared: pet.scope === "common" || undefined };
}
function selectionPath(accountId: string): string { return path.join(PET_ROOT(), accountId, "selection.json"); }

export async function registerPetPackage(accountId: string, packageDir: string): Promise<PetSummary> {
  if (!safeAccountId(accountId)) throw new Error("账号无效");
  const sourceRoot = await fsp.realpath(packageDir); const manifest = await readManifest(sourceRoot); await validateFrames(sourceRoot, manifest);
  const target = path.join(PET_ROOT(), accountId, manifest.id); const staging = `${target}.staging-${randomUUID()}`;
  await fsp.mkdir(staging, { recursive: true }); await fsp.cp(sourceRoot, staging, { recursive: true });
  await fsp.rm(target, { recursive: true, force: true }); await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.rename(staging, target);
  const registered = await loadAccountPet(accountId, manifest.id);
  if (!registered) throw new Error("宠物资源不可用");
  return summary(registered);
}
export async function listPets(accountId: string): Promise<PetSummary[]> {
  const seen = new Set<string>();
  const pets: PetSummary[] = [];
  const scan = async (root: string | null, scope: LoadedPet["scope"], ownerId: string) => {
    if (!root) return;
    const entries = await fsp.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !safeId(entry.name) || seen.has(entry.name)) continue;
      const pet = await loadPetFromRoot(root, scope, ownerId, entry.name);
      if (pet) {
        seen.add(entry.name);
        pets.push(summary(pet));
      }
    }
  };
  await scan(await accountRoot(accountId), "account", accountId);
  await scan(await commonRoot(), "common", "common");
  return pets.sort((left, right) => {
    if (!!left.shared !== !!right.shared) return left.shared ? 1 : -1;
    return right.updated_at - left.updated_at;
  });
}
export async function getSelectedPet(accountId: string): Promise<string | null> {
  try {
    const selected = JSON.parse(await fsp.readFile(selectionPath(accountId), "utf8"))?.pet_id;
    return typeof selected === "string" && await loadVisiblePet(accountId, selected) ? selected : null;
  } catch { return null; }
}
export async function selectPet(accountId: string, petId: string | null): Promise<void> {
  if (petId && !await loadVisiblePet(accountId, petId)) throw new Error("宠物不存在");
  await fsp.mkdir(path.join(PET_ROOT(), accountId), { recursive: true });
  const target = selectionPath(accountId); const staging = `${target}.staging-${randomUUID()}`;
  await fsp.writeFile(staging, JSON.stringify({ pet_id: petId })); await fsp.rename(staging, target);
}
export async function getPetManifest(accountId: string, petId: string): Promise<Manifest & { resource_version: number }> {
  const pet = await loadVisiblePet(accountId, petId);
  if (!pet) throw new Error("宠物不存在");
  const manifest = JSON.parse(JSON.stringify(pet.manifest)) as Manifest;
  for (const state of Object.values(manifest.states)) for (const frame of state.frames ?? []) frame.src = `/pets/assets/${assetRef(pet, frame.src)}`;
  return Object.assign(manifest, { resource_version: pet.resourceVersion });
}
export async function getPublicAsset(assetId: string): Promise<PublicAsset | null> {
  const ref = parseAssetRef(assetId);
  if (!ref) return null;
  const pet = ref.scope === "common" ? await loadCommonPet(ref.petId, false) : await loadAccountPet(ref.ownerId, ref.petId, false);
  if (!pet || pet.resourceVersion !== ref.version || !Object.values(pet.manifest.states).flatMap((state) => state.frames ?? []).some((frame) => frame.src === ref.relativePath)) return null;
  try {
    const filePath = await fsp.realpath(path.join(pet.root, ref.relativePath));
    if (!insideRoot(pet.root, filePath)) return null;
    const size = dimensions(await fsp.readFile(filePath));
    return size?.width === 192 && size.height === 208 ? { filePath, contentType: contentType(ref.relativePath), relativePath: ref.relativePath } : null;
  } catch { return null; }
}
