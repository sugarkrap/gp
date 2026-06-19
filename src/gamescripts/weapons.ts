// a player can equip stuff, that's my game lol
// but putting everything in player.ts would create a jumbo script
// so this here will manage the weapon selection state machine and
// maybe, just maybe, process some weapon logic

import {
   CONTROLLER_EVENT_TYPE,
   ControllerEvent,
   GameScript,
   GameScriptAPI,
   InventoryAction,
   ModelName,
   PropAPI,
   SpawnedProp,
   UI,
} from '../api/game-api.types';
import { WEAPON, weapons } from './definitions/weapon-registry';

const WEAPON_SWITCH_COOLDOWN = 150; // ms
const MOP_STEP = 5;
const ACTION_POINT_RATIO = 0.6;
/** Reach for mop-on-bucket interactions (metres). */
const BUCKET_RANGE = 2;

enum MopTextures {
   CLEAN = 'mop_clean',
   SLIGHTLY_DIRTY = 'mop_slightly_dirty',
   DIRTY = 'mop_dirty',
   VERY_DIRTY = 'mop_very_dirty',
}

class Weapons implements GameScript {
   private weaponModelRegistry = new Map<WEAPON, SpawnedProp>();
   // we may process the picking up action here too, unsure, we'll see
   // picking up is only available when current is null

   // oh right and multiplayer... maybe a distinct script simplified since we only need to
   // display actions? not process them? we'll see

   private current: WEAPON = WEAPON.EMPTY_HAND;
   private mountedProp: SpawnedProp | null = null;
   /** True while pickup.ts is carrying an object — the wheel belongs to it. */
   private itemHeld = false;
   private leftHandLantern = false; // this is going to be a hassle for the animation blending, and overall for animating from one state to another

   private switchCooldownTimer: ReturnType<typeof setTimeout> | null = null;
   private actionCooldownTimer: ReturnType<typeof setTimeout> | null = null;
   private actionImpactTimer: ReturnType<typeof setTimeout> | null = null;
   private isPrimaryActionHeld = false;

   private mopDirtiness = 0; // just an example of a weapon state, this is going to be fun to manage - oi thank you copilot you lad
   private mopCurrentTexture: MopTextures = MopTextures.CLEAN;
   private mopTextureRegistry = new Map<
      MopTextures,
      CanvasRenderingContext2D
   >();
   /** Whether the mop bucket still has clean water in it (resets the mop when used). */
   private bucketIsFull = true;
   /**
    * Accumulated instability of the bucket (0–100+).
    * Each mop use adds ~20 ± 7%; decays at 8%/s when left alone.
    * A random roll against this value each use decides whether it tips over.
    */
   private bucketInstability = 0;
   /** Dirtiness of the bucket water (0–100%). Shifts water color blue→red. */
   private bucketDirtiness = 0;
   /** Spawn ID of the mop bucket in the scene (cached on first contact). */
   private bucketSpawnId: string | null = null;
   private _lastUpdateTime = performance.now();

   private canSwitch() {
      return this.switchCooldownTimer === null;
   }

   private startCooldown() {
      this.switchCooldownTimer = setTimeout(() => {
         this.switchCooldownTimer = null;
      }, WEAPON_SWITCH_COOLDOWN);
   }

