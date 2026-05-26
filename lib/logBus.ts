import { EventEmitter } from "events";

const RING_SIZE = 500;

interface Channel {
  buffer: string[];
  emitter: EventEmitter;
}

declare global {
  // eslint-disable-next-line no-var
  var __cloudosLogBus: Map<string, Channel> | undefined;
}

function getBus(): Map<string, Channel> {
  if (!globalThis.__cloudosLogBus) {
    globalThis.__cloudosLogBus = new Map();
  }
  return globalThis.__cloudosLogBus;
}

function getOrCreate(projectId: string): Channel {
  const bus = getBus();
  let ch = bus.get(projectId);
  if (!ch) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(50);
    ch = { buffer: [], emitter };
    bus.set(projectId, ch);
  }
  return ch;
}

export function publish(projectId: string, line: string): void {
  const ch = getOrCreate(projectId);
  ch.buffer.push(line);
  if (ch.buffer.length > RING_SIZE) ch.buffer.shift();
  ch.emitter.emit("line", line);
}

export function subscribe(projectId: string, cb: (line: string) => void): () => void {
  const ch = getOrCreate(projectId);
  // Replay buffer for late subscribers
  for (const line of ch.buffer) cb(line);
  ch.emitter.on("line", cb);
  return () => ch.emitter.off("line", cb);
}

export function getBufferLength(projectId: string): number {
  return getBus().get(projectId)?.buffer.length ?? 0;
}

export function clear(projectId: string): void {
  const ch = getBus().get(projectId);
  if (ch) ch.buffer = [];
}
