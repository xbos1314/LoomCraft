import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import fs from "node:fs";
import path from "node:path";
import { resolveChatClawStateDir } from "../auth/accounts.js";

export interface PetRow { id: string; accountId: string; displayName: string; manifestJson: string; coverAssetId: string; resourceVersion: number; createdAt: number; updatedAt: number; }
export interface PetAssetRow { assetId: string; accountId: string; petId: string; relativePath: string; filePath: string; contentType: string; }

let db: SqlJsDatabase | null = null;
function dbPath(): string { return path.join(resolveChatClawStateDir(), "pets.db"); }
function save(): void { if (db) fs.writeFileSync(dbPath(), Buffer.from(db.export())); }
async function database(): Promise<SqlJsDatabase> {
  if (db) return db;
  const SQL = await initSqlJs();
  fs.mkdirSync(resolveChatClawStateDir(), { recursive: true });
  db = fs.existsSync(dbPath()) ? new SQL.Database(fs.readFileSync(dbPath())) : new SQL.Database();
  db.run("CREATE TABLE IF NOT EXISTS pets (id TEXT NOT NULL, account_id TEXT NOT NULL, display_name TEXT NOT NULL, manifest_json TEXT NOT NULL, cover_asset_id TEXT NOT NULL, resource_version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (account_id, id))");
  db.run("CREATE TABLE IF NOT EXISTS pet_assets (asset_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, pet_id TEXT NOT NULL, relative_path TEXT NOT NULL, file_path TEXT NOT NULL, content_type TEXT NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS pet_preferences (account_id TEXT PRIMARY KEY, selected_pet_id TEXT, updated_at INTEGER NOT NULL)");
  db.run("CREATE INDEX IF NOT EXISTS idx_pet_assets_pet ON pet_assets(account_id, pet_id)");
  return db;
}
function petFrom(row: any[]): PetRow { return { id: String(row[0]), accountId: String(row[1]), displayName: String(row[2]), manifestJson: String(row[3]), coverAssetId: String(row[4]), resourceVersion: Number(row[5]), createdAt: Number(row[6]), updatedAt: Number(row[7]) }; }
function assetFrom(row: any[]): PetAssetRow { return { assetId: String(row[0]), accountId: String(row[1]), petId: String(row[2]), relativePath: String(row[3]), filePath: String(row[4]), contentType: String(row[5]) }; }

export async function getPet(accountId: string, id: string): Promise<PetRow | null> { const d = await database(); const r = d.exec("SELECT id,account_id,display_name,manifest_json,cover_asset_id,resource_version,created_at,updated_at FROM pets WHERE account_id=? AND id=?", [accountId, id]); return r[0]?.values[0] ? petFrom(r[0].values[0]) : null; }
export async function listPets(accountId: string): Promise<PetRow[]> { const d = await database(); const r = d.exec("SELECT id,account_id,display_name,manifest_json,cover_asset_id,resource_version,created_at,updated_at FROM pets WHERE account_id=? ORDER BY updated_at DESC", [accountId]); return r[0]?.values.map(petFrom) ?? []; }
export async function replacePet(row: PetRow, assets: PetAssetRow[]): Promise<void> { const d = await database(); d.run("DELETE FROM pet_assets WHERE account_id=? AND pet_id=?", [row.accountId, row.id]); d.run("INSERT OR REPLACE INTO pets (id,account_id,display_name,manifest_json,cover_asset_id,resource_version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)", [row.id,row.accountId,row.displayName,row.manifestJson,row.coverAssetId,row.resourceVersion,row.createdAt,row.updatedAt]); for (const asset of assets) d.run("INSERT INTO pet_assets (asset_id,account_id,pet_id,relative_path,file_path,content_type) VALUES (?,?,?,?,?,?)", [asset.assetId,asset.accountId,asset.petId,asset.relativePath,asset.filePath,asset.contentType]); save(); }
export async function getAssets(accountId: string, petId: string): Promise<PetAssetRow[]> { const d = await database(); const r = d.exec("SELECT asset_id,account_id,pet_id,relative_path,file_path,content_type FROM pet_assets WHERE account_id=? AND pet_id=?", [accountId, petId]); return r[0]?.values.map(assetFrom) ?? []; }
export async function getPublicAsset(assetId: string): Promise<PetAssetRow | null> { const d = await database(); const r = d.exec("SELECT asset_id,account_id,pet_id,relative_path,file_path,content_type FROM pet_assets WHERE asset_id=?", [assetId]); return r[0]?.values[0] ? assetFrom(r[0].values[0]) : null; }
export async function getSelectedPetId(accountId: string): Promise<string | null> { const d = await database(); const r = d.exec("SELECT selected_pet_id FROM pet_preferences WHERE account_id=?", [accountId]); return r[0]?.values[0]?.[0] ? String(r[0].values[0][0]) : null; }
export async function setSelectedPetId(accountId: string, petId: string | null): Promise<void> { const d = await database(); d.run("INSERT OR REPLACE INTO pet_preferences (account_id,selected_pet_id,updated_at) VALUES (?,?,?)", [accountId,petId,Date.now()]); save(); }