   private prepareMopTextures(game: GameScriptAPI) {
      const prop = this.weaponModelRegistry.get(WEAPON.MOP);
      if (prop) {
         const context = prop.get('texture', 'sponge');
         if (context) {
            const canvas = context.canvas;
            // Store the original so changeMopTexture(CLEAN) can restore it.
            this.mopTextureRegistry.set(MopTextures.CLEAN, context);

            const profiles: Record<
               Exclude<MopTextures, MopTextures.CLEAN>,
               { tint: number; darken: number; contrast: number }
            > = {
               [MopTextures.SLIGHTLY_DIRTY]: {
                  tint: 0.16,
                  darken: 0.04,
                  contrast: 1.05,
               },
               [MopTextures.DIRTY]: {
                  tint: 0.28,
                  darken: 0.1,
                  contrast: 1.14,
               },
               [MopTextures.VERY_DIRTY]: {
                  tint: 0.42,
                  darken: 0.18,
                  contrast: 1.26,
               },
            };

            const clamp = (v: number) => Math.max(0, Math.min(255, v));

            (
               Object.keys(profiles) as Array<
                  Exclude<MopTextures, MopTextures.CLEAN>
               >
            ).forEach((texture) => {
               const textureCanvas = document.createElement('canvas');
               textureCanvas.width = canvas.width;
               textureCanvas.height = canvas.height;

               const textureContext = textureCanvas.getContext('2d');
               if (!textureContext) return;

               const profile = profiles[texture];
               textureContext.drawImage(canvas, 0, 0);

               textureContext.fillStyle = `rgba(90, 45, 32, ${profile.darken})`;
               textureContext.fillRect(0, 0, canvas.width, canvas.height);

               textureContext.fillStyle = `rgba(190, 58, 48, ${profile.tint})`;
               textureContext.fillRect(0, 0, canvas.width, canvas.height);

               const imageData = textureContext.getImageData(
                  0,
                  0,
                  canvas.width,
                  canvas.height,
               );
               const { data } = imageData;
               for (let i = 0; i < data.length; i += 4) {
                  const r = data[i];
                  const g = data[i + 1];
                  const b = data[i + 2];

                  data[i] = clamp(
                     (r - 128) * profile.contrast + 128 + profile.tint * 24,
                  );
                  data[i + 1] = clamp(
                     (g - 128) * profile.contrast + 128 - profile.darken * 18,
                  );
                  data[i + 2] = clamp(
                     (b - 128) * profile.contrast + 128 - profile.darken * 26,
                  );
               }
               textureContext.putImageData(imageData, 0, 0);
               this.mopTextureRegistry.set(texture, textureContext);
            });
            // this should be baked into the model ideally, but like copilot is saying, for now it's fair game
         }
      }
   }

   private changeMopTexture(game: GameScriptAPI, texture: MopTextures) {
      const prop = this.weaponModelRegistry.get(WEAPON.MOP);
      if (prop) {
         const newTexture = this.mopTextureRegistry.get(texture);
         if (newTexture) {
            prop.set('texture', 'sponge', newTexture);

            this.mopCurrentTexture = texture;
         }
      }
   }

   private resetMop(game: GameScriptAPI) {
      this.mopDirtiness = 0;
      this.changeMopTexture(game, MopTextures.CLEAN);
   }

   /** Lerp from blue (0x3399ff) → red (0xff2200) based on dirtiness 0–100. */
   private _bucketWaterColor(dirtiness: number): number {
      const t = Math.max(0, Math.min(100, dirtiness)) / 100;
      const r = Math.round(0x33 + (0xff - 0x33) * t);
      const g = Math.round(0x99 + (0x22 - 0x99) * t);
      const b = Math.round(0xff + (0x00 - 0xff) * t);
      return (r << 16) | (g << 8) | b;
   }

   private _updateBucketWaterColor(game: GameScriptAPI): void {
      if (!this.bucketSpawnId) return;
      const color = this._bucketWaterColor(this.bucketDirtiness);
      game.prop.setWaterZoneColor(this.bucketSpawnId, '', { color });
   }

   private changeToWeapon(game: GameScriptAPI, weapon: WEAPON) {
      if (this.canSwitch()) {
         this.stopWeaponActionLoop(game, {
            cancelPendingImpact: true,
            cancelCooldown: true,
         });
         this.current = weapon;

         game.output(UI.INVENTORY, {
            action: InventoryAction.CHANGE_ITEM,
            item: this.current,
         });

         this.startCooldown();

         console.log('Current weapon:', this.current);
         game.emitEvent('player:weaponChange', { weapon: this.current });
      }
   }

   private cycleWeapon(game: GameScriptAPI, direction: 1 | -1) {
      // While an object is carried (pickup.ts), the wheel rotates it instead.
      if (this.itemHeld) return;
      if (this.canSwitch()) {
         const weapons = Object.values(WEAPON);

         const currentIndex = weapons.indexOf(this.current);
         const nextIndex =
            (currentIndex + direction + weapons.length) % weapons.length;
         this.current = weapons[nextIndex];

         this.changeToWeapon(game, this.current);
      }
   }

