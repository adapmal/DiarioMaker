import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Columns2, Maximize2, MoveHorizontal, ZoomIn, ZoomOut } from "lucide-react";
import { getCachedImage } from "../lib/cacheStore";
import {
  DEFAULT_COMPARE_POSITION,
  clamp01,
  clampComparePan,
  clampCompareZoom,
  computeOneToOneCompareZoom,
  detectAspectRatioMismatch,
} from "../lib/visualAnnotations";

interface BeforeAfterSliderProps {
  beforeUrl: string;
  afterUrl: string;
  /** Unique identifier of the candidate result. Changing this resets split to 95% Depois and zoom to Fit. */
  candidateKey?: string;
  beforeLabel?: string;
  afterLabel?: string;
  onDimensionsDetected?: (dims: {
    before?: { width: number; height: number };
    after?: { width: number; height: number };
  }) => void;
}

function useResolvedImageUrl(url: string): string | null {
  const [resolved, setResolved] = useState<string | null>(url && url.startsWith("idb://") ? null : url);
  useEffect(() => {
    let mounted = true;
    if (url && url.startsWith("idb://")) {
      getCachedImage(url.replace("idb://", "")).then((real) => {
        if (mounted) setResolved(real);
      });
    } else {
      setResolved(url || null);
    }
    return () => {
      mounted = false;
    };
  }, [url]);
  return resolved;
}

type DragSession =
  | { mode: "divider" }
  | {
      mode: "pan";
      startClientX: number;
      startClientY: number;
      startPanX: number;
      startPanY: number;
      stageWidth: number;
      stageHeight: number;
    };

