/**
 * The skin studio.
 *
 * Two views of one 64x64 texture: the flat UV layout the player paints
 * on, and the model the game draws. The model is built from ordinary
 * `<div>` faces with the texture as a background, so a click on a face
 * lands on the pixel it covers without a ray caster.
 *
 * The skin is saved with the instance and read by the mod of the
 * launcher: the local player changes, every other player keeps the skin
 * the game gave them. No resource pack is written.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { EmptyState, LoadingState } from "../components/States";
import {
  clearInstanceSkin,
  instanceSkinSupported,
  listInstances,
  readInstanceSkin,
  saveInstanceSkin,
  toCommandError,
} from "../ipc/client";
import { queryKeys } from "../ipc/queries";

const SIZE = 64;
/** CSS pixels of one skin pixel on the flat editor. */
const PIXEL = 4;
/** CSS pixels of one skin unit on the model. */
const UNIT = 5;

type Tool = "brush" | "eraser" | "fill" | "picker";
type Model = "default" | "slim";

interface Rect {
  u: number;
  v: number;
  w: number;
  h: number;
}

interface Part {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
  u: number;
  v: number;
}

type FaceKind = "front" | "back" | "right" | "left" | "top" | "bottom";

interface Face {
  kind: FaceKind;
  rect: Rect;
  transform: string;
}

/** The boxes of the model, in skin units, with the UV origin of each. */
function partsOf(model: Model): Part[] {
  const arm = model === "slim" ? 3 : 4;
  return [
    { id: "head", x: 0, y: 24, w: 8, h: 8, d: 8, u: 0, v: 0 },
    { id: "body", x: 0, y: 12, w: 8, h: 12, d: 4, u: 16, v: 16 },
    { id: "rightArm", x: -(4 + arm / 2), y: 12, w: arm, h: 12, d: 4, u: 40, v: 16 },
    { id: "leftArm", x: 4 + arm / 2, y: 12, w: arm, h: 12, d: 4, u: 32, v: 48 },
    { id: "rightLeg", x: -2, y: 0, w: 4, h: 12, d: 4, u: 0, v: 16 },
    { id: "leftLeg", x: 2, y: 0, w: 4, h: 12, d: 4, u: 16, v: 48 },
  ];
}

/** The six faces of a box and the rectangle of the texture each one reads. */
function facesOf(part: Part): Face[] {
  const { u, v, w, h, d } = part;
  const half = (value: number) => `${(value / 2) * UNIT}px`;
  return [
    {
      kind: "front",
      rect: { u: u + d, v: v + h, w, h },
      transform: `translateZ(${half(d)})`,
    },
    {
      kind: "back",
      rect: { u: u + 2 * d + w, v: v + h, w, h },
      transform: `rotateY(180deg) translateZ(${half(d)})`,
    },
    {
      kind: "right",
      rect: { u, v: v + h, w: d, h },
      transform: `rotateY(90deg) translateZ(${half(w)})`,
    },
    {
      kind: "left",
      rect: { u: u + d + w, v: v + h, w: d, h },
      transform: `rotateY(-90deg) translateZ(${half(w)})`,
    },
    {
      kind: "top",
      rect: { u: u + d, v, w, h: d },
      transform: `rotateX(90deg) translateZ(${half(h)})`,
    },
    {
      kind: "bottom",
      rect: { u: u + d + w, v, w, h: d },
      transform: `rotateX(-90deg) translateZ(${half(h)})`,
    },
  ];
}