   private onWeaponMountRequest(
      game: GameScriptAPI,
      weapon: WEAPON,
      model: string,
   ) {
      if (weapon === WEAPON.EMPTY_HAND) {
         // no-op, it should be an unmount request
      } else {
         // here we mount the thing
         const prop = this.weaponModelRegistry.get(weapon)!;

         prop.mountTo(model, {
            targetMountPointName: 'Mop too big',
            position: [0.51, -0.04, -0.11],
            rotation: [-20, -130, -246],
            scale: [0.5, 0.5, 0.5],
         });

         this.mountedProp = prop;
      }
   }

   private onWeaponUnmountRequest() {
      const prop = this.mountedProp;
      if (prop) {
         prop.unmount();
         this.mountedProp = null;
         prop.set('position', { x: 0, y: 0, z: -100 }); // back to the shadow realm
      }
   }

   private startWeaponAction(game: GameScriptAPI) {
      game.emitEvent('player:weaponUseStart', { weapon: this.current });
   }

   private stopWeaponActionLoop(
      game: GameScriptAPI,
      options?: { cancelPendingImpact?: boolean; cancelCooldown?: boolean },
   ) {
      const wasHeld = this.isPrimaryActionHeld;
      this.isPrimaryActionHeld = false;
      // Only cancel the cooldown when explicitly requested (e.g. weapon switch).
      // On normal release we leave it running so a rapid re-click cannot skip it.
      if (options?.cancelCooldown && this.actionCooldownTimer) {
         clearTimeout(this.actionCooldownTimer);
         this.actionCooldownTimer = null;
      }
      if (options?.cancelPendingImpact && this.actionImpactTimer) {
         clearTimeout(this.actionImpactTimer);
         this.actionImpactTimer = null;
      }
      if (wasHeld) {
         game.emitEvent('player:weaponUseStop', { weapon: this.current });
      }
   }

   private performWeaponAction(game: GameScriptAPI) {
      game.emitEvent('player:weaponUse', { weapon: this.current });

      switch (this.current) {
         case WEAPON.EMPTY_HAND:
            console.log('Performing empty hand action');
            break;
         case WEAPON.MOP:
            if (this.mopDirtiness >= 100) {
               void game.call('dirt', 'smear').catch((err) => {
                  console.warn('[weapons] dirt.smear failed:', err);
               });
            } else {
               game
                  .call<boolean>('dirt', 'clean')
                  .then((hadDirt) => {
                     if (!hadDirt) {
                        // Not a stain — check if the player is facing a full bucket.
                        const facing = game
                           .get('fps.controller')
                           .getFacingObject(BUCKET_RANGE);
                        console.log(
                           '[mop] no dirt — facing:',
                           facing?.name ?? '(nothing)',
                           '| bucketIsFull:', this.bucketIsFull,
                        );
                        if (this.bucketIsFull && facing?.name?.toLowerCase().includes('bucket')) {
                           // Cache the bucket's spawn id for color updates.
                           if (!this.bucketSpawnId) {
                              this.bucketSpawnId = facing.id;
                           }

                           // Add ~20 ± 7% instability per mop use.
                           this.bucketInstability = Math.min(
                              100,
                              this.bucketInstability + 13 + Math.random() * 14,
                           );

                           // Probability of tipping = instability%.
                           const tips = Math.random() * 100 < this.bucketInstability;

                           if (tips) {
                              // Scale the fatal impulse with how worked-up the bucket is.
                              const force = 0.4 + (this.bucketInstability / 100) * 0.8;
                              game.physics.applyImpulse(facing.id, {
                                 x: force * (0.6 + Math.random() * 0.4),
                                 y: force * 0.5,
                                 z: force * (0.5 + Math.random() * 0.4),
                              });
                              this.bucketInstability = 0;
                              console.log('Bucket kicked — waiting for physics to flip it...');
                           } else {
                              // Gentle tap — wobble scales with accumulated instability.
                              const wobble = 0.05 + (this.bucketInstability / 100) * 0.15;
                              game.physics.applyImpulse(facing.id, {
                                 x: (Math.random() - 0.5) * wobble,
                                 y: 0.01,
                                 z: wobble * (0.6 + Math.random() * 0.4),
                              });

                              // The mop dirties the water proportional to how dirty it already is.
                              if (this.mopDirtiness > 0) {
                                 const transfer = (this.mopDirtiness / 100) * (10 + Math.random() * 10);
                                 this.bucketDirtiness = Math.min(100, this.bucketDirtiness + transfer);
                                 this._updateBucketWaterColor(game);
                              }

                              if (this.bucketDirtiness >= 100) {
                                 // Fully dirty water instantly maxes the mop.
                                 this.mopDirtiness = 100;
                                 this.changeMopTexture(game, MopTextures.VERY_DIRTY);
                                 console.log('Bucket water fully dirty — mop contaminated!');
                              } else {
                                 this.resetMop(game);
                                 console.log(
                                    `Mop cleaned (instability: ${this.bucketInstability.toFixed(1)}%, dirtiness: ${this.bucketDirtiness.toFixed(1)}%).`,
                                 );
                              }
                              // Notify multiplayer-sync so remote clients can mirror the new state.
                              game.emitEvent('bucket:stateChange', {
                                 name: facing.name,
                                 dirtiness: this.bucketDirtiness,
                                 isFull: this.bucketIsFull,
                              });
                           }
                        }
                        return;
                     }
                     console.log('dirty!');

                     this.mopDirtiness += MOP_STEP;
                     if (this.mopDirtiness >= 100) {
                        this.mopDirtiness = 100;
                     }

                     if (this.mopDirtiness < 20) {
                        this.changeMopTexture(game, MopTextures.CLEAN);
                     } else if (this.mopDirtiness < 50) {
                        this.changeMopTexture(game, MopTextures.SLIGHTLY_DIRTY);
                     } else if (this.mopDirtiness < 80) {
                        this.changeMopTexture(game, MopTextures.DIRTY);
                     } else {
                        this.changeMopTexture(game, MopTextures.VERY_DIRTY);
                     }
                  })
                  .catch((err) => {
                     console.warn('[weapons] dirt.clean failed:', err);
                  });
            }
            break;
      }
   }

