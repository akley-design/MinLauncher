/**
 * The console of the game.
 *
 * The game writes its log into its own directory; this panel reads the
 * tail of it while the panel is open, and nothing at all while it is
 * closed.
 */

import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import { readInstanceLog, toCommandError } from "../ipc/client";

export interface ConsolePanelProps {
  instanceId: string | null;
  onClose: () => void;
}

export function ConsolePanel({ instanceId, onClose }: ConsolePanelProps) {
  const body = useRef<HTMLDivElement>(null);
  const log = useQuery({
    queryKey: ["instance-log", instanceId],
    queryFn: () => readInstanceLog(instanceId, 300),
    refetchInterval: 2000,
  });
  const count = log.data?.lines.length ?? 0;

  useEffect(() => {
    const element = body.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [count]);

  return (
    <section className="console" id="game-console" aria-label="Консоль игры">
      <header className="console__head">
        <span className="console__title">Консоль</span>
        <span className="console__path mono">{log.data?.path ?? "лог ещё не найден"}</span>
        <button
          type="button"
          className="console__close"
          onClick={onClose}
          aria-label="Закрыть консоль"
        >
          ✕
        </button>
      </header>
      <div className="console__body" ref={body} role="log" aria-live="off">
        {log.isPending ? (
          <p className="console__empty">Читаем лог…</p>
        ) : log.isError ? (
          <p className="console__empty console__empty--error">
            {toCommandError(log.error).message}
          </p>
        ) : count === 0 ? (
          <p className="console__empty">Лог пуст.</p>
        ) : (
          log.data?.lines.map((line, index) => (
            <div className="console__line" key={index}>
              {line || " "}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