const PALETTE = [
  "#ffffff",
  "#e8c39e",
  "#c99a73",
  "#8d5f3f",
  "#4a2f1e",
  "#20242c",
  "#3b2a20",
  "#2f6f4f",
  "#4f8dfa",
  "#8b5cf6",
  "#ffd166",
  "#ff5470",
];

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((char) => char + char)
          .join("")
      : value;
  const number = Number.parseInt(full, 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

/** The base the editor opens with: a plain avatar, drawn from scratch. */
function drawBaseSkin(ctx: CanvasRenderingContext2D, model: Model) {
  const parts = partsOf(model);
  const skin = "#c99a73";
  const hair = "#3b2a20";
  const shirt = "#2f6f4f";
  const pants = "#2c3a57";
  const shoe = "#20242c";
  const eye = "#ffffff";
  const pupil = "#20242c";

  ctx.clearRect(0, 0, SIZE, SIZE);
  const fill = (rect: Rect, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(rect.u, rect.v, rect.w, rect.h);
  };

  for (const part of parts) {
    const faces = facesOf(part);
    const color =
      part.id === "head"
        ? skin
        : part.id === "body"
          ? shirt
          : part.id.includes("Arm")
            ? shirt
            : pants;
    for (const face of faces) fill(face.rect, color);

    if (part.id === "head") {
      const front = faces.find((face) => face.kind === "front")!;
      const top = faces.find((face) => face.kind === "top")!;
      const back = faces.find((face) => face.kind === "back")!;
      fill(top.rect, hair);
      fill(back.rect, hair);
      for (const face of faces) {
        if (face.kind === "left" || face.kind === "right") fill(face.rect, hair);
      }
      fill(front.rect, skin);
      fill({ ...front.rect, h: 2 }, hair);
      fill({ u: front.rect.u + 1, v: front.rect.v + 4, w: 1, h: 1 }, eye);
      fill({ u: front.rect.u + 5, v: front.rect.v + 4, w: 1, h: 1 }, eye);
      fill({ u: front.rect.u + 2, v: front.rect.v + 4, w: 1, h: 1 }, pupil);
      fill({ u: front.rect.u + 6, v: front.rect.v + 4, w: 1, h: 1 }, pupil);
      fill({ u: front.rect.u + 3, v: front.rect.v + 6, w: 2, h: 1 }, "#7a4a3a");
    }

    if (part.id.includes("Arm")) {
      for (const face of faces) {
        fill({ ...face.rect, v: face.rect.v + face.rect.h - 4, h: 4 }, skin);
      }
    }

    if (part.id.includes("Leg")) {
      for (const face of faces) {
        fill({ ...face.rect, v: face.rect.v + face.rect.h - 3, h: 3 }, shoe);
      }
    }
  }
}

export function SkinRoute() {
  const queryClient = useQueryClient();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const contextRef = useRef<CanvasRenderingContext2D | null>(null);
  const historyRef = useRef<ImageData[]>([]);
  const historyIndex = useRef(-1);
  const drawing = useRef(false);
  const drag = useRef<{ x: number; y: number; rx: number; ry: number } | null>(null);
  const loadedFor = useRef<string | null>(null);

  const [tool, setTool] = useState<Tool>("brush");
  const [color, setColor] = useState("#2f6f4f");
  const [brush, setBrush] = useState(2);
  const [modelPick, setModelPick] = useState<Model | null>(null);
  const [mode, setMode] = useState<"paint" | "rotate">("paint");
  const [rotation, setRotation] = useState({ rx: -12, ry: 28 });
  const [texture, setTexture] = useState("");
  const [instancePick, setInstancePick] = useState("");
  const [undoable, setUndoable] = useState(false);
  const [redoable, setRedoable] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const instances = useQuery({ queryKey: queryKeys.instances(), queryFn: listInstances });
  const instanceId = instancePick || instances.data?.instances[0]?.id || "";
  const savedSkin = useQuery({
    queryKey: queryKeys.instanceSkin(instanceId),
    queryFn: () => readInstanceSkin(instanceId),
    enabled: Boolean(instanceId),
  });
  const supported = useQuery({
    queryKey: queryKeys.skinSupported(instanceId),
    queryFn: () => instanceSkinSupported(instanceId),
    enabled: Boolean(instanceId),
  });

  // The model of the saved skin until the player picks another one.
  const model: Model = modelPick ?? (savedSkin.data?.model === "slim" ? "slim" : "default");

  const parts = useMemo(() => partsOf(model), [model]);

  const syncTexture = useCallback(() => {
    setTexture(canvasRef.current?.toDataURL("image/png") ?? "");
  }, []);

  const pushHistory = useCallback(() => {
    const canvas = canvasRef.current;
    const context = contextRef.current;
    if (!canvas || !context) return;
    const snapshot = context.getImageData(0, 0, SIZE, SIZE);
    historyRef.current = [...historyRef.current.slice(0, historyIndex.current + 1), snapshot].slice(
      -40,
    );
    historyIndex.current = historyRef.current.length - 1;
    setUndoable(historyIndex.current > 0);
    setRedoable(false);
  }, []);

  const resetHistory = useCallback((report = true) => {
    const context = contextRef.current;
    if (!context) return;
    const snapshot = context.getImageData(0, 0, SIZE, SIZE);
    historyRef.current = [snapshot];
    historyIndex.current = 0;
    if (report) {
      setUndoable(false);
      setRedoable(false);
    }
  }, []);

  const paintAt = useCallback(
    (x: number, y: number, erase: boolean) => {
      const context = contextRef.current;
      if (!context) return;
      context.save();
      if (erase) {
        context.clearRect(x - Math.floor(brush / 2), y - Math.floor(brush / 2), brush, brush);
      } else {
        context.fillStyle = color;
        context.fillRect(x - Math.floor(brush / 2), y - Math.floor(brush / 2), brush, brush);
      }
      context.restore();
      syncTexture();
    },
    [brush, color, syncTexture],
  );

  const floodFill = useCallback(
    (x: number, y: number) => {
      const context = contextRef.current;
      if (!context) return;
      const image = context.getImageData(0, 0, SIZE, SIZE);
      const data = image.data;
      const start = (y * SIZE + x) * 4;
      const target = [data[start], data[start + 1], data[start + 2], data[start + 3]];
      const [red, green, blue] = hexToRgb(color);
      if (target[0] === red && target[1] === green && target[2] === blue && target[3] === 255) {
        return;
      }
      const stack = [y * SIZE + x];
      const seen = new Uint8Array(SIZE * SIZE);
      while (stack.length) {
        const index = stack.pop()!;
        if (seen[index]) continue;
        seen[index] = 1;
        const offset = index * 4;
        if (
          data[offset] !== target[0] ||
          data[offset + 1] !== target[1] ||
          data[offset + 2] !== target[2] ||
          data[offset + 3] !== target[3]
        ) {
          continue;
        }
        data[offset] = red;
        data[offset + 1] = green;
        data[offset + 2] = blue;
        data[offset + 3] = 255;
        const px = index % SIZE;
        const py = Math.floor(index / SIZE);
        if (px > 0) stack.push(index - 1);
        if (px < SIZE - 1) stack.push(index + 1);
        if (py > 0) stack.push(index - SIZE);
        if (py < SIZE - 1) stack.push(index + SIZE);
      }
      context.putImageData(image, 0, 0);
      syncTexture();
    },
    [color, syncTexture],
  );

  const pick = useCallback((x: number, y: number) => {
    const context = contextRef.current;
    if (!context) return;
    const data = context.getImageData(x, y, 1, 1).data;
    const red = data[0] ?? 0;
    const green = data[1] ?? 0;
    const blue = data[2] ?? 0;
    const alpha = data[3] ?? 0;
    if (alpha === 0) return;
    setColor(`#${[red, green, blue].map((value) => value.toString(16).padStart(2, "0")).join("")}`);
  }, []);

  const undo = useCallback(() => {
    if (historyIndex.current <= 0) return;
    historyIndex.current -= 1;
    const snapshot = historyRef.current[historyIndex.current];
    if (snapshot) {
      contextRef.current?.putImageData(snapshot, 0, 0);
      syncTexture();
    }
    setUndoable(historyIndex.current > 0);
    setRedoable(historyIndex.current < historyRef.current.length - 1);
  }, [syncTexture]);

  const redo = useCallback(() => {
    if (historyIndex.current >= historyRef.current.length - 1) return;
    historyIndex.current += 1;
    const snapshot = historyRef.current[historyIndex.current];
    if (snapshot) {
      contextRef.current?.putImageData(snapshot, 0, 0);
      syncTexture();
    }
    setUndoable(historyIndex.current > 0);
    setRedoable(historyIndex.current < historyRef.current.length - 1);
  }, [syncTexture]);

  // The canvas is created once; the skin of the selected instance is drawn
  // over it when the answer of the backend arrives.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.imageSmoothingEnabled = false;
    contextRef.current = context;
    drawBaseSkin(context, "default");
    resetHistory(false);
    // After the paint, not during it: the effect only prepares the canvas.
    const frame = requestAnimationFrame(syncTexture);
    return () => cancelAnimationFrame(frame);
  }, [resetHistory, syncTexture]);

  useEffect(() => {
    if (!instanceId || loadedFor.current === instanceId || savedSkin.isPending) return;
    const context = contextRef.current;
    if (!context) return;
    loadedFor.current = instanceId;
    if (!savedSkin.data) {
      const frame = requestAnimationFrame(() => {
        drawBaseSkin(context, model);
        resetHistory();
        syncTexture();
      });
      return () => cancelAnimationFrame(frame);
    }
    const image = new Image();
    image.onload = () => {
      context.clearRect(0, 0, SIZE, SIZE);
      context.drawImage(image, 0, 0);
      resetHistory();
      syncTexture();
    };
    image.onerror = () => setError("Сохранённый скин не читается как PNG.");
    image.src = `data:image/png;base64,${savedSkin.data.png_base64}`;
  }, [instanceId, model, resetHistory, savedSkin.data, savedSkin.isPending, syncTexture]);

  const apply = useMutation({
    mutationFn: async () => {
      const canvas = canvasRef.current;
      if (!canvas) throw new Error("Холст скина не готов.");
      const base64 = canvas.toDataURL("image/png").split(",")[1] ?? "";
      await saveInstanceSkin(instanceId, base64, model);
    },
    onSuccess: () => {
      setError("");
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.instanceSkin(instanceId) });
    },
    onError: (cause) => setError(toCommandError(cause).message),
  });

  const clearSaved = useMutation({
    mutationFn: () => clearInstanceSkin(instanceId),
    onSuccess: () => {
      setSaved(false);
      const context = contextRef.current;
      if (context) {
        drawBaseSkin(context, model);
        resetHistory();
        syncTexture();
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.instanceSkin(instanceId) });
    },
    onError: (cause) => setError(toCommandError(cause).message),
  });

  function canvasPoint(event: React.PointerEvent<HTMLCanvasElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(
        0,
        Math.min(SIZE - 1, Math.floor(((event.clientX - box.left) / box.width) * SIZE)),
      ),
      y: Math.max(
        0,
        Math.min(SIZE - 1, Math.floor(((event.clientY - box.top) / box.height) * SIZE)),
      ),
    };
  }

  function canvasDown(event: React.PointerEvent<HTMLCanvasElement>) {
    event.preventDefault();
    const { x, y } = canvasPoint(event);
    if (tool === "picker") {
      pick(x, y);
      return;
    }
    pushHistory();
    if (tool === "fill") {
      floodFill(x, y);
      return;
    }
    drawing.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    paintAt(x, y, tool === "eraser");
  }

  function canvasMove(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const { x, y } = canvasPoint(event);
    paintAt(x, y, tool === "eraser");
  }

  function canvasUp(event: React.PointerEvent<HTMLCanvasElement>) {
    drawing.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function startRotate(event: React.PointerEvent<HTMLDivElement>) {
    drag.current = { x: event.clientX, y: event.clientY, ...rotation };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveRotate(event: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const dx = event.clientX - drag.current.x;
    const dy = event.clientY - drag.current.y;
    setRotation({
      rx: Math.max(-45, Math.min(45, drag.current.rx - dy * 0.4)),
      ry: drag.current.ry + dx * 0.5,
    });
  }

  function endRotate(event: React.PointerEvent<HTMLDivElement>) {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function faceDown(event: React.PointerEvent<HTMLButtonElement>, rect: Rect) {
    if (mode !== "paint") return;
    event.preventDefault();
    event.stopPropagation();
    const x =
      rect.u + Math.max(0, Math.min(rect.w - 1, Math.floor(event.nativeEvent.offsetX / UNIT)));
    const y =
      rect.v + Math.max(0, Math.min(rect.h - 1, Math.floor(event.nativeEvent.offsetY / UNIT)));
    if (tool === "picker") {
      pick(x, y);
      return;
    }
    pushHistory();
    if (tool === "fill") {
      floodFill(x, y);
      return;
    }
    paintAt(x, y, tool === "eraser");
  }

  function fillPart(part: Part | null) {
    const context = contextRef.current;
    if (!context) return;
    pushHistory();
    context.fillStyle = color;
    const chosen = part ? [part] : parts;
    for (const entry of chosen) {
      for (const face of facesOf(entry)) {
        context.fillRect(face.rect.u, face.rect.v, face.rect.w, face.rect.h);
      }
    }
    syncTexture();
  }

  function importSkin(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (image.width !== SIZE || image.height !== SIZE) {
        setError(`Нужен PNG ${SIZE}×${SIZE}, а этот ${image.width}×${image.height}.`);
        return;
      }
      const context = contextRef.current;
      if (!context) return;
      setError("");
      pushHistory();
      context.clearRect(0, 0, SIZE, SIZE);
      context.drawImage(image, 0, 0);
      syncTexture();
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      setError("Файл не читается как изображение.");
    };
    image.src = url;
  }

  function exportSkin() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = "skin.png";
    link.click();
  }

  if (instances.isPending) return <LoadingState label="Читаем инстансы…" />;

  if (!instances.data?.instances.length) {
    return (
      <div className="screen skin-screen">
        <div className="screen__header">
          <div>
            <span className="screen__eyebrow">МИРЫ MINLAUNCHER</span>
            <h1 className="screen__title">Скин</h1>
          </div>
        </div>
        <EmptyState
          title="Нет инстансов"
          description="Скин сохраняется в инстанс. Создайте инстанс или установите версию игры."
          action={
            <Link to="/instances" className="button button--primary">
              Открыть инстансы
            </Link>
          }
        />
      </div>
    );
  }

  const chosenInstance = instances.data.instances.find((instance) => instance.id === instanceId);
  const canApply = Boolean(instanceId) && supported.data === true;

  return (
    <div className="screen skin-screen">
      <div className="screen__header skin-screen__heading">
        <div>
          <span className="screen__eyebrow">МИРЫ MINLAUNCHER</span>
          <h1 className="screen__title">Скин</h1>
          <p className="screen__subtitle">
            Нарисуйте скин на развёртке или прямо на модели. В игре он будет только у вашего игрока.
          </p>
        </div>
        <div className="skin-instance">
          <label className="skin-instance__label" htmlFor="skin-instance">
            Инстанс
          </label>
          <select
            id="skin-instance"
            className="input"
            value={instanceId}
            onChange={(event) => {
              setInstancePick(event.target.value);
              setModelPick(null);
              setSaved(false);
              setError("");
            }}
          >
            {instances.data.instances.map((instance) => (
              <option key={instance.id} value={instance.id}>
                {instance.name} · {instance.version_id}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error ? (
        <p className="field__error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="skin-layout">
        <section className="card skin-preview">
          <div className="card__title">Модель</div>
          <div
            className="skin-stage"
            onPointerDown={startRotate}
            onPointerMove={moveRotate}
            onPointerUp={endRotate}
            onPointerLeave={endRotate}
          >
            <div
              className="skin-rig"
              style={{
                width: 16 * UNIT,
                height: 32 * UNIT,
                transform: `rotateX(${rotation.rx}deg) rotateY(${rotation.ry}deg)`,
              }}
            >
              {parts.map((part) => (
                <div
                  key={part.id}
                  className="skin-part"
                  style={{
                    width: part.w * UNIT,
                    height: part.h * UNIT,
                    left: (8 + part.x - part.w / 2) * UNIT,
                    top: (32 - part.y - part.h) * UNIT,
                  }}
                >
                  {facesOf(part).map((face) => (
                    <button
                      key={face.kind}
                      type="button"
                      className="skin-face"
                      aria-label={`${part.id} ${face.kind}`}
                      tabIndex={-1}
                      onPointerDown={(event) => faceDown(event, face.rect)}
                      style={{
                        width: face.rect.w * UNIT,
                        height: face.rect.h * UNIT,
                        backgroundImage: texture ? `url(${texture})` : undefined,
                        backgroundSize: `${SIZE * UNIT}px ${SIZE * UNIT}px`,
                        backgroundPosition: `-${face.rect.u * UNIT}px -${face.rect.v * UNIT}px`,
                        transform: `translate(-50%, -50%) ${face.transform}`,
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div className="skin-preview__bar">
            <div className="skin-segmented" role="group" aria-label="Режим модели">
              <button
                type="button"
                className={mode === "paint" ? "skin-segmented__item is-on" : "skin-segmented__item"}
                aria-pressed={mode === "paint"}
                onClick={() => setMode("paint")}
              >
                Кисть
              </button>
              <button
                type="button"
                className={
                  mode === "rotate" ? "skin-segmented__item is-on" : "skin-segmented__item"
                }
                aria-pressed={mode === "rotate"}
                onClick={() => setMode("rotate")}
              >
                Вращать
              </button>
            </div>
            <label className="skin-model">
              <span>Модель</span>
              <select
                className="input"
                value={model}
                onChange={(event) =>
                  setModelPick(event.target.value === "slim" ? "slim" : "default")
                }
              >
                <option value="default">Классика</option>
                <option value="slim">Тонкие руки</option>
              </select>
            </label>
          </div>
          <p className="skin-hint">
            {mode === "paint"
              ? "Клик по модели красит пиксель · пустое место — вращает · колесо не нужно"
              : "Тяните модель мышью, чтобы повернуть"}
          </p>
        </section>

        <section className="card skin-editor">
          <div className="card__title">
            Текстура {SIZE}×{SIZE}
          </div>
          <canvas
            ref={canvasRef}
            className="skin-canvas"
            width={SIZE}
            height={SIZE}
            style={{ width: SIZE * PIXEL, height: SIZE * PIXEL }}
            onPointerDown={canvasDown}
            onPointerMove={canvasMove}
            onPointerUp={canvasUp}
            onPointerLeave={canvasUp}
          />
          <div className="skin-tools" role="group" aria-label="Инструмент">
            {(
              [
                ["brush", "Кисть"],
                ["eraser", "Ластик"],
                ["fill", "Заливка"],
                ["picker", "Пипетка"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={tool === value ? "skin-tool is-on" : "skin-tool"}
                aria-pressed={tool === value}
                onClick={() => setTool(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="skin-row">
            <label className="skin-model">
              <span>Размер кисти</span>
              <input
                type="range"
                min={1}
                max={4}
                value={brush}
                onChange={(event) => setBrush(Number(event.target.value))}
              />
            </label>
            <label className="skin-color">
              <span>Цвет</span>
              <input
                type="color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
              />
            </label>
          </div>
          <div className="skin-palette" role="group" aria-label="Палитра">
            {PALETTE.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={color === swatch ? "skin-swatch is-on" : "skin-swatch"}
                style={{ background: swatch }}
                aria-label={swatch}
                aria-pressed={color === swatch}
                onClick={() => setColor(swatch)}
              />
            ))}
          </div>
          <div className="skin-parts" role="group" aria-label="Залить часть тела">
            {parts.map((part) => (
              <button
                key={part.id}
                type="button"
                className="skin-part-button"
                onClick={() => fillPart(part)}
              >
                {PART_LABELS[part.id] ?? part.id}
              </button>
            ))}
            <button type="button" className="skin-part-button" onClick={() => fillPart(null)}>
              Весь скин
            </button>
          </div>
          <div className="skin-actions">
            <Button variant="ghost" onClick={undo} disabled={!undoable}>
              ↶ Отменить
            </Button>
            <Button variant="ghost" onClick={redo} disabled={!redoable}>
              ↷ Повторить
            </Button>
            <label className="button button--ghost skin-file">
              Загрузить PNG
              <input type="file" accept="image/png" onChange={importSkin} />
            </label>
            <Button variant="ghost" onClick={exportSkin}>
              Сохранить PNG
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const context = contextRef.current;
                if (!context) return;
                pushHistory();
                drawBaseSkin(context, model);
                syncTexture();
              }}
            >
              Сбросить
            </Button>
          </div>
        </section>
      </div>

      <section className="card skin-apply">
        <div>
          <div className="card__title">Применить в игре</div>
          <p className="skin-apply__text">
            {chosenInstance
              ? `Скин сохранится в инстанс «${chosenInstance.name}» и появится у вашего игрока.`
              : "Выберите инстанс."}
          </p>
          {supported.data === false ? (
            <p className="skin-apply__note">
              Для этого инстанса нужен Fabric-мод лаунчера: включите моды в настройках или выберите
              Fabric-инстанс.
            </p>
          ) : null}
          {saved ? <p className="skin-apply__ok">Скин сохранён.</p> : null}
        </div>
        <div className="skin-apply__actions">
          <Button
            variant="ghost"
            onClick={() => clearSaved.mutate()}
            busy={clearSaved.isPending}
            disabled={!savedSkin.data}
          >
            Удалить скин
          </Button>
          <Button
            variant="primary"
            busy={apply.isPending}
            disabled={!canApply || apply.isPending}
            onClick={() => apply.mutate()}
          >
            Применить
          </Button>
        </div>
      </section>
    </div>
  );
}

const PART_LABELS: Record<string, string> = {
  head: "Голова",
  body: "Тело",
  rightArm: "Правая рука",
  leftArm: "Левая рука",
  rightLeg: "Правая нога",
  leftLeg: "Левая нога",
};