   private startWeaponActionLoop(game: GameScriptAPI) {
      if (this.actionCooldownTimer) return;

      const getCooldownMs = (): number => {
         const weaponCooldown = weapons[this.current]?.cooldown;
         if (weaponCooldown?.type !== 'time') return 0;
         const raw = weaponCooldown.duration;
         if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
         return Math.max(0, Math.round(raw));
      };

      const getActionPointMs = (cooldownMs: number): number => {
         if (cooldownMs <= 0) return 0;
         // Keep the impact inside the cycle so it cannot collide with the next cycle timer.
         const impact = Math.round(cooldownMs * ACTION_POINT_RATIO);
         return Math.max(0, Math.min(cooldownMs - 1, impact));
      };

      const runCycle = () => {
         if (!this.isPrimaryActionHeld) {
            this.actionCooldownTimer = null;
            return;
         }

         this.startWeaponAction(game);

         const cooldownMs = getCooldownMs();
         const actionPointMs = getActionPointMs(cooldownMs);

         this.actionImpactTimer = setTimeout(() => {
            this.actionImpactTimer = null;
            this.performWeaponAction(game);
         }, actionPointMs);

         if (cooldownMs > 0) {
            this.actionCooldownTimer = setTimeout(runCycle, cooldownMs);
         } else {
            this.actionCooldownTimer = null;
         }
      };

      runCycle();
   }

