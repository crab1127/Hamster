import { useCallback, useRef, useState } from "react";
import type { BoardEdgeDTO, BoardNodeDTO } from "@/api/types";

export interface BoardGraph {
  nodes: BoardNodeDTO[];
  edges: BoardEdgeDTO[];
}

const MAX_HISTORY = 50;

/** 画布快照撤销栈：每次改动前压入旧图，撤销/重做只换内存态，落盘沿用节流写回。 */
export function useBoardHistory() {
  const past = useRef<BoardGraph[]>([]);
  const future = useRef<BoardGraph[]>([]);
  const [counts, setCounts] = useState({ undo: 0, redo: 0 });

  const sync = useCallback(() => {
    setCounts({ undo: past.current.length, redo: future.current.length });
  }, []);

  const record = useCallback(
    (before: BoardGraph) => {
      past.current.push(before);
      if (past.current.length > MAX_HISTORY) past.current.shift();
      future.current = [];
      sync();
    },
    [sync],
  );

  const undo = useCallback(
    (current: BoardGraph): BoardGraph | null => {
      const previous = past.current.pop();
      if (!previous) return null;
      future.current.push(current);
      sync();
      return previous;
    },
    [sync],
  );

  const redo = useCallback(
    (current: BoardGraph): BoardGraph | null => {
      const next = future.current.pop();
      if (!next) return null;
      past.current.push(current);
      sync();
      return next;
    },
    [sync],
  );

  const reset = useCallback(() => {
    past.current = [];
    future.current = [];
    sync();
  }, [sync]);

  return {
    canUndo: counts.undo > 0,
    canRedo: counts.redo > 0,
    record,
    undo,
    redo,
    reset,
  };
}
