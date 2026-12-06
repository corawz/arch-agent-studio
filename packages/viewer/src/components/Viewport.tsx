import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useI18n } from "../i18n/context.js";
import { describeSize, gridCellFor, type RoomBox, type SceneModel, type Vec3 } from "../model/sceneModel.js";
import type { RenderStyle, SceneViewCallbacks } from "../three/SceneView.js";

export interface ViewHandle {
  resetCamera(): void;
  focus(center: Vec3, radius: number): void;
}
/** What the viewport needs from a 3D view; tests can supply a stand-in. */
export interface ViewLike extends ViewHandle {
  setModel(model: SceneModel | null, selectedKey: string | null): void;
  setSelected(selectedKey: string | null): void;
  setStyle?(style: RenderStyle): void;
  setAriaLabel?(label: string): void;
  dispose(): void;
}
export type ViewFactory = (container: HTMLElement, callbacks: SceneViewCallbacks) => ViewLike | Promise<ViewLike>;

/** The real view is loaded on demand so the page shell paints before Three.js arrives. */
export const defaultViewFactory: ViewFactory = async (container, callbacks) => {
  const { SceneView } = await import("../three/SceneView.js");
  return new SceneView(container, callbacks);
};

interface Props {
  model: SceneModel | null;
  selectedKey: string | null;
  styleMode: RenderStyle;
  onStyleMode(style: RenderStyle): void;
  onPick(roomKey: string | null): void;
  createView?: ViewFactory;
  emptyHint: string;
}

export const Viewport = forwardRef<ViewHandle, Props>(function Viewport(
  { model, selectedKey, styleMode, onStyleMode, onPick, createView = defaultViewFactory, emptyHint },
  ref,
) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ViewLike | null>(null);
  const latest = useRef({ model, selectedKey, styleMode, canvasAria: t.canvasAria, onPick });
  latest.current = { model, selectedKey, styleMode, canvasAria: t.canvasAria, onPick };
  const [failed, setFailed] = useState(false);
  const [tip, setTip] = useState<{ room: RoomBox; x: number; y: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const el = host.current;
    if (!el) return;
    Promise.resolve()
      .then(() => createView(el, {
        onPick: (key) => latest.current.onPick(key),
        onHover: (key, x, y) => {
          const room = key ? latest.current.model?.rooms.find((r) => r.key === key) : undefined;
          const box = el.getBoundingClientRect();
          setTip(room ? { room, x: x - box.left, y: y - box.top } : null);
        },
      }))
      .then((v) => {
        if (cancelled) { v.dispose(); return; }
        view.current = v;
        v.setStyle?.(latest.current.styleMode);
        v.setAriaLabel?.(latest.current.canvasAria);
        v.setModel(latest.current.model, latest.current.selectedKey);
      })
      .catch(() => { if (!cancelled) setFailed(true); }); // no WebGL: the lists still work
    return () => { cancelled = true; view.current?.dispose(); view.current = null; };
  }, [createView]);

  useEffect(() => { view.current?.setModel(model, latest.current.selectedKey); }, [model]);
  useEffect(() => { view.current?.setSelected(selectedKey); }, [selectedKey]);
  useEffect(() => { view.current?.setStyle?.(styleMode); }, [styleMode]);
  useEffect(() => { view.current?.setAriaLabel?.(t.canvasAria); }, [t.canvasAria]);

  useImperativeHandle(ref, () => ({
    resetCamera: () => view.current?.resetCamera(),
    focus: (center, radius) => view.current?.focus(center, radius),
  }), []);

  return (
    <div className="viewport" data-testid="viewport">
      <div className="viewport-canvas" ref={host} />
      {failed && <p className="viewport-note" role="status">{t.noWebglNote}</p>}
      {!failed && !model && <p className="viewport-note" role="status">{emptyHint}</p>}
      {!failed && model && <span className="grid-scale" data-testid="grid-scale">{t.gridScale(gridCellFor(model.footprint))}</span>}
      {!failed && (
        <div className="style-switch" role="group" aria-label={t.styleGroupAria} data-testid="style-switch">
          <button type="button" aria-pressed={styleMode === "studio"} onClick={() => onStyleMode("studio")}>{t.styleStudio}</button>
          <button type="button" aria-pressed={styleMode === "blocks"} onClick={() => onStyleMode("blocks")}>{t.styleBlocks}</button>
        </div>
      )}
      {tip && (
        <div className="tooltip" style={{ left: Math.max(8, tip.x + 14), top: Math.max(8, tip.y + 14) }} role="tooltip">
          <strong>{tip.room.name}</strong>
          <span>{t.roomType(tip.room.type)} · {tip.room.floorName}</span>
          <span>{describeSize(tip.room)}</span>
        </div>
      )}
    </div>
  );
});
