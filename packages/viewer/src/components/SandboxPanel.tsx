import { useEffect, useState, type FormEvent } from "react";
import { ROOM_TYPES, type Building, type RoomPatch, type RoomType } from "@arch-agent-studio/core";
import { useI18n } from "../i18n/context.js";
import { blueprintLabels, localizeFloorName, localizeRoomName } from "../i18n/localizeModel.js";
import { buildBlueprintPayload } from "../model/blueprintExport.js";
import type { RoomBox } from "../model/sceneModel.js";
import { SANDBOX_TEMPLATES, isSandboxTemplateId, type SandboxTemplateId } from "../model/sandbox.js";
import {
  buildExportPayload,
  triggerBrowserDownload,
  type AutoRepairResult,
  type SandboxRoomInput,
  type ViolationKind,
} from "../model/sandbox.js";

export interface SandboxPanelProps {
  building: Building | null;
  /** The floor on the 2D plan: the one the blueprint export draws. */
  floorLevel: number;
  errorCount: number;
  selectedRoom: RoomBox | null;
  canImportReplay: boolean;
  lastRepair: AutoRepairResult | null;
  lastActionError: string | null;
  onImportReplay(): void;
  /** The starter template the building began as, or null (an imported replay). */
  templateId: SandboxTemplateId | null;
  /** Replace the building with a starter template (undoable). */
  onSelectTemplate(id: SandboxTemplateId): void;
  /** Start the current template over (the café when the building is not a template). */
  onResetPreset(): void;
  onAddRoom(input: SandboxRoomInput): void;
  onUpdateRoom(floorLevel: number, id: string, patch: RoomPatch): void;
  onDeleteRoom(floorLevel: number, id: string): void;
  onTriggerViolation(kind: ViolationKind): void;
  onAutoRepair(): void;
}

