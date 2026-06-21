import { Injectable, inject } from '@angular/core';
import type { GameScript, GameScriptAPI } from '../../api/game-api.types';
import { GameNetworkService } from './game-network.service';

@Injectable({ providedIn: 'root' })
export class ScriptRunnerService {
   private readonly networkSvc = inject(GameNetworkService);

   readonly scripts: GameScript[] = Object.values(
      import.meta.glob<{ default: new () => GameScript }>(
         '../../gamescripts/*.ts',
         { eager: true },
      ),
   )
      .filter((m) => typeof m.default === 'function')
      .map((m) => new m.default())
      .filter((s) => !s.disabled);

   private readonly _eventBus = new Map<string, Set<(data: unknown) => void>>();
   private _scriptApis = new WeakMap<GameScript, GameScriptAPI>();
   private readonly _scriptActions = new Map<
      string,
      (...args: unknown[]) => unknown | Promise<unknown>
   >();
   private _api: GameScriptAPI | null = null;

   get hasApi(): boolean {
      return this._api !== null;
   }

   setApi(api: GameScriptAPI): void {
      this._api = api;
   }

   reset(): void {
      this._api = null;
      this._scriptApis = new WeakMap<GameScript, GameScriptAPI>();
      this._scriptActions.clear();
   }

   emitLocal(name: string, data?: unknown): void {
      const handlers = this._eventBus.get(name);
      if (handlers) for (const h of handlers) h(data);
   }

   emitEvent(name: string, data?: unknown): void {
      if (name.startsWith('client:') && this.networkSvc.isConnected) {
         this.networkSvc.sendEvent(name, data);
      }
      this.emitLocal(name, data);
   }

   onEvent(name: string, handler: (data: unknown) => void): () => void {
      let set = this._eventBus.get(name);
      if (!set) {
         set = new Set();
         this._eventBus.set(name, set);
      }
      set.add(handler);
      return () => set!.delete(handler);
   }

   registerScriptAction(
      namespace: string,
      action: string,
      handler: (...args: unknown[]) => unknown | Promise<unknown>,
   ): () => void {
      const key = this._actionKey(namespace, action);
      this._scriptActions.set(key, handler);
      return () => {
         const current = this._scriptActions.get(key);
         if (current === handler) this._scriptActions.delete(key);
      };
   }

   async callScriptAction<T = unknown>(
      namespace: string,
      action: string,
      ...args: unknown[]
   ): Promise<T> {
      const key = this._actionKey(namespace, action);
      const handler = this._scriptActions.get(key);
      if (!handler) {
         throw new Error(
            `[game.call] Action '${action}' is not registered under namespace '${namespace}'.`,
         );
      }
      const result = await handler(...args);
      return result as T;
   }

   getScriptApi(script: GameScript): GameScriptAPI {
      const cached = this._scriptApis.get(script);
      if (cached) return cached;
      if (!this._api) {
         throw new Error('[scripts] Script API not initialized.');
      }

      const namespace = this._namespace(script);
      const scoped = new Proxy(this._api as unknown as Record<string, unknown>, {
         get: (target, prop) => {
            if (prop === 'register') {
               return (
                  action: string,
                  handler: (...args: unknown[]) => unknown | Promise<unknown>,
               ) => this.registerScriptAction(namespace, action, handler);
            }
            if (prop === 'call') {
               return <T = unknown>(
                  targetNamespace: string,
                  action: string,
                  ...args: unknown[]
               ) => this.callScriptAction<T>(targetNamespace, action, ...args);
            }

            const value = Reflect.get(target, prop, target);
            if (typeof value === 'function') {
               if (Object.keys(value as object).length > 0) return value;
               return value.bind(target);
            }
            return value;
         },
      }) as unknown as GameScriptAPI;

      this._scriptApis.set(script, scoped);
      return scoped;
   }

   runScript(
      script: { constructor: { name: string } },
      fn: () => void | Promise<void> | undefined,
   ): void {
      let result: void | Promise<void> | undefined;
      try {
         result = fn();
      } catch (err) {
         console.error(`[GameScript:${script.constructor.name}]`, err);
         return;
      }
      if (result instanceof Promise) {
         result.catch((err) =>
            console.error(`[GameScript:${script.constructor.name}]`, err),
         );
      }
   }

   async runScriptAsync(
      s: GameScript,
      fn: () => void | Promise<void>,
   ): Promise<void> {
      try {
         await fn();
      } catch (err) {
         const name = s.constructor?.name ?? 'unknown';
         console.error(`[Script:${name}]`, err);
      }
   }

   private _namespace(s: GameScript): string {
      const raw = s.constructor?.name ?? 'script';
      return raw.replace(/script$/i, '').toLowerCase();
   }

   private _actionKey(namespace: string, action: string): string {
      return `${namespace.toLowerCase()}::${action.toLowerCase()}`;
   }
}