export default function BeforeAfterSlider({
  beforeUrl,
  afterUrl,
  candidateKey,
  beforeLabel = "ANTES (Base)",
  afterLabel = "DEPOIS (Candidato)",
  onDimensionsDetected,
}: BeforeAfterSliderProps) {
  const resolvedBefore = useResolvedImageUrl(beforeUrl);
  const resolvedAfter = useResolvedImageUrl(afterUrl);
  const effectiveResetKey = candidateKey || afterUrl;

  // Starts at 0.05 => 5% Antes on the left, 95% Depois visible on the right (pure clip, never opacity)
  const [position, setPosition] = useState<number>(DEFAULT_COMPARE_POSITION);
  const [viewMode, setViewMode] = useState<"slider" | "side-by-side">("slider");
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);

  const [beforeDims, setBeforeDims] = useState<{ width: number; height: number } | null>(null);
  const [afterDims, setAfterDims] = useState<{ width: number; height: number } | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [fittedSliderBox, setFittedSliderBox] = useState<{ width: number; height: number } | null>(null);

  const sliderViewportRef = useRef<HTMLDivElement>(null);
  const sliderStageRef = useRef<HTMLDivElement>(null);
  const sideLeftStageRef = useRef<HTMLDivElement>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const lastResetKeyRef = useRef<string>(effectiveResetKey);

  // Reset split (95% Depois), zoom (Fit), and pan ONLY when a genuinely new candidate arrives
  useEffect(() => {
    if (lastResetKeyRef.current !== effectiveResetKey) {
      lastResetKeyRef.current = effectiveResetKey;
      setPosition(DEFAULT_COMPARE_POSITION);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }, [effectiveResetKey]);

  useEffect(() => {
    setBeforeDims(null);
  }, [beforeUrl]);

  useEffect(() => {
    setAfterDims(null);
  }, [afterUrl]);

  useEffect(() => {
    if (beforeDims || afterDims) {
      onDimensionsDetected?.({
        before: beforeDims || undefined,
        after: afterDims || undefined,
      });
    }
  }, [beforeDims, afterDims]);

  // Fit slider stage tightly to the image's exact aspect ratio inside the viewport (eliminates pillarbox gaps so 5% is truly 5% of the image)
  useEffect(() => {
    if (viewMode !== "slider") return;
    const vp = sliderViewportRef.current;
    if (!vp) return;
    const ratio =
      beforeDims && beforeDims.width > 0 && beforeDims.height > 0
        ? beforeDims.width / beforeDims.height
        : afterDims && afterDims.width > 0 && afterDims.height > 0
        ? afterDims.width / afterDims.height
        : 16 / 9;

    const computeFit = () => {
      const availW = Math.max(160, vp.clientWidth - 24);
      const availH = Math.max(120, vp.clientHeight - 24);
      let w = availW;
      let h = w / ratio;
      if (h > availH) {
        h = availH;
        w = h * ratio;
      }
      setFittedSliderBox({ width: Math.round(w), height: Math.round(h) });
    };
    computeFit();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(computeFit);
    obs.observe(vp);
    return () => obs.disconnect();
  }, [viewMode, beforeDims, afterDims]);

  // Measure active frame size to compute 1:1 natural zoom and keep pan cleanly clamped
  useEffect(() => {
    const el = viewMode === "slider" ? sliderStageRef.current : sideLeftStageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const nextSize = { width: Math.round(rect.width), height: Math.round(rect.height) };
      setStageSize((prev) => {
        if (prev.width === nextSize.width && prev.height === nextSize.height) return prev;
        return nextSize;
      });
      setPan((cur) => clampComparePan(cur, zoom, nextSize));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [viewMode, beforeDims, zoom, fittedSliderBox?.width, fittedSliderBox?.height]);

  const ratioCheck = detectAspectRatioMismatch(beforeDims, afterDims, 0.02);

  const getActiveStageRect = () => {
    const el = viewMode === "slider" ? sliderStageRef.current : sideLeftStageRef.current;
    return el?.getBoundingClientRect() || null;
  };

  const applyZoom = (updater: number | ((prevZoom: number) => number)) => {
    const rect = getActiveStageRect();
    const size = rect ? { width: rect.width, height: rect.height } : stageSize;
    setZoom((prevZoom) => {
      const nextZoomRaw = typeof updater === "function" ? updater(prevZoom) : updater;
      const nextZoom = clampCompareZoom(nextZoomRaw, 6);
      const scaleRatio = prevZoom > 0 ? nextZoom / prevZoom : 1;
      setPan((cur) =>
        nextZoom <= 1
          ? { x: 0, y: 0 }
          : clampComparePan({ x: cur.x * scaleRatio, y: cur.y * scaleRatio }, nextZoom, size)
      );
      return nextZoom;
    });
  };

  const handleFitZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleNatural100Zoom = () => {
    const rect = getActiveStageRect();
    const size = rect ? { width: rect.width, height: rect.height } : stageSize;
    const oneToOne = computeOneToOneCompareZoom(beforeDims || afterDims, size, 6);
    applyZoom(oneToOne);
  };

  const updateDividerFromClientX = (clientX: number) => {
    const rect = sliderStageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    setPosition(clamp01((clientX - rect.left) / rect.width));
  };

  // Gesture 1: Dragging the divider handle / rail ONLY moves the split position (never alters zoom or pan)
  const handleDividerPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragSessionRef.current = { mode: "divider" };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    updateDividerFromClientX(e.clientX);
  };

  const handleDividerPointerMove = (e: React.PointerEvent) => {
    if (dragSessionRef.current?.mode !== "divider") return;
    updateDividerFromClientX(e.clientX);
  };

  const handleDividerPointerUp = (e: React.PointerEvent) => {
    if (dragSessionRef.current?.mode !== "divider") return;
    dragSessionRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {}
  };

  // Gesture 2: Dragging the image surface ONLY pans when zoomed (never moves the divider!)
  const handleImagePanPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || zoom <= 1) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    dragSessionRef.current = {
      mode: "pan",
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      stageWidth: rect.width || stageSize.width,
      stageHeight: rect.height || stageSize.height,
    };
    setIsPanning(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handleImagePanPointerMove = (e: React.PointerEvent) => {
    const sess = dragSessionRef.current;
    if (!sess || sess.mode !== "pan") return;
    const dx = e.clientX - sess.startClientX;
    const dy = e.clientY - sess.startClientY;
    setPan(
      clampComparePan(
        { x: sess.startPanX + dx, y: sess.startPanY + dy },
        zoom,
        { width: sess.stageWidth, height: sess.stageHeight }
      )
    );
  };

  const handleImagePanPointerUp = (e: React.PointerEvent) => {
    if (dragSessionRef.current?.mode !== "pan") return;
    dragSessionRef.current = null;
    setIsPanning(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {}
  };

  const handleWheelZoom = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey && zoom <= 1 && e.deltaY > 0) return;
    e.preventDefault();
    e.stopPropagation();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    applyZoom((z) => z * factor);
  };

  const aspectStyle =
    beforeDims && beforeDims.width > 0 && beforeDims.height > 0
      ? { aspectRatio: `${beforeDims.width} / ${beforeDims.height}` }
      : { aspectRatio: "16 / 9" };

  // Identical GPU-accelerated transform shared strictly between Antes and Depois in both modes
  const sharedTransformStyle: React.CSSProperties = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
    transformOrigin: "center center",
    willChange: zoom > 1 ? "transform" : undefined,
  };

  const naturalFitPercent = (() => {
    const refDims = beforeDims || afterDims;
    if (!refDims?.width || !stageSize.width) return Math.round(zoom * 100);
    return Math.round(((stageSize.width * zoom) / refDims.width) * 100);
  })();

  const depoisPercent = Math.round((1 - position) * 100);
  const antesPercent = 100 - depoisPercent;

  return (
    <div className="flex flex-col gap-2 w-full h-full min-h-0">
      {/* Aspect ratio mismatch warning (never silently crop!) */}
      {ratioCheck.mismatched && beforeDims && afterDims && (
        <div
          role="alert"
          className="bg-amber-950/60 border border-amber-500/60 rounded px-3 py-2 text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
            <span>
              <strong>Proporção diferente detectada ({ratioCheck.diffPercent}%):</strong>{" "}
              Antes ({beforeDims.width}×{beforeDims.height}) × Depois ({afterDims.width}×{afterDims.height}).
              As duas imagens estão exibidas por inteiro (sem recorte silencioso) para não ocultar alterações nas bordas.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setViewMode((m) => (m === "slider" ? "side-by-side" : "slider"))}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-100 text-[10px] font-mono uppercase cursor-pointer flex items-center gap-1"
          >
            <Columns2 size={11} />
            {viewMode === "slider" ? "Ver lado a lado" : "Voltar ao deslizador"}
          </button>
        </div>
      )}

      {/* Top comparator toolbar: Labels + Zoom controls + View Mode */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-400 shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
            {beforeLabel}
            {beforeDims ? ` · ${beforeDims.width}×${beforeDims.height}` : ""}
          </span>
          <span className="text-zinc-600">⇄</span>
          <span className="px-2 py-0.5 rounded bg-emerald-950/50 border border-emerald-800/60 text-emerald-300">
            {afterLabel}
            {afterDims ? ` · ${afterDims.width}×${afterDims.height}` : ""}
          </span>
          {viewMode === "slider" && (
            <span
              data-compare-ratio="true"
              className="px-1.5 py-0.5 rounded bg-black/70 border border-zinc-800 text-[9px] text-zinc-400"
              title="Proporção de área visível (recorte limpo sem transparência)"
            >
              Antes {antesPercent}% · Depois {depoisPercent}%
            </span>
          )}
        </div>

        {/* Zoom & Pan controls (- / + / 100% / Ajustar) */}
        <div className="flex items-center gap-1 flex-wrap">
          <div className="flex items-center gap-0.5 bg-black p-0.5 rounded border border-zinc-800">
            <button
              type="button"
              onClick={() => applyZoom((z) => z / 1.25)}
              disabled={zoom <= 1}
              className="p-1 text-zinc-300 hover:text-white disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
              title="Reduzir zoom (−)"
              aria-label="Reduzir zoom"
            >
              <ZoomOut size={12} />
            </button>
            <span
              data-compare-zoom="true"
              className="px-1.5 text-[9px] text-[#D4AF37] font-bold min-w-[44px] text-center"
              title="Zoom compartilhado entre Antes e Depois"
            >
              {zoom <= 1.001 ? "Ajust." : `${naturalFitPercent}%`}
            </span>
            <button
              type="button"
              onClick={() => applyZoom((z) => z * 1.25)}
              disabled={zoom >= 6}
              className="p-1 text-zinc-300 hover:text-white disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
              title="Ampliar zoom (+)"
              aria-label="Ampliar zoom"
            >
              <ZoomIn size={12} />
            </button>
            <button
              type="button"
              onClick={handleNatural100Zoom}
              className="px-1.5 py-0.5 text-[9px] text-zinc-300 hover:text-white hover:bg-zinc-900 rounded cursor-pointer border-l border-zinc-800"
              title="Ampliar para 100% (resolução real 1:1 para conferir rosto, mãos e detalhes)"
            >
              100%
            </button>
            <button
              type="button"
              onClick={handleFitZoom}
              className={`px-1.5 py-0.5 text-[9px] rounded cursor-pointer border-l border-zinc-800 flex items-center gap-1 ${
                zoom <= 1.001
                  ? "text-[#D4AF37] font-bold"
                  : "text-zinc-300 hover:text-white hover:bg-zinc-900"
              }`}
              title="Ajustar à janela e centralizar"
            >
              <Maximize2 size={10} />
              <span>Ajustar</span>
            </button>
          </div>

          <div className="flex items-center gap-1 ml-1">
            <button
              type="button"
              onClick={() => setViewMode("slider")}
              className={`px-2 py-0.5 rounded border text-[9px] uppercase cursor-pointer ${
                viewMode === "slider"
                  ? "bg-[#D4AF37] text-black border-[#D4AF37] font-bold"
                  : "bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-white"
              }`}
            >
              Deslizador
            </button>
            <button
              type="button"
              onClick={() => setViewMode("side-by-side")}
              className={`px-2 py-0.5 rounded border text-[9px] uppercase cursor-pointer ${
                viewMode === "side-by-side"
                  ? "bg-[#D4AF37] text-black border-[#D4AF37] font-bold"
                  : "bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-white"
              }`}
            >
              Lado a lado
            </button>
          </div>
        </div>
      </div>

      {/* Comparison Stage */}
      {viewMode === "side-by-side" ? (
        <div
          onWheel={handleWheelZoom}
          className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-3 min-h-0 overflow-hidden items-center bg-[#09090b] p-3 rounded border border-zinc-800"
        >
          <div className="flex flex-col items-center gap-1.5 min-h-0 h-full justify-center">
            <span className="text-[9px] font-mono uppercase tracking-wider text-zinc-400 shrink-0">
              {beforeLabel} {zoom > 1 ? "· Arraste para deslocar (sincronizado)" : ""}
            </span>
            <div
              ref={sideLeftStageRef}
              data-compare-side="before"
              onPointerDown={handleImagePanPointerDown}
              onPointerMove={handleImagePanPointerMove}
              onPointerUp={handleImagePanPointerUp}
              onPointerCancel={handleImagePanPointerUp}
              className={`relative w-full max-h-full bg-black border border-zinc-800 rounded overflow-hidden flex items-center justify-center select-none touch-none ${
                zoom > 1 ? (isPanning ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
              }`}
              style={aspectStyle}
            >
              {resolvedBefore && (
                <img
                  src={resolvedBefore}
                  alt={beforeLabel}
                  onLoad={(e) =>
                    setBeforeDims({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
                  }
                  className="w-full h-full object-contain select-none pointer-events-none"
                  style={sharedTransformStyle}
                  draggable={false}
                  referrerPolicy="no-referrer"
                />
              )}
            </div>
          </div>

          <div className="flex flex-col items-center gap-1.5 min-h-0 h-full justify-center">
            <span className="text-[9px] font-mono uppercase tracking-wider text-emerald-400 shrink-0">
              {afterLabel} {zoom > 1 ? "· Zoom & deslocamento sincronizados" : ""}
            </span>
            <div
              data-compare-side="after"
              onPointerDown={handleImagePanPointerDown}
              onPointerMove={handleImagePanPointerMove}
              onPointerUp={handleImagePanPointerUp}
              onPointerCancel={handleImagePanPointerUp}
              className={`relative w-full max-h-full bg-black border border-emerald-900/50 rounded overflow-hidden flex items-center justify-center select-none touch-none ${
                zoom > 1 ? (isPanning ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
              }`}
              style={aspectStyle}
            >
              {resolvedAfter && (
                <img
                  src={resolvedAfter}
                  alt={afterLabel}
                  onLoad={(e) =>
                    setAfterDims({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
                  }
                  className="w-full h-full object-contain select-none pointer-events-none"
                  style={sharedTransformStyle}
                  draggable={false}
                  referrerPolicy="no-referrer"
                />
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          ref={sliderViewportRef}
          onWheel={handleWheelZoom}
          className="flex-1 flex items-center justify-center bg-[#09090b] p-3 rounded border border-zinc-800 min-h-0 overflow-hidden"
        >
          <div
            ref={sliderStageRef}
            data-compare-stage="true"
            onPointerDown={handleImagePanPointerDown}
            onPointerMove={handleImagePanPointerMove}
            onPointerUp={handleImagePanPointerUp}
            onPointerCancel={handleImagePanPointerUp}
            tabIndex={0}
            role="slider"
            aria-label="Comparador Antes e Depois"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(position * 100)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") {
                e.preventDefault();
                setPosition((p) => clamp01(p - 0.05));
              } else if (e.key === "ArrowRight") {
                e.preventDefault();
                setPosition((p) => clamp01(p + 0.05));
              } else if (e.key === "+" || e.key === "=") {
                e.preventDefault();
                applyZoom((z) => z * 1.25);
              } else if (e.key === "-") {
                e.preventDefault();
                applyZoom((z) => z / 1.25);
              } else if (e.key === "0") {
                e.preventDefault();
                handleFitZoom();
              }
            }}
            className={`relative bg-black rounded overflow-hidden border border-zinc-700 select-none touch-none focus:outline-none focus:ring-1 focus:ring-[#D4AF37] ${
              zoom > 1 ? (isPanning ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
            }`}
            style={
              fittedSliderBox
                ? { width: `${fittedSliderBox.width}px`, height: `${fittedSliderBox.height}px` }
                : { ...aspectStyle, width: "100%", maxHeight: "100%" }
            }
          >
            {/* Bottom layer: DEPOIS (full uncropped object-contain with shared zoom & pan) */}
            {resolvedAfter && (
              <div className="absolute inset-0 pointer-events-none overflow-hidden">
                <img
                  src={resolvedAfter}
                  alt={afterLabel}
                  onLoad={(e) =>
                    setAfterDims({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
                  }
                  className="w-full h-full object-contain pointer-events-none"
                  style={sharedTransformStyle}
                  draggable={false}
                  referrerPolicy="no-referrer"
                />
              </div>
            )}

            {/* Top clipped layer: ANTES (untransformed outer clip matches divider line; inner image shares EXACT zoom & pan!) */}
            {resolvedBefore && (
              <div
                data-compare-before-clip="true"
                className="absolute inset-0 pointer-events-none overflow-hidden"
                style={{ clipPath: `inset(0 ${(1 - position) * 100}% 0 0)` }}
              >
                <img
                  src={resolvedBefore}
                  alt={beforeLabel}
                  onLoad={(e) =>
                    setBeforeDims({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
                  }
                  className="w-full h-full object-contain pointer-events-none"
                  style={sharedTransformStyle}
                  draggable={false}
                  referrerPolicy="no-referrer"
                />
              </div>
            )}

            {/* Corner labels */}
            <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/80 border border-zinc-700 text-[9px] font-mono uppercase font-bold text-zinc-200 pointer-events-none z-10">
              ANTES
            </div>
            <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-emerald-950/90 border border-emerald-600/60 text-[9px] font-mono uppercase font-bold text-emerald-300 pointer-events-none z-10">
              DEPOIS
            </div>

            {zoom > 1 && (
              <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded bg-black/80 border border-zinc-700 text-[9px] font-mono text-zinc-300 pointer-events-none z-10">
                Arraste a imagem para mover · Arraste a alça dourada para comparar
              </div>
            )}

            {/* Separated gesture: Vertical divider rail + draggable handle ONLY moves split position */}
            <div
              data-compare-handle="true"
              onPointerDown={handleDividerPointerDown}
              onPointerMove={handleDividerPointerMove}
              onPointerUp={handleDividerPointerUp}
              onPointerCancel={handleDividerPointerUp}
              className="absolute top-0 bottom-0 -translate-x-1/2 w-7 flex items-center justify-center cursor-ew-resize z-20 touch-none"
              style={{ left: `${position * 100}%` }}
              title="Arraste a alça para mover o divisor Antes/Depois"
            >
              <div className="w-0.5 h-full bg-[#D4AF37] shadow-[0_0_12px_rgba(212,175,55,0.85)] pointer-events-none" />
              <div className="absolute top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[#D4AF37] hover:bg-white text-black border-2 border-white shadow-xl flex items-center justify-center pointer-events-none transition-colors">
                <MoveHorizontal size={15} />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