export function SandboxPanel(p: SandboxPanelProps) {
  const { t } = useI18n();
  const floors = p.building?.floors ?? [];
  const defaultFloor = floors[0]?.level ?? 0;

  // Add-room form local state
  const [addFloor, setAddFloor] = useState<number>(defaultFloor);
  const [addName, setAddName] = useState<string | null>(null);
  const [addType, setAddType] = useState<RoomType>("office");
  const [addX, setAddX] = useState("0");
  const [addY, setAddY] = useState("0");
  const [addW, setAddW] = useState("4");
  const [addD, setAddD] = useState("4");

  // Edit-selected-room form local state
  const [editName, setEditName] = useState("");
  const [editType, setEditType] = useState<RoomType>("office");
  const [editX, setEditX] = useState("0");
  const [editY, setEditY] = useState("0");
  const [editW, setEditW] = useState("4");
  const [editD, setEditD] = useState("4");

  useEffect(() => {
    if (floors.length > 0 && !floors.some((f) => f.level === addFloor)) {
      setAddFloor(floors[0]!.level);
    }
  }, [floors, addFloor]);

  useEffect(() => {
    if (!p.selectedRoom) return;
    setEditName(localizeRoomName(p.selectedRoom, t));
    setEditType(p.selectedRoom.type);
    setEditX(String(p.selectedRoom.x));
    setEditY(String(p.selectedRoom.y));
    setEditW(String(p.selectedRoom.width));
    setEditD(String(p.selectedRoom.depth));
  }, [p.selectedRoom, t]);

  const handleExport = (format: "gltf" | "json") => {
    if (!p.building) return;
    const payload = buildExportPayload(p.building, format);
    triggerBrowserDownload(payload);
  };

  const handleExportBlueprint = () => {
    if (!p.building) return;
    triggerBrowserDownload(buildBlueprintPayload(p.building, p.floorLevel, blueprintLabels(t)));
  };

  const handleAddSubmit = (e: FormEvent) => {
    e.preventDefault();
    const x = Number(addX);
    const y = Number(addY);
    const width = Number(addW);
    const depth = Number(addD);
    if (![x, y, width, depth].every(Number.isFinite)) return;
    p.onAddRoom({
      floorLevel: addFloor,
      name: (addName ?? t.sandboxNewRoomName).trim() || t.sandboxNewRoomName,
      type: addType,
      x,
      y,
      width,
      depth,
    });
  };

  const handleEditSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!p.selectedRoom) return;
    const x = Number(editX);
    const y = Number(editY);
    const width = Number(editW);
    const depth = Number(editD);
    if (![x, y, width, depth].every(Number.isFinite)) return;
    p.onUpdateRoom(p.selectedRoom.floorLevel, p.selectedRoom.roomId, {
      // The shown name of an untouched preset room is a translation: keep the model name unless the user typed another.
      name: !editName.trim() || editName.trim() === localizeRoomName(p.selectedRoom, t) ? p.selectedRoom.name : editName.trim(),
      type: editType,
      x,
      y,
      width,
      depth,
    });
  };

  return (
    <section className="sec sec-studio" aria-label={t.sandboxTitle} data-testid="sandbox-panel">
        <div className="studio-head">
          <h2>{t.sandboxTitle}</h2>
          <div className="studio-top-btns">
            <label className="studio-template">
              <span>{t.sandboxTemplateLabel}</span>
              <select aria-label={t.planTemplateAria} title={t.planTemplateAria} value={p.templateId ?? ""} data-testid="sandbox-template-select"
                onChange={(e) => { if (isSandboxTemplateId(e.target.value)) p.onSelectTemplate(e.target.value); }}>
                {!p.templateId && <option value="" disabled>{t.templateCustom}</option>}
                {SANDBOX_TEMPLATES.map((x) => <option key={x.id} value={x.id}>{t.templateNames[x.id]}</option>)}
              </select>
            </label>
            <button type="button" className="btn-sm" onClick={p.onImportReplay} disabled={!p.canImportReplay} data-testid="sandbox-import-btn">
              {t.sandboxImportReplay}
            </button>
            <button type="button" className="btn-sm" onClick={p.onResetPreset} data-testid="sandbox-reset-btn">
              {t.sandboxResetPreset}
            </button>
          </div>
        </div>

        <div className="studio-block">
          <p className="studio-label">{t.sandboxViolationsTitle}</p>
          <div className="violation-grid">
            <button type="button" className="btn-viol" onClick={() => p.onTriggerViolation("ROOM_OVERLAP")} data-testid="trigger-overlap">
              {t.violationOverlap}
            </button>
            <button type="button" className="btn-viol" onClick={() => p.onTriggerViolation("OUT_OF_BOUNDS")} data-testid="trigger-oob">
              {t.violationOutOfBounds}
            </button>
            <button type="button" className="btn-viol" onClick={() => p.onTriggerViolation("MIN_DIMENSION")} data-testid="trigger-mindim">
              {t.violationMinDim}
            </button>
            <button type="button" className="btn-viol" onClick={() => p.onTriggerViolation("OPENING_OUT_OF_WALL")} data-testid="trigger-opening">
              {t.violationOpening}
            </button>
          </div>

          <button
            type="button"
            className="btn-repair"
            onClick={p.onAutoRepair}
            disabled={!p.building || p.errorCount === 0}
            data-testid="auto-repair-btn"
          >
            {t.autoRepairBtn}
          </button>
          <p className="muted small">{t.autoRepairNote}</p>
          {p.lastRepair && (
            <p className={p.lastRepair.remainingErrors === 0 ? "studio-status ok" : "studio-status warn-box"} data-testid="repair-status">
              {p.lastRepair.initialErrors === 0
                ? t.autoRepairNoErrors
                : t.autoRepairDone(p.lastRepair.stepsApplied, p.lastRepair.remainingErrors)}
            </p>
          )}
          {p.lastActionError && <p className="studio-status err-box" role="alert">{p.lastActionError}</p>}
        </div>

        <div className="studio-block">
          <p className="studio-label">{t.sandboxEditRoomTitle}</p>
          {!p.selectedRoom ? (
            <p className="muted small">{t.sandboxSelectRoomHint}</p>
          ) : (
            <form className="studio-form" onSubmit={handleEditSubmit} data-testid="edit-room-form">
              <div className="form-row">
                <label className="field">
                  <span>{t.sandboxRoomName}</span>
                  <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t.sandboxRoomType}</span>
                  <select value={editType} onChange={(e) => setEditType(e.target.value as RoomType)}>
                    {ROOM_TYPES.map((rt) => <option key={rt} value={rt}>{t.roomType(rt)}</option>)}
                  </select>
                </label>
              </div>
              <div className="form-row nums">
                <label className="field"><span>X</span><input type="number" step="0.5" value={editX} onChange={(e) => setEditX(e.target.value)} /></label>
                <label className="field"><span>Y</span><input type="number" step="0.5" value={editY} onChange={(e) => setEditY(e.target.value)} /></label>
                <label className="field"><span>{t.sandboxWidth}</span><input type="number" step="0.5" value={editW} onChange={(e) => setEditW(e.target.value)} /></label>
                <label className="field"><span>{t.sandboxDepth}</span><input type="number" step="0.5" value={editD} onChange={(e) => setEditD(e.target.value)} /></label>
              </div>
              <div className="form-actions">
                <button type="submit" className="btn-primary-sm">{t.sandboxApplyBtn}</button>
                <button
                  type="button"
                  className="btn-danger-sm"
                  onClick={() => p.selectedRoom && p.onDeleteRoom(p.selectedRoom.floorLevel, p.selectedRoom.roomId)}
                  data-testid="delete-room-btn"
                >
                  {t.sandboxDeleteBtn}
                </button>
              </div>
            </form>
          )}
        </div>

        <details className="studio-block studio-details">
          <summary className="studio-label">{t.sandboxAddRoomTitle}</summary>
          <form className="studio-form" onSubmit={handleAddSubmit} data-testid="add-room-form">
            <div className="form-row">
              <label className="field">
                <span>{t.sandboxRoomName}</span>
                <input type="text" value={addName ?? t.sandboxNewRoomName} onChange={(e) => setAddName(e.target.value)} />
              </label>
              <label className="field">
                <span>{t.sandboxFloor}</span>
                <select value={addFloor} onChange={(e) => setAddFloor(Number(e.target.value))}>
                  {floors.map((f) => <option key={f.level} value={f.level}>{localizeFloorName(f, t)}</option>)}
                </select>
              </label>
            </div>
            <div className="form-row">
              <label className="field">
                <span>{t.sandboxRoomType}</span>
                <select value={addType} onChange={(e) => setAddType(e.target.value as RoomType)}>
                  {ROOM_TYPES.map((rt) => <option key={rt} value={rt}>{t.roomType(rt)}</option>)}
                </select>
              </label>
            </div>
            <div className="form-row nums">
              <label className="field"><span>X</span><input type="number" step="0.5" value={addX} onChange={(e) => setAddX(e.target.value)} /></label>
              <label className="field"><span>Y</span><input type="number" step="0.5" value={addY} onChange={(e) => setAddY(e.target.value)} /></label>
              <label className="field"><span>{t.sandboxWidth}</span><input type="number" step="0.5" value={addW} onChange={(e) => setAddW(e.target.value)} /></label>
              <label className="field"><span>{t.sandboxDepth}</span><input type="number" step="0.5" value={addD} onChange={(e) => setAddD(e.target.value)} /></label>
            </div>
            <button type="submit" className="btn-primary-sm" data-testid="add-room-submit">{t.sandboxAddBtn}</button>
          </form>
        </details>

        <div className="studio-block">
          <p className="studio-label">{t.sandboxExportTitle}</p>
          <div className="export-row">
            <button type="button" className="btn-sm" onClick={() => handleExport("gltf")} disabled={!p.building} data-testid="export-gltf-btn">
              {t.exportGltfBtn}
            </button>
            <button type="button" className="btn-sm" onClick={() => handleExport("json")} disabled={!p.building} data-testid="export-json-btn">
              {t.exportJsonBtn}
            </button>
            <button type="button" className="btn-sm" onClick={handleExportBlueprint} disabled={!p.building} title={t.exportSvgTitle} data-testid="sandbox-export-svg">
              {t.exportSvgBtn}
            </button>
          </div>
        </div>
      </section>
  );
}