   async onLoad(game: GameScriptAPI): Promise<void> {
      await Promise.all(
         Object.keys(weapons).map(async (weapon) => {
            const modelName = weapons[weapon as WEAPON]!.model;
            if (!modelName) return; // animation-only weapon (empty hands)
            const prop = await game.prop.spawn(modelName, {
               position: { x: 0, y: 0, z: -100 },
               collision: false,
            });
            this.weaponModelRegistry.set(weapon as WEAPON, prop);
         }),
      );

      this.prepareMopTextures(game);

      // we may want to listen to player:weaponChange event here instead of player.ts, we'll see
      game.onEvent<{ weapon: WEAPON; model: string }>(
         'weapon:mount',
         ({ weapon, model }) => {
            this.onWeaponMountRequest(game, weapon, model);
         },
      );

      game.onEvent('weapon:unmount', () => {
         this.onWeaponUnmountRequest();
      });

      game.onEvent<{ held: boolean }>('pickup:held', ({ held }) => {
         this.itemHeld = held;
      });

      // Apply bucket state received from a remote player via multiplayer-sync.
      game.onEvent<{ name: string; dirtiness: number; isFull: boolean }>(
         'bucket:remoteState',
         (data) => {
            const obj = game.getObjectByName(data.name);
            if (!obj) return;
            if (!this.bucketSpawnId) this.bucketSpawnId = obj.id;
            this.bucketDirtiness = data.dirtiness;
            this._updateBucketWaterColor(game);
            if (!data.isFull && this.bucketIsFull) {
               this.bucketIsFull = false;
               game.prop.setWaterZoneEnabled(obj.id, '', false);
            }
         },
      );
   }

   update(game: GameScriptAPI): void {
      const now = performance.now();
      const dt = (now - this._lastUpdateTime) / 1000; // seconds
      this._lastUpdateTime = now;
      // Decay bucket instability at 8%/s so slow mop uses don't accumulate.
      if (this.bucketInstability > 0) {
         this.bucketInstability = Math.max(0, this.bucketInstability - 8 * dt);
      }
      // Always check bucket orientation while it still has water — handles both
      // mop-induced tips and any player-caused flips.
      if (this.bucketIsFull && this.bucketSpawnId) {
         const obj = game.getObjectByID(this.bucketSpawnId);
         if (obj) {
            const rx = obj.rotation.x;
            const rz = obj.rotation.z;
            // Past 90° of tilt on either lateral axis → bucket is inverted enough to spill.
            if (Math.abs(rx) > Math.PI / 2 || Math.abs(rz) > Math.PI / 2) {
               this.bucketIsFull = false;
               game.prop.setWaterZoneEnabled(this.bucketSpawnId, '', false);
               game.emitEvent('bucket:stateChange', {
                  name: obj.name,
                  dirtiness: this.bucketDirtiness,
                  isFull: false,
               });
               console.log('Bucket upside down — water spilled.');
            }
         }
      }
   }

   onControllerEvent(event: ControllerEvent, game: GameScriptAPI): void {
      if (
         event.type === CONTROLLER_EVENT_TYPE.MOUSE_WHEEL_SCROLL &&
         event.wheelDelta!.y! < 0
      ) {
         // here, we'll go for the previous
         this.cycleWeapon(game, -1);
      } else if (
         event.type === CONTROLLER_EVENT_TYPE.MOUSE_WHEEL_SCROLL &&
         event.wheelDelta!.y! > 0
      ) {
         // here, we'll go for the next
         this.cycleWeapon(game, 1);
      }

      if (
         event.type === CONTROLLER_EVENT_TYPE.KEY_UP &&
         event.key === 'Digit1'
      ) {
         // we really need an input manager
         this.changeToWeapon(game, WEAPON.EMPTY_HAND);
      }

      if (
         event.type === CONTROLLER_EVENT_TYPE.KEY_UP &&
         event.key === 'Digit2'
      ) {
         this.changeToWeapon(game, WEAPON.MOP);
      }

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_DOWN) {
         // this is where we have the fun, but let's debug first
         if (event.mouse?.press.indexOf(0) !== -1) {
            if (this.isPrimaryActionHeld) return;
            // left click, we really need an input manager lol
            console.log('Left click detected');
            this.isPrimaryActionHeld = true;
            this.startWeaponActionLoop(game);
         }
         // then we'll have to cooldown etc
      }

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_UP) {
         const isPrimaryStillPressed = event.mouse?.press.includes(0) ?? false;
         if (!isPrimaryStillPressed) {
            // Keep a pending impact from the current cycle for tap behavior,
            // but stop scheduling new cycles.
            this.stopWeaponActionLoop(game, { cancelPendingImpact: false });
         }
      }
   }
}

export default Weapons;
